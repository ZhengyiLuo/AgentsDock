# AgentsDock 1.0.12-beta.10

Matched desktop and server beta with update recovery improvements.

- Update progress is a dismissible notice instead of a full-screen overlay.
  Hiding it leaves chats usable and does not cancel server work. Progress stays
  available in Settings → Updates.
- Each server shows why it is waiting: running chats, queued turns, background
  tasks, ongoing server changes, or an unreachable connection.
- Remove an unreachable saved server while a connection switch is pending.
  The original draft save is preserved without retrying a stale workspace save.
  A late response cannot restore the removed connection. Removal failures appear
  beside the server in Settings.
- Removed connections no longer remain in the updater's readiness count.
- Includes beta.9's workspace dragging, file/chat split, Side chat resizing and
  message-delivery fixes.

If an older app's update screen prevents installation, use the desktop download
below to replace that app. Removing a saved connection does not uninstall its
server or stop its agents. Running server work still determines when its pending
update can activate.

Validation: focused coordinator, settings and connection-race tests, TypeScript
checking, compilation, and isolated native Electron UI checks. The UI fixture
used synthetic update status but real local connection removal and persistence.
Exact package and upgrade checks are recorded before publication. Live Claude
latency, populated provider-history migration, actual busy-provider upgrades,
logout/reboot, and Windows native updater acceptance remain unverified.
Windows installers follow the existing unsigned distribution policy.
Workspace-layout sync is planned next and is not included in this beta.
