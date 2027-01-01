import ActivityKit
import AVFoundation
import Foundation
import UIKit

// One controller per socket. ActivityKit is optional and must never interrupt
// the call, even when the user has disabled Live Activities or dismissed one.
@MainActor
final class VoiceActivityController {
  private typealias Indicator = Activity<AgentsDockVoiceAttributes>
  private var indicator: Indicator?
  private var startedAt: Date?
  private var muted = false
  private var ended = false
  private var cue: AVAudioPlayer?

  nonisolated init() {}

  static func endOrphans() {
    // A force quit can leave an indicator belonging to the previous process.
    for prior in Indicator.activities {
      Task { await prior.end(nil, dismissalPolicy: .immediate) }
    }
  }

  func callConnected() {
    guard !ended, startedAt == nil else { return }
    startedAt = Date()
    // WebRTC already owns the audio route. Do not switch to the speaker,
    // request focus, or deactivate the headset session when the cue finishes.
    cue = try? AVAudioPlayer(data: VoiceConnectionCue.wave)
    cue?.play()
    presentIfNeeded()
  }

  func presentIfNeeded() {
    // Audio may connect while the phone is locked. ActivityKit can only
    // start this kind of indicator in the foreground.
    guard !ended, let startedAt, indicator == nil,
          UIApplication.shared.applicationState == .active,
          ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    indicator = try? Indicator.request(
      attributes: AgentsDockVoiceAttributes(startedAt: startedAt),
      content: ActivityContent(state: .init(muted: muted), staleDate: nil),
      pushType: nil
    )
  }

  func setMuted(_ value: Bool) {
    guard !ended, muted != value else { return }
    muted = value
    guard let indicator else { return }
    Task { await indicator.update(ActivityContent(state: .init(muted: value), staleDate: nil)) }
  }

  func end() {
    ended = true
    cue?.stop()
    cue = nil
    guard let indicator else { return }
    self.indicator = nil
    Task { await indicator.end(nil, dismissalPolicy: .immediate) }
  }
}
