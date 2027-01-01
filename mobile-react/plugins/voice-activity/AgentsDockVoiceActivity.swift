import ActivityKit
import SwiftUI
import WidgetKit

private struct VoiceStatus {
  let muted: Bool
  let startedAt: Date

  var tint: Color { muted ? .orange : .mint }
  var label: LocalizedStringKey { muted ? "Microphone muted" : "Voice call" }

  var glyph: some View {
    Image(systemName: muted ? "mic.slash.fill" : "waveform")
      .font(.body.weight(.semibold))
      .foregroundStyle(tint)
      .accessibilityLabel(Text(label))
  }

  var title: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: "AgentsDock").font(.headline)
      Text(label).font(.subheadline).foregroundStyle(.secondary)
    }
    .lineLimit(1)
    .minimumScaleFactor(0.75)
    .accessibilityElement(children: .combine)
  }

  var elapsed: some View {
    Text(startedAt, style: .timer)
      .monospacedDigit()
      .lineLimit(1)
      .multilineTextAlignment(.trailing)
      .minimumScaleFactor(0.7)
  }
}

@main
struct AgentsDockVoiceActivity: Widget {
  private var returnURL: URL? {
    (Bundle.main.object(forInfoDictionaryKey: "VoiceReturnURL") as? String).flatMap(URL.init(string:))
  }

  var body: some WidgetConfiguration {
    ActivityConfiguration(for: AgentsDockVoiceAttributes.self) { context in
      let status = VoiceStatus(muted: context.state.muted, startedAt: context.attributes.startedAt)
      HStack(spacing: 12) {
        status.glyph
          .frame(width: 44, height: 44)
          .background(status.tint.opacity(0.16), in: Circle())
          .accessibilityHidden(true)
        status.title.layoutPriority(1)
        Spacer(minLength: 0)
        status.elapsed.font(.headline).frame(maxWidth: 86)
        Image(systemName: "chevron.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 14)
      .foregroundStyle(.white)
      .activityBackgroundTint(Color(white: 0.09))
      .activitySystemActionForegroundColor(.white)
      .accessibilityElement(children: .combine)
      .accessibilityHint("Return to call")
      .widgetURL(returnURL)
    } dynamicIsland: { context in
      let status = VoiceStatus(muted: context.state.muted, startedAt: context.attributes.startedAt)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 10) {
            status.glyph.accessibilityHidden(true)
            status.title
          }
          .padding(.leading, 4)
          .dynamicIsland(verticalPlacement: .belowIfTooWide)
        }
        DynamicIslandExpandedRegion(.trailing) {
          status.elapsed.font(.headline).foregroundStyle(status.tint).frame(width: 82, height: 40)
        }
        DynamicIslandExpandedRegion(.bottom) {
          Label("Return to call", systemImage: "phone.fill")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(status.tint)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity)
            .background(status.tint.opacity(0.16), in: Capsule())
        }
      } compactLeading: {
        status.glyph
      } compactTrailing: {
        status.elapsed.font(.caption2.weight(.semibold)).foregroundStyle(status.tint).frame(width: 48)
      } minimal: {
        status.glyph
      }
      .widgetURL(returnURL)
      .keylineTint(status.tint)
    }
  }
}
