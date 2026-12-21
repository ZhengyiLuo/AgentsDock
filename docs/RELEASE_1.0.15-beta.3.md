# AgentsDock 1.0.15-beta.3

Send a follow-up while your agent is working.

- **Codex:** Press Enter to steer the current turn. To queue a separate turn, use Command+Enter on macOS or Ctrl+Enter on Windows and Linux. You can swap these shortcuts in Settings → General → Codex follow-up behavior.
- **Claude:** Press Enter during a tool call and Claude reads your follow-up when the tool finishes. During a text reply, Claude finishes the reply and answers the follow-up next. Use Send now for immediate delivery, or remove a message while it is still waiting.

This beta pairs the desktop app with AgentsServer. It also includes the shared-chat repair that keeps other viewers connected when someone closes their browser tab and reconnects after a temporary failure.

Windows installers are unsigned.

## Verification

Build 1289 passed native package checks on macOS, Windows x64, Linux x64 and Linux ARM64. The macOS app is signed and notarized.

An isolated desktop session ran the signed app’s code against the matching server. Live Codex and Claude conversations exercised steering, follow-ups during tool calls and text replies, and withdrawal of a waiting message. The same app also passed follow-up checks against the previous beta server.

In a separate Codex session, beta.1 deferred a restart until the active turn and its queued message finished. After restarting the disposable app and server on beta.3, the chat kept its native thread and earlier history, and the queued message appeared once.

macOS upgrade tests covered stable 1.0.14, beta 1.0.15-beta.1 and the legacy updater. Recovery tests passed on macOS, and Linux rollback passed in both installation modes. [macOS upgrade and recovery](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/50916133026) · [Linux rollback](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/50916137009)

The hosted updater tests used empty native conversation histories and idle providers. Fresh installation with interactive pairing, declining optional dependencies, signing out or rebooting, and starting a provider chat remains untested. Native Windows upgrade behavior also remains untested.
