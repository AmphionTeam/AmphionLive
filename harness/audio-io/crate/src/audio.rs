use std::env;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use sonora::config::{
    AdaptiveDigital, EchoCanceller, GainController2, HighPassFilter, NoiseSuppression,
};
use sonora::{AudioProcessing, Config, StreamConfig};

pub const PROCESSING_SAMPLE_RATE: u32 = 48_000;
pub const PROCESSING_BLOCK_SAMPLES: usize = 480;

const AEC_DELAY_ENV: &str = "AMPHIONLIVE_AEC_DELAY_MS";
const DEFAULT_AEC_DELAY_MS: i32 = 50;
const MAX_AEC_DELAY_MS: i32 = 500;
// A smoothed delay that moves less than this keeps the canceller's setting.
const AEC_DELAY_STEP_MS: i32 = 5;
// A change this large is logged, so drift shows in AMPHIONLIVE_LOG.
const AEC_DELAY_LOG_STEP_MS: i32 = 25;
// Per-block weight of a new measurement: about half a second to follow a change,
// so the bursty queues of a shared audio server do not move the canceller every block.
const AEC_DELAY_SMOOTHING: f64 = 0.02;

#[derive(Clone, Default)]
pub struct AudioHealth {
    failure: Arc<Mutex<Option<String>>>,
}

impl AudioHealth {
    pub fn report_failure(&self, component: &str, error: impl std::fmt::Display) {
        let Ok(mut failure) = self.failure.lock() else {
            return;
        };
        if failure.is_none() {
            *failure = Some(format!("{component}: {error}"));
        }
    }

    pub fn failure(&self) -> Option<String> {
        match self.failure.lock() {
            Ok(failure) => failure.clone(),
            Err(_) => Some("audio health lock is poisoned".to_owned()),
        }
    }
}

#[derive(Clone)]
pub struct AudioShared {
    pub processor: Arc<Mutex<AudioProcessing>>,
    microphone_muted: Arc<AtomicBool>,
    speaker_suppressed: Arc<AtomicBool>,
    microphone_peak: Arc<AtomicU32>,
    speaker_peak: Arc<AtomicU32>,
    /// Measured parts of the echo path, in microseconds; see [`EchoDelay`].
    render_wait_us: Arc<AtomicU32>,
    output_latency_us: Arc<AtomicU32>,
    input_latency_us: Arc<AtomicU32>,
    /// `AMPHIONLIVE_AEC_DELAY_MS`: a calibrated delay that replaces the measured one.
    fixed_delay_ms: Option<i32>,
}

impl AudioShared {
    pub fn new() -> Result<Self> {
        let fixed_delay_ms = aec_delay_override()?;
        let stream_delay_ms = fixed_delay_ms.unwrap_or(DEFAULT_AEC_DELAY_MS);
        let mut processor = AudioProcessing::builder()
            .config(Config {
                echo_canceller: Some(EchoCanceller::default()),
                noise_suppression: Some(NoiseSuppression::default()),
                gain_controller2: Some(GainController2 {
                    adaptive_digital: Some(AdaptiveDigital::default()),
                    ..Default::default()
                }),
                high_pass_filter: Some(HighPassFilter::default()),
                ..Default::default()
            })
            .capture_config(StreamConfig::new(PROCESSING_SAMPLE_RATE, 1))
            .render_config(StreamConfig::new(PROCESSING_SAMPLE_RATE, 1))
            .build();

        // Sonora defines this as render-analysis-to-output plus capture-to-processing.
        // It starts conservative; capture then measures it per block, unless the
        // environment override fixes it for hardware calibration.
        processor
            .set_stream_delay_ms(stream_delay_ms)
            .context("could not configure the AEC stream delay")?;

        Ok(Self {
            processor: Arc::new(Mutex::new(processor)),
            microphone_muted: Arc::new(AtomicBool::new(false)),
            speaker_suppressed: Arc::new(AtomicBool::new(false)),
            microphone_peak: Arc::new(AtomicU32::new(0.0_f32.to_bits())),
            speaker_peak: Arc::new(AtomicU32::new(0.0_f32.to_bits())),
            render_wait_us: Arc::new(AtomicU32::new(0)),
            output_latency_us: Arc::new(AtomicU32::new(0)),
            input_latency_us: Arc::new(AtomicU32::new(0)),
            fixed_delay_ms,
        })
    }

