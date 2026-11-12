use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use ringbuf::traits::Consumer;
use ringbuf::HeapCons;
use tokio::sync::mpsc::UnboundedSender;

use crate::audio::{AudioShared, PROCESSING_BLOCK_SAMPLES, PROCESSING_SAMPLE_RATE};
use crate::capture::RateConverter;
use crate::clip::to_i16;
use crate::ipc::{AudioEvent, Outbound};

// Assistant audio above this peak counts as speech.
const ACTIVE_PEAK: f32 = 0.002;
// Quiet blocks that end a playback span; shorter pauses stay inside it.
pub const PLAYBACK_HANG_BLOCKS: u64 = 80;
// Played audio waits this long at least before it is paired with the
// microphone, so device callbacks that arrive late do not punch gaps into it.
const MIN_ALIGN_MILLIS: usize = 60;
// How far the played-audio queue may drift from its target before a sample is
// dropped or repeated to pull it back.
const DRIFT_SLACK_MILLIS: usize = 40;

/// Both tracks as s16le mono at the processing rate, one block at a time.
pub struct Recorder {
    user: BufWriter<File>,
    assistant: BufWriter<File>,
}

impl Recorder {
    pub fn create(dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(dir)
            .with_context(|| format!("could not create {}", dir.display()))?;
        let open = |name: &str| -> Result<BufWriter<File>> {
            let path = dir.join(name);
            File::create(&path)
                .map(BufWriter::new)
                .with_context(|| format!("could not create {}", path.display()))
        };
        Ok(Self {
            user: open("user.pcm")?,
            assistant: open("assistant.pcm")?,
        })
    }

    pub fn write(&mut self, user: &[f32], assistant: &[f32]) -> Result<()> {
        write_pcm(&mut self.user, user).context("could not record user audio")?;
        write_pcm(&mut self.assistant, assistant).context("could not record assistant audio")
    }

    pub fn flush(&mut self) -> Result<()> {
        self.user.flush().context("could not flush user audio")?;
        self.assistant
            .flush()
            .context("could not flush assistant audio")
    }
}

fn write_pcm(writer: &mut impl Write, samples: &[f32]) -> std::io::Result<()> {
    let mut bytes = [0_u8; PROCESSING_BLOCK_SAMPLES * 2];
    for (chunk, sample) in bytes.chunks_exact_mut(2).zip(samples) {
        chunk.copy_from_slice(&to_i16(*sample).to_le_bytes());
    }
    writer.write_all(&bytes[..samples.len() * 2])
}

/// Turns per-block assistant levels into playback spans.
#[derive(Default)]
pub struct PlaybackTracker {
    started: Option<u64>,
    last_active: u64,
    truncated: bool,
}

impl PlaybackTracker {
    pub fn observe(&mut self, block: u64, peak: f32, suppressed: bool) -> Option<AudioEvent> {
        if self.started.is_some() && suppressed {
            self.truncated = true;
        }
        if peak > ACTIVE_PEAK {
            self.last_active = block;
            if self.started.is_none() {
                self.started = Some(block);
                self.truncated = false;
                return Some(AudioEvent::Playback {
                    state: "started",
                    at: seconds(block * PROCESSING_BLOCK_SAMPLES as u64),
                    truncated: None,
                });
            }
        } else if self.started.is_some() && block - self.last_active >= PLAYBACK_HANG_BLOCKS {
            return self.finish();
        }
        None
    }

    pub fn finish(&mut self) -> Option<AudioEvent> {
        self.started.take()?;
        Some(AudioEvent::Playback {
            state: "ended",
            at: seconds((self.last_active + 1) * PROCESSING_BLOCK_SAMPLES as u64),
            truncated: Some(self.truncated),
        })
    }
}

/// Recording on real devices. The microphone's blocks set the clock; played
/// audio, tapped from the output callback, is paired with each one.
pub struct LiveRecording {
    recorder: Recorder,
    played: PlayedAudio,
    tracker: PlaybackTracker,
    events: UnboundedSender<Outbound>,
    block: u64,
}

impl LiveRecording {
    pub fn new(
        dir: &Path,
        tap: HeapCons<f32>,
        tap_rate: u32,
        delay_ms: usize,
        events: UnboundedSender<Outbound>,
    ) -> Result<Self> {
        Ok(Self {
            recorder: Recorder::create(dir)?,
            played: PlayedAudio::new(tap, tap_rate, delay_ms)?,
            tracker: PlaybackTracker::default(),
            events,
            block: 0,
        })
    }

    /// Records one microphone block and the played audio that goes with it.
    pub fn record(&mut self, user: &[f32], shared: &AudioShared) -> Result<()> {
        let mut assistant = [0.0_f32; PROCESSING_BLOCK_SAMPLES];
        self.played.next_block(&mut assistant)?;
        self.recorder.write(user, &assistant)?;
        let suppressed = shared.speaker_suppressed();
        if let Some(event) = self
            .tracker
            .observe(self.block, peak(&assistant), suppressed)
        {
            // The reader may already be gone during shutdown.
            let _ = self.events.send(Outbound::Audio(event));
        }
        self.block += 1;
        Ok(())
    }

    pub fn finish(&mut self) -> Result<()> {
        if let Some(event) = self.tracker.finish() {
            let _ = self.events.send(Outbound::Audio(event));
        }
        self.recorder.flush()
    }
}

