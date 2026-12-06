# AgentsDock 1.0.12-beta.12

This beta brings the recent desktop and server fixes together.

- Workspace tabs, names, chat assignments and layouts sync across connected devices. Conflicting edits can keep this device, use the synced layout, or keep both. Focus, pane sizes, drafts and open file tabs remain local.
- Side chats identify themselves as separate conversations while preserving their provider tools and context.
- Send now keeps a message queued during provider startup and automatically sends it when the provider is ready. Progress stays compact.
- Internal goal-continuation instructions stay out of the visible transcript, and Codex history imports avoid duplicate user messages caused by whitespace differences.
- Local files reveal directly on the server computer, inline images fit the chat width, and Settings can finish a pending paired server update.
- Includes independent saved side chats and the existing external mailbox support.

The desktop and server share this beta version. Stable releases remain unchanged. Windows installers are unsigned.

Validated signed-package UI journeys cover hidden internal goal messages, two-device workspace sync with all three conflict choices, and automatic Send now after provider startup. The full source suites and four platform builds passed. Eleven scoped Mac installation/upgrade/recovery cases and two Linux rollback/retry cases passed on the exact signed packages. A live Codex child retained its side-chat identity after resuming.

Testing limits: the UI goal/provider events used controlled fixtures; live-provider latency, populated provider-history migration, actual busy/queued-work upgrades, pairing and logout/reboot, Mac post-takeover rollback, and Windows native updater behavior are not fully validated. This is a beta release.
