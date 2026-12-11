use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use ringbuf::traits::{Producer, Split};
use ringbuf::{HeapProd, HeapRb};
use tokio::sync::mpsc::UnboundedSender;

use crate::audio::{AudioHealth, AudioShared, PROCESSING_BLOCK_SAMPLES, PROCESSING_SAMPLE_RATE};
use crate::clip::read_wav;
use crate::devices::{playout_queue, OpenInput, OpenOutput, OutputSource};
use crate::ipc::Outbound;
use crate::recording::{epoch_ms, peak, seconds, PlaybackTracker, Recorder};

const TICK: Duration = Duration::from_millis(10);
const INPUT_QUEUE_MILLIS: usize = 200;

/// Virtual devices for synthetic sessions. One 10 ms clock hands injected speech
/// to capture and drains playout in real time, so both recorded tracks share a
/// single timeline with no drift between them.
pub struct VirtualIo {
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    queue: Arc<Mutex<InjectionQueue>>,
    /// Wall-clock time of the first sample, in epoch milliseconds.
    pub epoch_ms: f64,
}

impl VirtualIo {
    pub fn start(
        record_dir: Option<&Path>,
        shared: AudioShared,
        health: AudioHealth,
        events: UnboundedSender<Outbound>,
    ) -> Result<(Self, OpenInput, OpenOutput)> {
        let recorder = record_dir.map(Recorder::create).transpose()?;
        let rate = PROCESSING_SAMPLE_RATE;
        let (input, samples) = HeapRb::new(rate as usize * INPUT_QUEUE_MILLIS / 1_000).split();
        let (sink, source) = playout_queue(rate, 1);
        let queue = Arc::new(Mutex::new(InjectionQueue::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let epoch_ms = epoch_ms()?;

        let clock = Clock {
            queue: Arc::clone(&queue),
            input,
            source,
            recorder,
            shared,
            events,
        };
        let worker_stop = Arc::clone(&stop);
        let worker = thread::Builder::new()
            .name("amphionlive-virtual-clock".to_owned())
            .spawn(move || {
                if let Err(error) = clock.run(&worker_stop) {
                    eprintln!("virtual clock stopped: {error:#}");
                    health.report_failure("virtual clock", format!("{error:#}"));
                }
            })
            .context("could not start virtual clock")?;

        Ok((
            Self {
                stop,
                worker: Some(worker),
                queue,
                epoch_ms,
            },
            OpenInput::from_samples(rate, samples),
            OpenOutput::from_sink(rate, 1, sink),
        ))
    }

    /// Queues a WAV file as microphone speech after anything already queued.
    /// Returns its start and end on the session clock, in seconds.
    pub fn inject_wav(&self, path: &Path) -> Result<(f64, f64)> {
        let samples = read_wav(path)?;
        let (start, end) = self
            .queue
            .lock()
            .map_err(|_| anyhow::anyhow!("injection queue lock is poisoned"))?
            .schedule(&samples);
        Ok((seconds(start), seconds(end)))
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            if worker.join().is_err() {
                eprintln!("virtual clock panicked");
            }
        }
    }
}

impl Drop for VirtualIo {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Clock {
    queue: Arc<Mutex<InjectionQueue>>,
    input: HeapProd<f32>,
    source: OutputSource,
    recorder: Option<Recorder>,
    shared: AudioShared,
    events: UnboundedSender<Outbound>,
}

impl Clock {
    fn run(mut self, stop: &AtomicBool) -> Result<()> {
        let started = Instant::now();
        let mut tracker = PlaybackTracker::default();
        let mut user = [0.0_f32; PROCESSING_BLOCK_SAMPLES];
        let mut assistant = [0.0_f32; PROCESSING_BLOCK_SAMPLES];
        let mut block: u64 = 0;

        while !stop.load(Ordering::Relaxed) {
            // Deadlines come from the start time, so a late tick is caught up
            // instead of shifting every later one.
            let deadline = started + TICK * u32::try_from(block).unwrap_or(u32::MAX);
            if let Some(wait) = deadline.checked_duration_since(Instant::now()) {
                thread::sleep(wait);
            }

            self.queue
                .lock()
                .map_err(|_| anyhow::anyhow!("injection queue lock is poisoned"))?
                .next_block(&mut user);
            self.input.push_slice(&user);
            let suppressed = self.shared.speaker_suppressed();
            self.source.fill(&mut assistant, suppressed);

            if let Some(recorder) = self.recorder.as_mut() {
                recorder.write(&user, &assistant)?;
            }
            if let Some(event) = tracker.observe(block, peak(&assistant), suppressed) {
                // The reader may already be gone during shutdown.
                let _ = self.events.send(Outbound::Audio(event));
            }
            block += 1;
        }

        if let Some(event) = tracker.finish() {
            let _ = self.events.send(Outbound::Audio(event));
        }
        if let Some(recorder) = self.recorder.as_mut() {
            recorder.flush()?;
        }
        Ok(())
    }
}

/// Microphone speech waiting to be played into capture. Silence fills the gaps.
#[derive(Default)]
struct InjectionQueue {
    pending: VecDeque<f32>,
    /// Samples already handed to capture.
    played: u64,
}

impl InjectionQueue {
    fn schedule(&mut self, samples: &[f32]) -> (u64, u64) {
        let start = self.played + self.pending.len() as u64;
        self.pending.extend(samples);
        (start, start + samples.len() as u64)
    }

    fn next_block(&mut self, block: &mut [f32]) {
        for sample in block.iter_mut() {
            *sample = self.pending.pop_front().unwrap_or(0.0);
        }
        self.played += block.len() as u64;
    }
}

#[cfg(test)]
mod tests {
    use super::InjectionQueue;

    #[test]
    fn injections_queue_back_to_back_after_what_has_played() {
        let mut queue = InjectionQueue::default();
        let mut block = [9.0_f32; 4];
        queue.next_block(&mut block);
        assert_eq!(block, [0.0; 4]);
        assert_eq!(queue.schedule(&[1.0, 2.0, 3.0]), (4, 7));
        assert_eq!(queue.schedule(&[4.0]), (7, 8));
        queue.next_block(&mut block);
        assert_eq!(block, [1.0, 2.0, 3.0, 4.0]);
        queue.next_block(&mut block);
        assert_eq!(block, [0.0; 4]);
        assert_eq!(queue.schedule(&[5.0]), (12, 13));
    }
}
