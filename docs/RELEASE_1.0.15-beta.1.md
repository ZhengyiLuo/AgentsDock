# AgentsDock 1.0.15-beta.1

This beta pairs the desktop app and AgentsServer. When a Codex chat keeps its active connection, selecting that connection again or changing its model or reasoning effort can use the existing native thread. A genuine connection change can still require a handoff. The desktop shows the reason when a switch is waiting.

Windows installers are unsigned.

## Verification

Build 1288 passed a live Codex chat using the signed application code and matching server. Upgrade rehearsals on macOS covered stable 1.0.14, beta 1.0.12-beta.13 and the legacy update path. Linux rollback completed in both installation modes.

The upgrade fixtures used empty native histories and idle providers. They leave history retention for populated chats and draining queued messages during an active provider turn unverified. Fresh installation tests also leave logout and reboot survival, interactive pairing and declining optional dependencies unverified.
