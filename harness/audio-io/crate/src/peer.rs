use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use serde_json::Value;
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use webrtc::api::interceptor_registry::register_default_interceptors;
use webrtc::api::media_engine::{MediaEngine, MIME_TYPE_OPUS};
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::data_channel::RTCDataChannel;
use webrtc::interceptor::registry::Registry;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp_transceiver::rtp_codec::{RTCRtpCodecCapability, RTPCodecType};
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;
use webrtc::track::track_local::TrackLocal;
use webrtc::track::track_remote::TrackRemote;

use crate::ipc::{Outbound, TransportEvent};

const ICE_GATHER_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_DATA_MESSAGE_BYTES: usize = 64 * 1024;
const AUDIO_CLOCK_RATE: u32 = 48_000;

fn microphone_codec() -> RTCRtpCodecCapability {
    RTCRtpCodecCapability {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: AUDIO_CLOCK_RATE,
        // Opus SDP uses two channels even when encoding mono (RFC 7587).
        channels: 2,
        ..Default::default()
    }
}

#[derive(Clone)]
pub struct AudioSendHandle {
    pub track: Arc<TrackLocalStaticSample>,
}

pub struct Peer {
    connection: Arc<RTCPeerConnection>,
    audio_track: Arc<TrackLocalStaticSample>,
    remote_audio: watch::Sender<Option<Arc<TrackRemote>>>,
    data_channel: Arc<RTCDataChannel>,
    rtcp_task: tokio::task::JoinHandle<()>,
}

impl Peer {
    pub async fn new(events: mpsc::UnboundedSender<Outbound>) -> Result<Self> {
        eprintln!("[amphionlive:audio] creating WebRTC peer");
        let mut media_engine = MediaEngine::default();
        media_engine
            .register_default_codecs()
            .context("could not register WebRTC codecs")?;
        let registry = register_default_interceptors(Registry::new(), &mut media_engine)
            .context("could not register WebRTC interceptors")?;
        let api = APIBuilder::new()
            .with_media_engine(media_engine)
            .with_interceptor_registry(registry)
            .build();
        let connection = Arc::new(
            api.new_peer_connection(RTCConfiguration::default())
                .await
                .context("could not create WebRTC peer connection")?,
        );

        let audio_track = Arc::new(TrackLocalStaticSample::new(
            microphone_codec(),
            "amphionlive-audio".to_owned(),
            "microphone".to_owned(),
        ));
        let audio_sender = connection
            .add_track(Arc::clone(&audio_track) as Arc<dyn TrackLocal + Send + Sync>)
            .await
            .context("could not add local audio track")?;
        let rtcp_task = tokio::spawn(async move {
            let mut buffer = vec![0_u8; 1_500];
            while audio_sender.read(&mut buffer).await.is_ok() {}
        });

        let data_channel = connection
            .create_data_channel("oai-events", None)
            .await
            .context("could not create realtime data channel")?;
        let (remote_audio, _) = watch::channel(None);
        register_data_channel_handlers(&data_channel, events.clone());
        register_connection_handlers(&connection, events, remote_audio.clone());

        eprintln!("[amphionlive:audio] WebRTC peer created");
        Ok(Self {
            connection,
            audio_track,
            remote_audio,
            data_channel,
            rtcp_task,
        })
    }

    pub async fn create_offer(&self) -> Result<String> {
        eprintln!("[amphionlive:audio] creating WebRTC offer");
        let offer = self
            .connection
            .create_offer(None)
            .await
            .context("could not create WebRTC offer")?;
        let mut gathering_complete = self.connection.gathering_complete_promise().await;
        self.connection
            .set_local_description(offer)
            .await
            .context("could not set local WebRTC description")?;
        timeout(ICE_GATHER_TIMEOUT, gathering_complete.recv())
            .await
            .context("timed out waiting for ICE gathering")?;

        let description = self
            .connection
            .local_description()
            .await
            .context("local WebRTC description is unavailable")?;
        eprintln!("[amphionlive:audio] WebRTC offer ready");
        Ok(description.sdp)
    }

    pub async fn apply_answer(&self, sdp: String) -> Result<()> {
        eprintln!("[amphionlive:audio] applying WebRTC answer");
        self.connection
            .set_remote_description(
                RTCSessionDescription::answer(sdp).context("invalid WebRTC answer")?,
            )
            .await
            .context("could not apply WebRTC answer")?;
        eprintln!("[amphionlive:audio] WebRTC answer applied");
        Ok(())
    }

    pub async fn audio_send_handle(&self) -> Result<AudioSendHandle> {
        Ok(AudioSendHandle {
            track: Arc::clone(&self.audio_track),
        })
    }

    pub fn audio_receive_handle(&self) -> watch::Receiver<Option<Arc<TrackRemote>>> {
        self.remote_audio.subscribe()
    }

    pub async fn send_data(&self, message: Value) -> Result<()> {
        let text = encode_data_message(&message)?;
        self.data_channel
            .send_text(text)
            .await
            .context("could not send realtime data")?;
        Ok(())
    }

    pub async fn close(&self) -> Result<()> {
        eprintln!("[amphionlive:audio] closing WebRTC peer");
        self.rtcp_task.abort();
        self.connection
            .close()
            .await
            .context("could not close WebRTC peer connection")?;
        eprintln!("[amphionlive:audio] WebRTC peer closed");
        Ok(())
    }
}

