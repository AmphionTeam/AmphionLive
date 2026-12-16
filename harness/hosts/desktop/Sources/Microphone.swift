import AVFoundation
import Foundation

/// The shared resampler gives us eight times raw RMS. Mirror the web disc's
/// gain and time constants, converted from 60 Hz drawing to 20 ms audio packets.
enum VoiceLevel {
    static func next(_ input: Float, after previous: Float) -> Float {
        let target = min(1, sqrt(max(0, input) / 8) * 3.2)
        let k: Float = target > previous ? 0.35 : 0.06
        let level = previous + (target - previous) * (1 - pow(1 - k, 1.2))
        return level < 0.002 ? 0 : level
    }
}

/// Backstop for older voice servers. Count only recent local input. No
/// recording, transcript or permission state is retained by this check.
struct RecentInput {
    private var last: ContinuousClock.Instant?
    private var activity: UInt8 = 0

    mutating func observe(_ level: Float, now: ContinuousClock.Instant = .now) {
        // Five active 20 ms packets in the last eight. A single transient
        // shouldn't leave desktop control enabled throughout an idle call.
        activity = (activity << 1) | (level >= Float(164 * 8) / 32768 ? 1 : 0)
        if activity.nonzeroBitCount >= 5 { last = now }
    }

    mutating func typed(now: ContinuousClock.Instant = .now) { last = now }

    func containsInput(now: ContinuousClock.Instant = .now) -> Bool {
        guard let last else { return false }
        return last <= now && last.duration(to: now) <= .seconds(4)
    }
}

/// Auto mode can mistake the second half of a paused request for a new
/// command (for example "don't ... close this tab"). Keep only 20 ms
/// energy counters on this Mac. This detects pauses, not words or intent.
struct CloseReview {
    private var voiced = 0
    private var quiet = 0
    private var split = false

    mutating func observe(_ level: Float) {
        // PCMInput reports min(1, RMS * 8). Use the model's -46 dBFS floor.
        guard level >= Float(164 * 8) / 32768 else {
            quiet = min(60, quiet + 1)
            return
        }
        // A new utterance after 1.2 s of quiet. Trailing silence alone never
        // clears a split while waiting for the model to return a tool call.
        if quiet >= 60 { self = CloseReview() }
        if quiet >= 13 && voiced >= 5 {
            split = true
            voiced = 0
        }
        quiet = 0
        voiced = min(5, voiced + 1)
    }

    func needsReview(_ name: String) -> Bool {
        split && voiced >= 4 && (name == "close_tab" || name == "close_window")
    }
}

@MainActor protocol AudioInput: AnyObject {
    func start(packet: @escaping @MainActor (Data, Float) -> Void,
               failure: @escaping @MainActor () -> Void) async throws
    func stop()
}

enum MicrophoneError: Error { case permission }

/// These are offline renders of web/sounds.js, played locally without
/// changing system volume or sending any audio to the speech service.
@MainActor
final class VoiceChime {
    private var active: AVAudioPlayer?

    func play(start: Bool) {
        let name = start ? "voice-start" : "voice-end"
        guard let url = Bundle.main.url(forResource: name, withExtension: "wav"),
              let player = try? AVAudioPlayer(contentsOf: url) else { return }
        active?.stop()
        active = player
        player.play()
    }
}

/// No voice processing or playback graph. Request access only after explicit opt-in.
@MainActor
final class Microphone: AudioInput {
    private var engine: AVAudioEngine?

    func start(packet: @escaping @MainActor (Data, Float) -> Void,
               failure: @escaping @MainActor () -> Void) async throws {
        try Task.checkCancellation()
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
            throw MicrophoneError.permission
        }
        try Task.checkCancellation()
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        let converter = try PCMInput(format: format)
        input.installTap(onBus: 0, bufferSize: PCMInput.tapFrames(at: format.sampleRate), format: nil) { buffer, _ in
            do {
                try converter.consume(buffer) { pcm, level in
                    Task { @MainActor in packet(pcm, level) }
                }
            } catch {
                Task { @MainActor in failure() }
            }
        }
        self.engine = engine
        do { try engine.start() } catch { stop(); throw error }
    }

    func stop() {
        guard let engine else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        self.engine = nil
    }
}
