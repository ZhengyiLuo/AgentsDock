# AgentsDock 1.0.13 — draft stable release notes

Not yet released. This planned stable release combines the reviewed 1.0.12
beta line with the subsequent update-history and installer-lock fixes on main.
The desktop app, signed server runtime and short CLI will share version 1.0.13.

## Planned improvements since stable 1.0.11

- **Workspaces:** optional multi-chat layouts, adjustable panes, saved layouts
  synchronized across devices, and clearer handling of layout conflicts.
  Empty panes can move an already open chat without losing its history or draft.
- **Side chats:** multiple saved Codex and Claude conversations with separate
  drafts, activity and cancellation. Clear keeps a tab; Delete removes it.
  Supported chat deletion can also remove recorded native provider history;
  Claude side chats preserve their shared parent provider session.
- **Conversation reliability:** queued Send now completes after stop/startup
  settles, interrupted compaction is distinguished from failure, and temporary
  send failures preserve drafts and request identity for manual retry. Improved
  provider recovery and history reconciliation retain genuine repeated messages.
- **Desktop usability:** more responsive terminal input/output and recovery
  after a working directory disappears; improved file splits, local file reveal,
  inline image bounds and pinned-message navigation.
- **Agent workflows:** refreshed account-specific model inventories, native
  context preparation for supported Codex endpoint changes, and retained scoped
  external mailbox compatibility.
- **App/server updates:** clearer per-server progress and wait reasons, pending
  update recovery, and an explicit Force update action. The newest fixes prevent
  redundant Claude history imports after update continuation and avoid a false
  installation-lock failure during legitimate handoff.

## Distribution and validation

Planned targets: macOS universal, Linux x64 and ARM64, and unsigned Windows x64.
Mobile releases remain separate. Some features require the matching server.

The new stable artifacts and upgrade paths have not yet been accepted. Final
notes must include the actual source/build, signing and acceptance results,
with any remaining limitations. See the [preparation plan](RELEASE_1.0.13_PLAN.md).