fn register_connection_handlers(
    connection: &Arc<RTCPeerConnection>,
    events: mpsc::UnboundedSender<Outbound>,
    remote_audio: watch::Sender<Option<Arc<TrackRemote>>>,
) {
    connection.on_track(Box::new(move |track, _, _| {
        let remote_audio = remote_audio.clone();
        Box::pin(async move {
            if track.kind() == RTPCodecType::Audio {
                eprintln!("[amphionlive:audio] remote audio track received");
                remote_audio.send_replace(Some(track));
            }
        })
    }));

    // Which local address carries the call: on a machine with VPN, WSL or other virtual
    // adapters, a link that never connects shows here as the pairs ICE did or did not pick.
    connection.on_ice_connection_state_change(Box::new(|state| {
        eprintln!("[amphionlive:audio] ICE connection state: {state}");
        Box::pin(async {})
    }));
    connection
        .sctp()
        .transport()
        .ice_transport()
        .on_selected_candidate_pair_change(Box::new(|pair| {
            eprintln!("[amphionlive:audio] ICE selected pair: {pair}");
            Box::pin(async {})
        }));

    connection.on_peer_connection_state_change(Box::new(move |state| {
        let events = events.clone();
        Box::pin(async move {
            eprintln!("[amphionlive:audio] WebRTC connection state: {state:?}");
            let state = match state {
                RTCPeerConnectionState::Connected => Some("connected"),
                RTCPeerConnectionState::Disconnected => Some("disconnected"),
                RTCPeerConnectionState::Failed => Some("failed"),
                RTCPeerConnectionState::Closed => Some("closed"),
                _ => None,
            };
            if let Some(state) = state {
                emit(&events, TransportEvent::State { state });
            }
        })
    }));
}

fn register_data_channel_handlers(
    data_channel: &Arc<RTCDataChannel>,
    events: mpsc::UnboundedSender<Outbound>,
) {
    let open_events = events.clone();
    data_channel.on_open(Box::new(move || {
        Box::pin(async move {
            eprintln!("[amphionlive:audio] realtime data channel opened");
            emit(&open_events, TransportEvent::State { state: "ready" });
        })
    }));

    let message_events = events.clone();
    data_channel.on_message(Box::new(move |message: DataChannelMessage| {
        let message_events = message_events.clone();
        Box::pin(async move {
            match decode_data_message(&message.data) {
                Ok(message) => emit(&message_events, TransportEvent::Data { message }),
                Err(message) => emit(
                    &message_events,
                    TransportEvent::Error {
                        message: message.to_owned(),
                    },
                ),
            }
        })
    }));

    let error_events = events.clone();
    data_channel.on_error(Box::new(move |_| {
        let error_events = error_events.clone();
        Box::pin(async move {
            emit(
                &error_events,
                TransportEvent::Error {
                    message: "Realtime data channel failed".to_owned(),
                },
            );
        })
    }));

    data_channel.on_close(Box::new(move || {
        let events = events.clone();
        Box::pin(async move {
            emit(&events, TransportEvent::State { state: "closed" });
        })
    }));
}

fn encode_data_message(message: &Value) -> Result<String> {
    let text = serde_json::to_string(message).context("could not serialize realtime data")?;
    if text.len() > MAX_DATA_MESSAGE_BYTES {
        anyhow::bail!("realtime data exceeds {MAX_DATA_MESSAGE_BYTES} bytes");
    }
    Ok(text)
}

fn decode_data_message(data: &[u8]) -> std::result::Result<Value, &'static str> {
    if data.len() > MAX_DATA_MESSAGE_BYTES {
        return Err("Realtime data message was too large");
    }
    serde_json::from_slice(data).map_err(|_| "Realtime data message was invalid")
}

fn emit(events: &mpsc::UnboundedSender<Outbound>, event: TransportEvent) {
    let _ = events.send(Outbound::Transport(event));
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        decode_data_message, encode_data_message, microphone_codec, MAX_DATA_MESSAGE_BYTES,
    };

    #[test]
    fn mono_microphone_uses_rfc7587_opus_capability() {
        let codec = microphone_codec();
        assert_eq!(codec.mime_type, "audio/opus");
        assert_eq!(codec.clock_rate, 48_000);
        assert_eq!(codec.channels, 2);
    }

    #[test]
    fn realtime_data_codec_round_trips_json() {
        let message = json!({"type": "session.context.append", "channel": "speakable"});
        let encoded = encode_data_message(&message).unwrap();
        assert_eq!(decode_data_message(encoded.as_bytes()).unwrap(), message);
    }

    #[test]
    fn realtime_data_codec_rejects_invalid_and_oversized_messages() {
        assert_eq!(
            decode_data_message(b"not-json").unwrap_err(),
            "Realtime data message was invalid"
        );
        assert_eq!(
            decode_data_message(&vec![b'x'; MAX_DATA_MESSAGE_BYTES + 1]).unwrap_err(),
            "Realtime data message was too large"
        );
        let oversized = json!({"text": "x".repeat(MAX_DATA_MESSAGE_BYTES)});
        assert!(encode_data_message(&oversized).is_err());
    }
}
