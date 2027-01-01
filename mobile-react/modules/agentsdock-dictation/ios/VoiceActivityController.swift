import ActivityKit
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

  nonisolated init() {}

  static func endOrphans() {
    // A force quit can leave an indicator belonging to the previous process.
    for prior in Indicator.activities {
      Task { await prior.end(nil, dismissalPolicy: .immediate) }
    }
  }

  func received(_ message: String) {
    guard !ended, startedAt == nil,
          let frame = try? JSONSerialization.jsonObject(with: Data(message.utf8)) as? [String: Any],
          frame["type"] as? String == "answer",
          let sdp = frame["sdp"] as? String, !sdp.isEmpty else { return }
    startedAt = Date()
    presentIfNeeded()
  }

  func presentIfNeeded() {
    // The answer may arrive while the phone is locked. ActivityKit can only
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
    guard let indicator else { return }
    self.indicator = nil
    Task { await indicator.end(nil, dismissalPolicy: .immediate) }
  }
}
