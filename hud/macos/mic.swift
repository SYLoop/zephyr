// The owner's microphone (docs/hud.md, "How long you have talked" and "The coach"), for src/voice.rs.
// Each buffer becomes one number, its level; only while the coach counts words does the sound itself
// go on, to src/speech.rs in this same program. Nothing is recorded, written to a file or sent.
import AVFoundation
import CoreAudio

private var engine: AVAudioEngine?

/// The level of `count` samples in dB below full scale: 0 is the loudest, silence about -100.
@_cdecl("zephyr_mic_level")
public func level(_ samples: UnsafePointer<Float>, _ count: Int) -> Float {
    guard count > 0 else { return -100 }
    var sum: Float = 0
    for i in 0..<count { sum += samples[i] * samples[i] }
    return max(-100, 10 * log10(sum / Float(count) + 1e-10))
}

/// 0: allowed, 1: not, 2: macOS has not asked yet.
@_cdecl("zephyr_mic_allowed")
public func allowed() -> Int32 {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return 0
    case .notDetermined: return 2
    default: return 1
    }
}

/// Has macOS ask the owner, once in the app's life; the answer is `zephyr_mic_allowed`'s.
@_cdecl("zephyr_mic_ask")
public func ask() {
    AVCaptureDevice.requestAccess(for: .audio) { _ in }
}

private func read<T>(_ device: AudioObjectID, _ what: AudioObjectPropertySelector, _ value: inout T,
                     scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> Bool {
    var at = AudioObjectPropertyAddress(mSelector: what, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    var size = UInt32(MemoryLayout<T>.size)
    return withUnsafeMutablePointer(to: &value) { AudioObjectGetPropertyData(device, &at, 0, nil, &size, $0) == noErr }
}

/// 1 when the sound of the call goes to something worn: Bluetooth, USB, or the headphone jack. Over
/// speakers the microphone would hear the other side as the owner.
@_cdecl("zephyr_mic_earphones")
public func earphones() -> Int32 {
    var out = AudioObjectID(kAudioObjectUnknown)
    guard read(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, &out),
          out != kAudioObjectUnknown else { return 0 }
    var transport: UInt32 = 0
    guard read(out, kAudioDevicePropertyTransportType, &transport) else { return 0 }
    switch transport {
    case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE, kAudioDeviceTransportTypeUSB:
        return 1
    case kAudioDeviceTransportTypeBuiltIn:
        // Intel Macs have one device with a source, Apple silicon one device for each.
        var source: UInt32 = 0
        if read(out, kAudioDevicePropertyDataSource, &source, scope: kAudioObjectPropertyScopeOutput),
           source == 0x6864_706E { return 1 } // 'hdpn'
        var name: Unmanaged<CFString>?
        guard read(out, kAudioDevicePropertyDeviceUID, &name), let uid = name?.takeRetainedValue() else { return 0 }
        return (uid as String).contains("Headphone") ? 1 : 0
    default:
        return 0
    }
}

/// Listens until `zephyr_mic_stop`: `heard` gets the level and length in seconds of each buffer, and
/// with `words` its sound at 16 kHz (else none, and a count of 0), on a thread of the system's. No voice processing is turned on, which would change the call's own sound.
@_cdecl("zephyr_mic_start")
public func start(_ words: Int32, _ heard: @escaping @convention(c) (Float, Float, UnsafePointer<Float>?, Int) -> Void) -> Int32 {
    stop()
    let new = AVAudioEngine()
    let format = new.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { return 1 }
    let plain = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)
    let to16 = words != 0 ? plain.flatMap { AVAudioConverter(from: format, to: $0) } : nil
    to16?.channelMap = [0]
    new.inputNode.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: format) { buffer, _ in
        guard let samples = buffer.floatChannelData?[0] else { return }
        let (loud, secs) = (level(samples, Int(buffer.frameLength)), Float(Double(buffer.frameLength) / format.sampleRate))
        guard let to16, let plain,
              let out = AVAudioPCMBuffer(pcmFormat: plain, frameCapacity: AVAudioFrameCount(Double(secs) * 16_000) + 64) else {
            return heard(loud, secs, nil, 0)
        }
        var given = false
        to16.convert(to: out, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        heard(loud, secs, out.floatChannelData?[0], Int(out.frameLength))
    }
    do { try new.start() } catch {
        new.inputNode.removeTap(onBus: 0)
        return 1
    }
    engine = new
    return 0
}

@_cdecl("zephyr_mic_stop")
public func stop() {
    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    engine = nil
}
