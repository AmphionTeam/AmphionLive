use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use ringbuf::traits::Consumer;
use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Resampler};
use crate::audio::{
    AudioHealth, AudioShared, EchoDelay, PROCESSING_BLOCK_SAMPLES, PROCESSING_SAMPLE_RATE,
};
use crate::capture::{capture_backlog, duration_of, skip_stale_capture, RateConverter};
    _input: OpenInput,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

        processing: bool,
        let stop = Arc::new(AtomicBool::new(false));
        let worker_stop = Arc::clone(&stop);
        let sample_rate = input.sample_rate;
        let samples = input.take_samples();
        let worker = thread::Builder::new()
                    processing,
        Ok(Self {
            _input: input,
            stop,
            worker: Some(worker),
        })
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run_capture(
    mut samples: ringbuf::HeapCons<f32>,
    sample_rate: u32,
    processing: bool,
    let mut converter = RateConverter::new(sample_rate)?;
    let mut source = VecDeque::new();
    let mut at_48k = VecDeque::new();
    let mut read_buffer = [0.0_f32; 2_048];
    let mut capture_block = [0.0_f32; PROCESSING_BLOCK_SAMPLES];
    let mut processed_block = [0.0_f32; PROCESSING_BLOCK_SAMPLES];
    let mut echo_delay = EchoDelay::new();
        if skip_stale_capture(&mut samples, &mut source, &mut at_48k, sample_rate).is_some() {
            converter = RateConverter::new(sample_rate)?;
            pcm.clear();
        }
        let read = samples.pop_slice(&mut read_buffer);
        source.extend(read_buffer[..read].iter().copied());
        converter.process_available(&mut source, &mut at_48k)?;
        while at_48k.len() >= PROCESSING_BLOCK_SAMPLES {
            for sample in &mut capture_block {
                *sample = at_48k.pop_front().expect("block length checked");
            }
            if !processing {
                processed_block = capture_block;
            } else {
                // This block's first sample waited behind everything still unprocessed.
                let waited = capture_backlog(&samples, &source, &at_48k, sample_rate)
                    + duration_of(PROCESSING_BLOCK_SAMPLES, PROCESSING_SAMPLE_RATE);
                let mut processor = shared
                    .processor
                    .lock()
                    .map_err(|_| anyhow::anyhow!("audio processor lock is poisoned"))?;
                echo_delay.update(&mut processor, &shared, waited);
                processor
                    .process_capture_f32(&[&capture_block], &mut [&mut processed_block])
                    .context("capture audio processing failed")?;
            }
            shared.observe_microphone(&processed_block);
            let mut output = vec![0.0_f32; resampler.output_frames_max()];
        output_rate: u32,
        output_channels: usize,
        sink: OutputSink,
        shared: AudioShared,
    ) -> Result<Self> {
            converter: OutputRateConverter::new(output_rate)?,
                .process_into_buffer(&input_adapter, &mut output_adapter, None)
                    .map_err(|_| anyhow::anyhow!("audio processor lock is poisoned"))?;
                processor
                    .process_render_f32(&[&block], &mut [&mut analyzed])
            let mut at_device_rate = Vec::new();
            self.converter.process_block(&block, &mut at_device_rate)?;
            let interleaved = interleave_mono(&at_device_rate, self.output_channels);
            // The canceller hears this block now; the speaker plays it after the queue.
            self.shared.record_render_wait(self.sink.wait());
    use rubato::audioadapter_buffers::direct::InterleavedSlice;
    use rubato::{Fft, FixedSync, Resampler};
    use crate::audio::AudioShared;
    use crate::devices::playout_queue;

            let mut output = vec![0.0_f32; resampler.output_frames_max()];