    /// How long a block just analyzed for echo waits before the device plays it.
    pub fn record_render_wait(&self, wait: Duration) {
        store_micros(&self.render_wait_us, wait);
    }

    /// From an output callback: how far ahead of playback the device asks for audio.
    pub fn record_output_latency(&self, latency: Duration) {
        store_micros(&self.output_latency_us, latency);
    }

    /// From an input callback: how long ago the device captured what it delivers.
    pub fn record_input_latency(&self, latency: Duration) {
        store_micros(&self.input_latency_us, latency);
    }

    /// The parts of the echo path, in milliseconds: playout queue, output
    /// device, input device, and the capture block's own wait.
    fn echo_path_ms(&self, capture_wait: Duration) -> [f64; 4] {
        let ms = |micros: &AtomicU32| f64::from(micros.load(Ordering::Relaxed)) / 1_000.0;
        [
            ms(&self.render_wait_us),
            ms(&self.output_latency_us),
            ms(&self.input_latency_us),
            capture_wait.as_secs_f64() * 1_000.0,
        ]
    }

    pub fn set_controls(&self, microphone_muted: bool, speaker_suppressed: bool) {
        self.microphone_muted
            .store(microphone_muted, Ordering::Relaxed);
        self.speaker_suppressed
            .store(speaker_suppressed, Ordering::Relaxed);
    }

    pub fn microphone_muted(&self) -> bool {
        self.microphone_muted.load(Ordering::Relaxed)
    }

    pub fn speaker_suppressed(&self) -> bool {
        self.speaker_suppressed.load(Ordering::Relaxed)
    }

    pub fn observe_microphone(&self, samples: &[f32]) {
        observe_peak(&self.microphone_peak, samples);
    }

    pub fn observe_speaker(&self, samples: &[f32]) {
        observe_peak(&self.speaker_peak, samples);
    }

    pub fn take_levels(&self) -> (f32, f32) {
        (
            f32::from_bits(
                self.microphone_peak
                    .swap(0.0_f32.to_bits(), Ordering::Relaxed),
            ),
            f32::from_bits(self.speaker_peak.swap(0.0_f32.to_bits(), Ordering::Relaxed)),
        )
    }
}

/// Keeps the echo canceller's delay at the measured echo path, as Codex's voice
/// host does, instead of one fixed value that drifts with the device.
pub struct EchoDelay {
    smoothed: Option<f64>,
    applied: i32,
    logged: i32,
}

impl EchoDelay {
    pub fn new() -> Self {
        Self {
            smoothed: None,
            applied: DEFAULT_AEC_DELAY_MS,
            logged: DEFAULT_AEC_DELAY_MS,
        }
    }

    /// Before processing a capture block that waited `capture_wait` since it was captured.
    pub fn update(
        &mut self,
        processor: &mut AudioProcessing,
        shared: &AudioShared,
        capture_wait: Duration,
    ) {
        if shared.fixed_delay_ms.is_some() {
            return;
        }
        let parts = shared.echo_path_ms(capture_wait);
        let measured = parts.iter().sum::<f64>().min(f64::from(MAX_AEC_DELAY_MS));
        let smoothed = match self.smoothed {
            Some(previous) => previous + AEC_DELAY_SMOOTHING * (measured - previous),
            None => measured,
        };
        self.smoothed = Some(smoothed);
        let delay = smoothed.round() as i32;
        if (delay - self.applied).abs() < AEC_DELAY_STEP_MS {
            return;
        }
        // The delay is within the canceller's range, so this cannot fail.
        let _ = processor.set_stream_delay_ms(delay);
        self.applied = delay;
        if (delay - self.logged).abs() >= AEC_DELAY_LOG_STEP_MS {
            self.logged = delay;
            let [queue, output, input, capture] = parts.map(|part| part.round() as i64);
            eprintln!(
                "[amphionlive:audio] echo delay now {delay} ms (playout queue {queue}, output {output}, input {input}, capture {capture})"
            );
        }
    }
}

