import Foundation

// A quiet, 180 ms bell with a soft attack and a decaying overtone. The
// in-memory mono WAV needs no network, file I/O or system notification sound.
enum VoiceConnectionCue {
  static let wave: Data = {
    let rate = 24_000
    let samples = rate * 180 / 1000
    var data = Data()
    func append<T: FixedWidthInteger>(_ value: T) {
      var bytes = value.littleEndian
      withUnsafeBytes(of: &bytes) { data.append(contentsOf: $0) }
    }

    data.append(contentsOf: "RIFF".utf8)
    append(UInt32(36 + samples * 2))
    data.append(contentsOf: "WAVEfmt ".utf8)
    append(UInt32(16))
    append(UInt16(1))
    append(UInt16(1))
    append(UInt32(rate))
    append(UInt32(rate * 2))
    append(UInt16(2))
    append(UInt16(16))
    data.append(contentsOf: "data".utf8)
    append(UInt32(samples * 2))
    for i in 0..<samples {
      let t = Double(i) / Double(rate)
      let phase = 2 * Double.pi * 880 * t
      let fade = min(1, Double(samples - i - 1) / 240)
      let envelope = min(1, t / 0.008) * exp(-19 * t) * fade
      let bell = sin(phase) + 0.20 * sin(2.02 * phase) * exp(-25 * t)
      append(Int16(5_400 * envelope * bell))
    }
    return data
  }()
}
