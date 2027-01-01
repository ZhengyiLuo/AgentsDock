import ActivityKit
import Foundation

// Public surfaces (including a paired watch) only see these two fields.
struct AgentsDockVoiceAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    let muted: Bool
  }

  let startedAt: Date
}