/// Played audio waiting to be paired with the microphone. It is held back by
/// the playout-plus-capture latency, so both tracks line up in acoustic time,
/// and nudged one sample at a time when the two devices' clocks drift apart.
struct PlayedAudio {
    tap: HeapCons<f32>,
    converter: RateConverter,
    source: VecDeque<f32>,
    queue: VecDeque<f32>,
    target: usize,
    slack: usize,
}

impl PlayedAudio {
    fn new(tap: HeapCons<f32>, tap_rate: u32, delay_ms: usize) -> Result<Self> {
        let samples = |millis: usize| PROCESSING_SAMPLE_RATE as usize * millis / 1_000;
        let target = samples(delay_ms.max(MIN_ALIGN_MILLIS));
        Ok(Self {
            tap,
            converter: RateConverter::new(tap_rate)?,
            source: VecDeque::new(),
            queue: std::iter::repeat_n(0.0, target).collect(),
            target,
            slack: samples(DRIFT_SLACK_MILLIS),
        })
    }

    fn next_block(&mut self, block: &mut [f32]) -> Result<()> {
        let mut read = [0.0_f32; 1_024];
        loop {
            let count = self.tap.pop_slice(&mut read);
            if count == 0 {
                break;
            }
            self.source.extend(&read[..count]);
        }
        self.converter
            .process_available(&mut self.source, &mut self.queue)?;
        pair_block(&mut self.queue, block, self.target, self.slack);
        Ok(())
    }
}

/// Takes one block from the played-audio queue, correcting drift by one sample.
fn pair_block(queue: &mut VecDeque<f32>, block: &mut [f32], target: usize, slack: usize) {
    if queue.len() > target + slack {
        queue.pop_front();
    } else if queue.len() + slack < target {
        queue.push_front(queue.front().copied().unwrap_or(0.0));
    }
    for sample in block.iter_mut() {
        // An empty queue means the speaker callback stalled; it played silence.
        *sample = queue.pop_front().unwrap_or(0.0);
    }
}

pub fn peak(samples: &[f32]) -> f32 {
    samples
        .iter()
        .map(|sample| sample.abs())
        .fold(0.0, f32::max)
}

pub fn seconds(samples: u64) -> f64 {
    samples as f64 / f64::from(PROCESSING_SAMPLE_RATE)
}

/// The current wall-clock time in epoch milliseconds.
pub fn epoch_ms() -> Result<f64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("system clock is before 1970")?
        .as_secs_f64()
        * 1_000.0)
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::{pair_block, PlaybackTracker, PLAYBACK_HANG_BLOCKS};
    use crate::ipc::AudioEvent;

    #[test]
    fn playback_spans_bridge_short_pauses() {
        let mut tracker = PlaybackTracker::default();
        assert!(tracker.observe(0, 0.0, false).is_none());
        assert_eq!(
            tracker.observe(1, 0.5, false),
            Some(AudioEvent::Playback {
                state: "started",
                at: 0.01,
                truncated: None
            })
        );
        // A pause shorter than the hang time stays inside the span.
        assert!(tracker.observe(10, 0.0, false).is_none());
        assert!(tracker.observe(20, 0.5, false).is_none());
        let end = 20 + PLAYBACK_HANG_BLOCKS;
        assert!(tracker.observe(end - 1, 0.0, false).is_none());
        assert_eq!(
            tracker.observe(end, 0.0, false),
            Some(AudioEvent::Playback {
                state: "ended",
                at: 0.21,
                truncated: Some(false)
            })
        );
    }

    #[test]
    fn suppression_marks_the_span_truncated() {
        let mut tracker = PlaybackTracker::default();
        tracker.observe(0, 0.5, false);
        tracker.observe(1, 0.0, true);
        assert_eq!(
            tracker.finish(),
            Some(AudioEvent::Playback {
                state: "ended",
                at: 0.01,
                truncated: Some(true)
            })
        );
        assert!(tracker.finish().is_none());
    }

    #[test]
    fn played_audio_keeps_its_place_within_the_slack() {
        let mut queue: VecDeque<f32> = (0..10).map(|value| value as f32).collect();
        let mut block = [0.0_f32; 2];
        pair_block(&mut queue, &mut block, 10, 2);
        assert_eq!(block, [0.0, 1.0]);
    }

    #[test]
    fn a_running_ahead_queue_drops_one_sample() {
        let mut queue: VecDeque<f32> = (0..13).map(|value| value as f32).collect();
        let mut block = [0.0_f32; 2];
        pair_block(&mut queue, &mut block, 10, 2);
        assert_eq!(block, [1.0, 2.0]);
    }

    #[test]
    fn a_falling_behind_queue_repeats_one_sample() {
        let mut queue: VecDeque<f32> = (0..7).map(|value| value as f32).collect();
        let mut block = [9.0_f32; 2];
        pair_block(&mut queue, &mut block, 10, 2);
        assert_eq!(block, [0.0, 0.0]);
        assert_eq!(queue.len(), 6);
    }

    #[test]
    fn a_stalled_speaker_reads_as_silence() {
        let mut queue = VecDeque::from(vec![0.5_f32]);
        let mut block = [9.0_f32; 3];
        pair_block(&mut queue, &mut block, 1, 0);
        assert_eq!(block, [0.5, 0.0, 0.0]);
    }
}