fn store_micros(destination: &AtomicU32, duration: Duration) {
    let micros = duration.as_micros().min(u128::from(u32::MAX)) as u32;
    destination.store(micros, Ordering::Relaxed);
}

/// The AEC delay a recording aligns played audio by: the override, else the starting default.
pub fn configured_aec_delay_ms() -> Result<i32> {
    Ok(aec_delay_override()?.unwrap_or(DEFAULT_AEC_DELAY_MS))
}

/// `AMPHIONLIVE_AEC_DELAY_MS`, when set.
pub fn aec_delay_override() -> Result<Option<i32>> {
    let setting = match env::var(AEC_DELAY_ENV) {
        Err(env::VarError::NotPresent) => env::var("LIVECODE_AEC_DELAY_MS"),
        setting => setting,
    };
    let value = match setting {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => return Ok(None),
        Err(error) => return Err(error).context("AMPHIONLIVE_AEC_DELAY_MS is not valid Unicode"),
    };
    let delay = value
        .parse::<i32>()
        .with_context(|| format!("{AEC_DELAY_ENV} must be an integer from 0 to 500"))?;
    if !(0..=MAX_AEC_DELAY_MS).contains(&delay) {
        bail!("{AEC_DELAY_ENV} must be between 0 and {MAX_AEC_DELAY_MS} milliseconds");
    }
    Ok(Some(delay))
}

fn observe_peak(destination: &AtomicU32, samples: &[f32]) {
    let peak = samples
        .iter()
        .copied()
        .filter(|sample| sample.is_finite())
        .map(f32::abs)
        .fold(0.0_f32, f32::max)
        .clamp(0.0, 1.0);
    destination.fetch_max(peak.to_bits(), Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{AudioHealth, AudioShared, EchoDelay};

    #[test]
    fn echo_delay_follows_the_measured_echo_path() {
        let shared = AudioShared::new().unwrap();
        // A calibrated delay set in the environment replaces the measurement.
        if shared.fixed_delay_ms.is_some() {
            return;
        }
        shared.record_render_wait(Duration::from_millis(60));
        shared.record_output_latency(Duration::from_millis(20));
        shared.record_input_latency(Duration::from_millis(10));
        let mut delay = EchoDelay::new();
        let mut processor = shared.processor.lock().unwrap();
        // The first measurement applies at once.
        delay.update(&mut processor, &shared, Duration::from_millis(15));
        assert_eq!(processor.stream_delay_ms(), 105);

        // One outlying block barely moves it.
        shared.record_render_wait(Duration::from_millis(200));
        delay.update(&mut processor, &shared, Duration::from_millis(15));
        assert_eq!(processor.stream_delay_ms(), 105);

        // A lasting change is followed within about half a second of blocks,
        // and never past the canceller's range.
        shared.record_render_wait(Duration::from_secs(2));
        for _ in 0..300 {
            delay.update(&mut processor, &shared, Duration::ZERO);
        }
        assert!((495..=500).contains(&processor.stream_delay_ms()));
    }

    #[test]
    fn health_retains_the_first_pipeline_failure() {
        let health = AudioHealth::default();
        health.report_failure("capture pipeline", "device removed");
        health.report_failure("output stream", "device removed");
        assert_eq!(
            health.failure().as_deref(),
            Some("capture pipeline: device removed")
        );
    }

    #[test]
    fn controls_and_peak_windows_are_shared() {
        let state = AudioShared::new().unwrap();
        let clone = state.clone();

        clone.set_controls(true, true);
        assert!(state.microphone_muted());
        assert!(state.speaker_suppressed());

        clone.observe_microphone(&[-0.25, 0.8, f32::NAN]);
        clone.observe_speaker(&[1.5]);
        assert_eq!(state.take_levels(), (0.8, 1.0));
        assert_eq!(state.take_levels(), (0.0, 0.0));
    }
}
