use std::fs;
use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use flacenc::component::BitRepr;
use flacenc::error::Verify;
use hound::{SampleFormat, WavReader};
use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Resampler};

use crate::audio::PROCESSING_SAMPLE_RATE;

/// Dataset audio: 16 kHz mono 16-bit FLAC.
pub const DATASET_SAMPLE_RATE: u32 = 16_000;
const RESAMPLER_CHUNK: usize = 1_024;

/// Reads a WAV file as mono f32 at the processing rate.
pub fn read_wav(path: &Path) -> Result<Vec<f32>> {
    let mut reader =
        WavReader::open(path).with_context(|| format!("could not open {}", path.display()))?;
    let spec = reader.spec();
    let channels = usize::from(spec.channels);
    if channels == 0 {
        bail!("{} has no channels", path.display());
    }
    let interleaved: Vec<f32> = match spec.sample_format {
        SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<Result<_, _>>()
            .context("could not read WAV samples")?,
        SampleFormat::Int => {
            let scale = 1.0 / (1_u64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|sample| sample.map(|value| value as f32 * scale))
                .collect::<Result<_, _>>()
                .context("could not read WAV samples")?
        }
    };
    let mono: Vec<f32> = interleaved
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect();
    resample_clip(&mono, spec.sample_rate, PROCESSING_SAMPLE_RATE)
}

/// Resamples a whole mono clip, trimming the resampler's delay so sample `n`
/// of the output lines up with sample `n` of the input in time.
pub fn resample_clip(samples: &[f32], from: u32, to: u32) -> Result<Vec<f32>> {
    if from == to || samples.is_empty() {
        return Ok(samples.to_vec());
    }
    let mut resampler = Fft::<f32>::new(
        from as usize,
        to as usize,
        RESAMPLER_CHUNK,
        1,
        FixedSync::Input,
    )
    .context("could not create clip resampler")?;
    let input = InterleavedSlice::new(samples, 1, samples.len()).context("invalid clip buffer")?;
    let output = resampler
        .process_all(&input, samples.len(), None)
        .context("clip resampling failed")?;
    Ok(output.take_data())
}

/// Encodes a recorded track (s16le mono at the processing rate) as dataset FLAC.
pub fn encode_flac(input: &Path, output: &Path) -> Result<()> {
    let raw = fs::read(input).with_context(|| format!("could not read {}", input.display()))?;
    let samples: Vec<f32> = raw
        .chunks_exact(2)
        .map(|bytes| f32::from(i16::from_le_bytes([bytes[0], bytes[1]])) / 32_768.0)
        .collect();
    let resampled = resample_clip(&samples, PROCESSING_SAMPLE_RATE, DATASET_SAMPLE_RATE)?;
    fs::write(output, flac_bytes(&resampled)?)
        .with_context(|| format!("could not write {}", output.display()))
}

fn flac_bytes(samples: &[f32]) -> Result<Vec<u8>> {
    let pcm: Vec<i32> = samples
        .iter()
        .map(|sample| i32::from(to_i16(*sample)))
        .collect();
    let config = flacenc::config::Encoder::default()
        .into_verified()
        .map_err(|(_, error)| anyhow!("invalid FLAC config: {error:?}"))?;
    let source =
        flacenc::source::MemSource::from_samples(&pcm, 1, 16, DATASET_SAMPLE_RATE as usize);
    let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
        .map_err(|error| anyhow!("FLAC encoding failed: {error:?}"))?;
    let mut sink = flacenc::bitsink::ByteSink::new();
    stream
        .write(&mut sink)
        .map_err(|error| anyhow!("could not serialize FLAC: {error:?}"))?;
    Ok(sink.as_slice().to_vec())
}

pub fn to_i16(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * 32_767.0).round() as i16
}

#[cfg(test)]
mod tests {
    use super::{flac_bytes, resample_clip};

    #[test]
    fn resampling_keeps_duration_and_timing() {
        // A click at 100 ms must still be at 100 ms after conversion.
        let mut clip = vec![0.0_f32; 4_800];
        clip[480] = 1.0;
        let resampled = resample_clip(&clip, 48_000, 16_000).unwrap();
        assert_eq!(resampled.len(), 1_600);
        let peak = resampled
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.abs().total_cmp(&b.1.abs()))
            .unwrap()
            .0;
        assert!((159..=161).contains(&peak), "click moved to {peak}");
    }

    #[test]
    fn encodes_a_flac_stream() {
        let bytes = flac_bytes(&vec![0.25; 16_000]).unwrap();
        assert_eq!(&bytes[..4], b"fLaC");
    }
}
