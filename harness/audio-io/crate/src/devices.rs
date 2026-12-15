use std::str::FromStr;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{BufferSize, FromSample, Sample, SampleFormat, SizedSample, SupportedBufferSize};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};
use serde::Serialize;

use crate::audio::{AudioHealth, AudioShared};

const DEVICE_BUFFER_MILLIS: usize = 200;
const INPUT_CALLBACK_MILLIS: u32 = 10;
// PulseAudio's playback target is two callback periods. Two 10 ms periods
// underrun constantly on WSLg and other forwarded sinks, which turns speech
// into crackles; 2 x 30 ms is still short enough for prompt barge-in.
const OUTPUT_CALLBACK_MILLIS: u32 = 30;
const PLAYOUT_QUEUE_MILLIS: usize = 500;
// Silence queued ahead of audio whenever the playout queue has run dry, so
// network jitter is absorbed instead of punching gaps into speech.
const PLAYOUT_PRIME_MILLIS: usize = 60;
const PLAYOUT_FADE_MILLIS: usize = 5;
// Played audio copied out for recording, waiting for the capture worker.
const PLAYED_TAP_MILLIS: usize = 1_000;

fn realtime_buffer_size(
    sample_rate: u32,
    callback_millis: u32,
    supported: &SupportedBufferSize,
) -> BufferSize {
    match *supported {
        SupportedBufferSize::Range { min, max } => BufferSize::Fixed(
            (sample_rate * callback_millis / 1_000)
                .max(1)
                .clamp(min, max),
        ),
        SupportedBufferSize::Unknown => BufferSize::Default,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeviceKind {
    Input,
    Output,
}

impl DeviceKind {
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "input" => Ok(Self::Input),
            "output" => Ok(Self::Output),
            _ => bail!("unsupported device kind: {value}"),
        }
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
}

/// An active input stream and the mono f32 samples produced by its callback.
pub struct OpenInput {
    _stream: Option<cpal::Stream>,
    pub sample_rate: u32,
    samples: Option<HeapCons<f32>>,
}

impl OpenInput {
    /// Input fed by the virtual clock instead of a device callback.
    pub fn from_samples(sample_rate: u32, samples: HeapCons<f32>) -> Self {
        Self {
            _stream: None,
            sample_rate,
            samples: Some(samples),
        }
    }

    pub fn take_samples(&mut self) -> HeapCons<f32> {
        self.samples
            .take()
            .expect("input samples can only be consumed by one capture worker")
    }
}

/// An active output stream and the bounded queue consumed by its callback.
pub struct OpenOutput {
    _stream: Option<cpal::Stream>,
    pub sample_rate: u32,
    pub channels: usize,
    sink: Option<OutputSink>,
    tap: Option<HeapCons<f32>>,
}

impl OpenOutput {
    /// Output drained by the virtual clock instead of a device callback.
    pub fn from_sink(sample_rate: u32, channels: usize, sink: OutputSink) -> Self {
        Self {
            _stream: None,
            sample_rate,
            channels,
            sink: Some(sink),
            tap: None,
        }
    }

    /// What the device actually played (first channel), when opened for recording.
    pub fn take_tap(&mut self) -> Option<HeapCons<f32>> {
        self.tap.take()
    }

    pub fn take_sink(&mut self) -> OutputSink {
        self.sink
            .take()
            .expect("output sink can only be consumed by one playout worker")
    }
}

/// Creates the playout queue: the decoder pushes into the sink, the device
/// callback drains the source. The queue is lock-free so the callback never
/// waits on, or loses a period to, the decoder thread.
pub(crate) fn playout_queue(sample_rate: u32, channels: usize) -> (OutputSink, OutputSource) {
    let frames = |millis: usize| sample_rate as usize * millis / 1_000;
    let fade_frames = frames(PLAYOUT_FADE_MILLIS).max(1);
    let (producer, consumer) = HeapRb::new(frames(PLAYOUT_QUEUE_MILLIS) * channels).split();
    let (protected, protected_rx) = HeapRb::new(frames(PLAYOUT_QUEUE_MILLIS) * channels).split();
    (
        OutputSink {
            producer,
            protected,
            channels,
            sample_rate,
            prime_samples: frames(PLAYOUT_PRIME_MILLIS) * channels,
        },
        OutputSource {
            consumer,
            protected: protected_rx,
            channels,
            fade_frames,
            level: fade_frames,
        },
    )
}

/// The decoder side of the playout queue.
pub struct OutputSink {
    producer: HeapProd<f32>,
    protected: HeapProd<f32>,
    channels: usize,
    sample_rate: u32,
    prime_samples: usize,
}

impl OutputSink {
    pub fn push_interleaved(&mut self, samples: &[f32]) {
        self.push(samples, false);
    }

    pub fn push_protected_interleaved(&mut self, samples: &[f32]) {
        self.push(samples, true);
    }

    fn push(&mut self, samples: &[f32], protected: bool) {
        debug_assert_eq!(samples.len() % self.channels, 0);
        let prime = self.queued_frames() == 0;
        let producer = if protected {
            &mut self.protected
        } else {
            &mut self.producer
        };
        if prime {
            producer.push_iter(std::iter::repeat_n(0.0, self.prime_samples));
        }
        // Whole frames only, so a full queue never shifts channel alignment.
        let room = producer.vacant_len() / self.channels * self.channels;
        producer.push_slice(&samples[..samples.len().min(room)]);
    }

    /// How long audio pushed now waits in the queue: what is queued, or the
    /// silence a dry queue is primed with.
    pub fn wait(&self) -> Duration {
        let queued = self.queued_frames();
        let frames = if queued == 0 {
            self.prime_samples / self.channels
        } else {
            queued
        };
        Duration::from_secs_f64(frames as f64 / f64::from(self.sample_rate))
    }

    /// Frames waiting for the device, so a producer can pace itself instead of overflowing.
    pub fn queued_frames(&self) -> usize {
        (self.producer.occupied_len() + self.protected.occupied_len()) / self.channels
    }
}

/// The device-callback side of the playout queue.
pub struct OutputSource {
    consumer: HeapCons<f32>,
    protected: HeapCons<f32>,
    channels: usize,
    fade_frames: usize,
    // Gain in steps of 1 / fade_frames, shared by all channels.
    level: usize,
}

impl OutputSource {
    /// Fills one device period, draining suppressed reply audio silently.
    pub fn fill(&mut self, output: &mut [f32], suppressed: bool) {
        let greeting_samples = self.protected.pop_slice(output);
        let reply = &mut output[greeting_samples..];
        // Snapshot the queue before draining it. If the producer re-primes
        // while we render, its new packet belongs to the next callback.
        let queued = self.consumer.occupied_len();
        let read = queued.min(reply.len());
        self.consumer.pop_slice(&mut reply[..read]);
        if suppressed {
            reply.fill(0.0);
            self.level = self.fade_frames;
            return;
        }
        reply[read..].fill(0.0);
        // An empty queue guarantees a gap even if the producer refills it
        // immediately: it inserts priming silence first. Leave a queue with
        // even one frame still in it alone, as the next packet may be on time.
        let drained = read == queued;
        if read == 0 || (self.level == self.fade_frames && !drained) {
            return;
        }

        // A few frames may be left at the start of a period. Use the empty
        // part of this period to finish the ramp without delaying new audio.
        let frames = read / self.channels;
        let fade_out = self.fade_frames.min(reply.len() / self.channels + 1);
        let release = fade_out.saturating_sub(frames + 1);
        let end = frames + release;
        // Skip priming silence on resume and carry gain across short callbacks.
        for (i, frame) in reply[..read].chunks_exact_mut(self.channels).enumerate() {
            if self.level == 0 && frame.iter().all(|&sample| sample == 0.0) {
                continue;
            }
            self.level = (self.level + 1).min(self.fade_frames);
            let mut gain = self.level as f32 / self.fade_frames as f32;
            if drained && end - i < fade_out {
                gain = gain.min((end - i) as f32 / fade_out as f32);
            }
            for sample in frame {
                *sample *= gain;
            }
        }
        if drained {
            self.level = 0;
            if release > 0 {
                let (audio, silence) = reply.split_at_mut(read);
                let last = &audio[read - self.channels..];
                for (i, frame) in silence
                    .chunks_exact_mut(self.channels)
                    .take(release)
                    .enumerate()
                {
                    let gain = (release - i) as f32 / (release + 1) as f32;
                    for (sample, previous) in frame.iter_mut().zip(last) {
                        *sample = previous * gain;
                    }
                }
            }
        }
    }
}

pub fn list_devices(kind: DeviceKind) -> Result<Vec<AudioDevice>> {
    let host = cpal::default_host();
    let devices: Box<dyn Iterator<Item = cpal::Device>> = match kind {
        DeviceKind::Input => Box::new(
            host.input_devices()
                .context("could not enumerate input devices")?,
        ),
        DeviceKind::Output => Box::new(
            host.output_devices()
                .context("could not enumerate output devices")?,
        ),
    };

    devices
        .map(|device| {
            let id = device
                .id()
                .context("could not read audio device id")?
                .to_string();
            let name = device
                .description()
                .context("could not read audio device description")?
                .name()
                .to_owned();
            Ok(AudioDevice { id, name })
        })
        .collect()
}

pub fn open_input(
    device_id: Option<&str>,
    shared: AudioShared,
    health: AudioHealth,
) -> Result<OpenInput> {
    let device = resolve_device(DeviceKind::Input, device_id)?;
    let supported = device
        .default_input_config()
        .context("could not read the input device's default config")?;
    let sample_rate = supported.sample_rate();
    let channels = usize::from(supported.channels());
    let capacity = sample_rate as usize * DEVICE_BUFFER_MILLIS / 1_000;
    let (producer, samples) = HeapRb::new(capacity).split();
    let mut config = supported.config();
    // PulseAudio's default can batch seconds of audio, overflowing our bounded
    // capture queue and sending only fragments of speech. Request 10 ms callbacks.
    config.buffer_size =
        realtime_buffer_size(sample_rate, INPUT_CALLBACK_MILLIS, supported.buffer_size());

    let stream = match supported.sample_format() {
        SampleFormat::I8 => {
            build_input_stream::<i8>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::I16 => {
            build_input_stream::<i16>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::I24 => {
            build_input_stream::<cpal::I24>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::I32 => {
            build_input_stream::<i32>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::I64 => {
            build_input_stream::<i64>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::U8 => {
            build_input_stream::<u8>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::U16 => {
            build_input_stream::<u16>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::U24 => {
            build_input_stream::<cpal::U24>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::U32 => {
            build_input_stream::<u32>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::U64 => {
            build_input_stream::<u64>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::F32 => {
            build_input_stream::<f32>(&device, &config, channels, producer, shared, health)
        }
        SampleFormat::F64 => {
            build_input_stream::<f64>(&device, &config, channels, producer, shared, health)
        }
        format => bail!("unsupported input sample format: {format}"),
    }?;
    stream.play().context("could not start input stream")?;

    Ok(OpenInput {
        _stream: Some(stream),
        sample_rate,
        samples: Some(samples),
    })
}

pub fn open_output(
    device_id: Option<&str>,
    shared: AudioShared,
    health: AudioHealth,
    record: bool,
) -> Result<OpenOutput> {
    let device = resolve_device(DeviceKind::Output, device_id)?;
    let supported = device
        .default_output_config()
        .context("could not read the output device's default config")?;
    let sample_rate = supported.sample_rate();
    let channels = usize::from(supported.channels());
    let (sink, source) = playout_queue(sample_rate, channels);
    let (tap, recorded) = if record {
        let (producer, consumer) =
            HeapRb::new(sample_rate as usize * PLAYED_TAP_MILLIS / 1_000).split();
        (Some(producer), Some(consumer))
    } else {
        (None, None)
    };
    let callback_sink = TappedSource {
        source,
        tap,
        channels,
    };
    let mut config = supported.config();
    config.buffer_size =
        realtime_buffer_size(sample_rate, OUTPUT_CALLBACK_MILLIS, supported.buffer_size());

    let stream = match supported.sample_format() {
        SampleFormat::I8 => {
            build_output_stream::<i8>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::I16 => {
            build_output_stream::<i16>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::I24 => {
            build_output_stream::<cpal::I24>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::I32 => {
            build_output_stream::<i32>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::I64 => {
            build_output_stream::<i64>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::U8 => {
            build_output_stream::<u8>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::U16 => {
            build_output_stream::<u16>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::U24 => {
            build_output_stream::<cpal::U24>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::U32 => {
            build_output_stream::<u32>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::U64 => {
            build_output_stream::<u64>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::F32 => {
            build_output_stream::<f32>(&device, &config, callback_sink, shared, health)
        }
        SampleFormat::F64 => {
            build_output_stream::<f64>(&device, &config, callback_sink, shared, health)
        }
        format => bail!("unsupported output sample format: {format}"),
    }?;
    stream.play().context("could not start output stream")?;

    Ok(OpenOutput {
        _stream: Some(stream),
        sample_rate,
        channels,
        sink: Some(sink),
        tap: recorded,
    })
}

fn resolve_device(kind: DeviceKind, device_id: Option<&str>) -> Result<cpal::Device> {
    if device_id.is_none() || device_id == Some("default") {
        let host = cpal::default_host();
        return match kind {
            DeviceKind::Input => host
                .default_input_device()
                .context("no default input device"),
            DeviceKind::Output => host
                .default_output_device()
                .context("no default output device"),
        };
    }

    let serialized = device_id.expect("non-default device id checked above");
    let id = cpal::DeviceId::from_str(serialized).context("invalid audio device id")?;
    let host = cpal::host_from_id(id.host()).context("audio device host is unavailable")?;
    let device = host
        .device_by_id(&id)
        .with_context(|| format!("audio device not found: {serialized}"))?;
    let supports_kind = match kind {
        DeviceKind::Input => device.supports_input(),
        DeviceKind::Output => device.supports_output(),
    };
    if !supports_kind {
        bail!("audio device does not support {kind:?}: {serialized}");
    }
    Ok(device)
}

fn build_input_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    mut producer: HeapProd<f32>,
    shared: AudioShared,
    health: AudioHealth,
) -> Result<cpal::Stream>
where
    T: SizedSample + Sample,
    f32: FromSample<T>,
{
    device
        .build_input_stream::<T, _, _>(
            *config,
            move |data, info: &cpal::InputCallbackInfo| {
                let timestamp = info.timestamp();
                shared.record_input_latency(timestamp.callback.duration_since(timestamp.capture));
                for frame in data.chunks_exact(channels) {
                    let mono =
                        frame.iter().copied().map(f32::from_sample).sum::<f32>() / channels as f32;
                    // The callback must never block; newest samples are dropped on overflow.
                    let _ = producer.try_push(mono);
                }
            },
            stream_errors("input stream", health),
            None,
        )
        .context("could not build input stream")
}

/// Logs every 100th overrun or underrun after the first.
const XRUN_LOG_EVERY: u64 = 100;

/// A stream's error callback; an error ends the audio session. On Windows an overrun or
/// underrun is only logged and counted: WASAPI reports one for every capture packet flagged as
/// discontinuous, which Bluetooth headsets do several times a second while the stream runs on.
fn stream_errors(component: &'static str, health: AudioHealth) -> impl FnMut(cpal::Error) {
    let mut xruns: u64 = 0;
    move |error| {
        if cfg!(windows) && error.kind() == cpal::ErrorKind::Xrun {
            xruns += 1;
            if xruns == 1 || xruns % XRUN_LOG_EVERY == 0 {
                eprintln!("[amphionlive:audio] {component} glitch: {error} ({xruns} so far)");
            }
            return;
        }
        eprintln!("{component} error: {error}");
        health.report_failure(component, error);
    }
}

/// The playout queue's callback side, optionally copying what it plays.
struct TappedSource {
    source: OutputSource,
    tap: Option<HeapProd<f32>>,
    channels: usize,
}

impl TappedSource {
    fn fill(&mut self, output: &mut [f32], suppressed: bool) {
        self.source.fill(output, suppressed);
        if let Some(tap) = self.tap.as_mut() {
            // Never blocks; a recorder that falls a second behind loses audio.
            tap.push_iter(output.iter().step_by(self.channels).copied());
        }
    }
}

fn build_output_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut source: TappedSource,
    shared: AudioShared,
    health: AudioHealth,
) -> Result<cpal::Stream>
where
    T: SizedSample + Sample + FromSample<f32>,
{
    let mut period = Vec::new();
    device
        .build_output_stream::<T, _, _>(
            *config,
            move |data, info: &cpal::OutputCallbackInfo| {
                let timestamp = info.timestamp();
                shared.record_output_latency(timestamp.playback.duration_since(timestamp.callback));
                // Grows once to the device period, then is reused.
                period.resize(data.len(), 0.0);
                source.fill(&mut period, shared.speaker_suppressed());
                for (destination, sample) in data.iter_mut().zip(&period) {
                    *destination = T::from_sample(*sample);
                }
            },
            stream_errors("output stream", health),
            None,
        )
        .context("could not build output stream")
}

#[cfg(test)]
mod tests {
    use super::{playout_queue, realtime_buffer_size, stream_errors, DeviceKind};
    use crate::audio::AudioHealth;
    use cpal::{BufferSize, ErrorKind, SupportedBufferSize};

    #[cfg(windows)]
    #[test]
    fn keeps_the_session_through_overruns_and_underruns_on_windows() {
        let health = AudioHealth::default();
        let mut errors = stream_errors("input stream", health.clone());
        for _ in 0..250 {
            errors(ErrorKind::Xrun.into());
        }
        assert_eq!(health.failure(), None);
        errors(ErrorKind::DeviceNotAvailable.into());
        assert!(
            health.failure().is_some(),
            "a lost device still ends the session"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn ends_the_session_on_an_overrun_off_windows() {
        let health = AudioHealth::default();
        let mut errors = stream_errors("input stream", health.clone());
        errors(ErrorKind::Xrun.into());
        assert!(health.failure().is_some());
    }

    #[test]
    fn ends_the_session_on_a_lost_device() {
        let health = AudioHealth::default();
        let mut errors = stream_errors("input stream", health.clone());
        errors(ErrorKind::DeviceNotAvailable.into());
        let failure = health.failure().expect("a lost device is a failure");
        assert!(failure.starts_with("input stream: "), "{failure}");
    }

    #[test]
    fn requests_device_callbacks_of_the_given_period() {
        let range = SupportedBufferSize::Range {
            min: 1,
            max: u32::MAX,
        };
        assert_eq!(
            realtime_buffer_size(44_100, 10, &range),
            BufferSize::Fixed(441)
        );
        assert_eq!(
            realtime_buffer_size(48_000, 10, &range),
            BufferSize::Fixed(480)
        );
        assert_eq!(
            realtime_buffer_size(44_100, 30, &range),
            BufferSize::Fixed(1_323)
        );
    }

    #[test]
    fn callback_size_respects_device_limits() {
        assert_eq!(
            realtime_buffer_size(
                48_000,
                10,
                &SupportedBufferSize::Range {
                    min: 512,
                    max: 1024
                }
            ),
            BufferSize::Fixed(512)
        );
        assert_eq!(
            realtime_buffer_size(
                48_000,
                10,
                &SupportedBufferSize::Range { min: 64, max: 256 }
            ),
            BufferSize::Fixed(256)
        );
        assert_eq!(
            realtime_buffer_size(48_000, 10, &SupportedBufferSize::Unknown),
            BufferSize::Default
        );
    }

    #[test]
    fn parses_device_kinds() {
        assert_eq!(DeviceKind::parse("input").unwrap(), DeviceKind::Input);
        assert_eq!(DeviceKind::parse("output").unwrap(), DeviceKind::Output);
        assert!(DeviceKind::parse("camera").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn prefers_pulseaudio_when_its_server_is_available() {
        if cpal::available_hosts().contains(&cpal::HostId::PulseAudio) {
            assert_eq!(cpal::default_host().id(), cpal::HostId::PulseAudio);
        }
    }

    #[test]
    fn playout_wait_counts_the_queue_or_the_priming() {
        // 1 kHz keeps the numbers small: a dry queue is primed with 60 frames.
        let (mut sink, _source) = playout_queue(1_000, 2);
        assert_eq!(sink.wait().as_millis(), 60);
        sink.push_interleaved(&[1.0; 20]);
        assert_eq!(sink.wait().as_millis(), 70);
    }

    #[test]
    fn playout_queue_primes_silence_whenever_it_runs_dry() {
        // 1 kHz keeps the numbers small: 60 ms of priming is 60 frames.
        let (mut sink, mut source) = playout_queue(1_000, 2);
        sink.push_interleaved(&[1.0, 1.0]);
        // A queue that still holds audio is not primed again.
        sink.push_interleaved(&[1.5, 1.5]);
        let mut output = vec![9.0; 126];
        source.fill(&mut output, false);
        assert!(output[..120].iter().all(|sample| *sample == 0.0));
        // The two-frame burst fits entirely within the five-frame fade.
        assert_eq!(&output[120..], &[0.4, 0.4, 0.3, 0.3, 0.0, 0.0]);

        // After an underrun, the next audio is cushioned again.
        sink.push_interleaved(&[3.0, 3.0]);
        let mut output = vec![9.0; 122];
        source.fill(&mut output, false);
        assert!(output[..120].iter().all(|sample| *sample == 0.0));
        assert_eq!(&output[120..], &[0.6, 0.6]);
    }

    #[test]
    fn underrun_fades_across_periods_then_resumes_after_priming() {
        for rate in [44_100, 48_000] {
            let prime = rate as usize * 60 / 1_000;
            let fade = rate as usize * 5 / 1_000;
            for padding in [0, 20] {
                let (mut sink, mut source) = playout_queue(rate, 2);
                let packet = [1.0, -0.5].repeat(fade * 3);
                sink.push_interleaved(&packet);
                let mut output = vec![9.0; (prime + padding) * 2 + packet.len()];
                // Test both an exact boundary and partial zero filling.
                let split = (prime + fade) * 2;
                source.fill(&mut output[..split], false);
                source.fill(&mut output[split..], false);
                assert_eq!(
                    &output[prime * 2..(prime + fade * 2) * 2],
                    &packet[..fade * 4]
                );
                let end = (prime + fade * 3) * 2;
                assert!(output[end..].iter().all(|&s| s == 0.0));
                let tail = &output[end - fade * 2..end];

                // The first new packet has an additional silent lead-in.
                sink.push_interleaved(&[0.0; 6]);
                sink.push_interleaved(&packet);
                let mut next = vec![9.0; (prime + 3 + 2 * fade) * 2];
                let attack_split = (prime + fade / 2) * 2;
                source.fill(&mut next[..attack_split], false);
                source.fill(&mut next[attack_split..], false);
                let onset = (prime + 3) * 2;
                assert!(next[..onset].iter().all(|&s| s == 0.0));
                for i in 0..fade {
                    let gain = (i + 1) as f32 / fade as f32;
                    let last = (fade - i - 1) * 2;
                    let first = onset + i * 2;
                    assert_eq!(&tail[last..last + 2], &[gain, -0.5 * gain]);
                    assert_eq!(&next[first..first + 2], &[gain, -0.5 * gain]);
                }
                assert_eq!(&next[onset + fade * 2..], &packet[..fade * 2]);
            }
        }
    }

    #[test]
    fn a_sliver_after_a_full_period_releases_into_the_empty_output() {
        for spare in [1, 10] {
            for period in [128, 1440] {
                let (mut sink, mut source) = playout_queue(48_000, 2);
                sink.push_interleaved(&[1.0, -0.5].repeat(period + spare));
                source.fill(&mut [0.0; 2880 * 2], false); // priming
                let mut output = vec![0.0; period * 2];
                source.fill(&mut output, false);
                assert_eq!(output, [1.0, -0.5].repeat(period));
                source.fill(&mut output, false);
                // At most one gain step between the preceding full-scale
                // sample, the remaining PCM, the release, and silence.
                let span = 240.min(period + 1);
                for (i, frame) in output.chunks_exact(2).enumerate() {
                    let gain = span.saturating_sub(i + 1) as f32 / span as f32;
                    assert!((frame[0] - gain).abs() < 1e-6);
                    assert_eq!(frame[1], -0.5 * frame[0]);
                }
                source.fill(&mut output, false);
                assert!(output.iter().all(|&s| s == 0.0));
            }
        }
    }

    #[test]
    fn continuous_packets_and_protected_greeting_keep_their_gain() {
        let (mut sink, mut source) = playout_queue(1_000, 1);
        // Leave just one frame queued at each boundary.
        sink.push_interleaved(&[0.5; 1]);
        source.fill(&mut [0.0; 60], false);
        for _ in 0..10 {
            sink.push_interleaved(&[0.5; 10]);
            let mut output = [0.0; 10];
            source.fill(&mut output, false);
            assert_eq!(output, [0.5; 10]);
        }
        // Reach the end of the reply, then play the greeting unmodified
        // through suppression. A discarded reply must not leak on resume.
        let mut last = [0.0; 1];
        source.fill(&mut last, false);
        assert_eq!(last, [0.25]);
        sink.push_protected_interleaved(&[0.75; 2]);
        sink.push_interleaved(&[0.25; 8]);
        let mut output = [9.0; 70];
        source.fill(&mut output, true);
        assert_eq!(output[..60], [0.0; 60]);
        assert_eq!(output[60..62], [0.75; 2]);
        assert_eq!(output[62..], [0.0; 8]);
        source.fill(&mut output, false);
        assert_eq!(output, [0.0; 70]);
    }

    #[test]
    fn playout_queue_keeps_frames_whole_when_full() {
        let (mut sink, mut source) = playout_queue(1_000, 2);
        // 500 ms of capacity = 1000 samples, 120 of which are priming.
        sink.push_interleaved(&vec![0.5; 2_000]);
        let mut output = vec![0.0; 1_002];
        source.fill(&mut output, false);
        assert_eq!(output.iter().filter(|sample| **sample > 0.0).count(), 880);
        assert!(output[120..992].iter().all(|&sample| sample == 0.5));
        assert_eq!(output[1_000..], [0.0, 0.0]);
    }

    #[test]
    fn playout_queue_drains_while_suppressed() {
        let (mut sink, mut source) = playout_queue(1_000, 2);
        sink.push_interleaved(&[1.0, 1.0]);
        let mut output = vec![1.0; 122];
        source.fill(&mut output, true);
        assert!(output.iter().all(|sample| *sample == 0.0));
        source.fill(&mut output, false);
        assert!(output.iter().all(|sample| *sample == 0.0));
    }
}
