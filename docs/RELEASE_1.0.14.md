# AgentsDock 1.0.14 — stable release notes

Published on 2026-12-07 UTC. This carries the feature scope in the
[1.0.13 draft notes](RELEASE_1.0.13.md), plus a correction for older named servers
moving between Beta and Stable. Desktop, server and short CLI share version
1.0.14; no additional main features or mobile release are included.

[Download AgentsDock 1.0.14](https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.14).
Desktop build 1287, both matching npm packages and the signed server bridge are
public. Stable update feeds select 1.0.14; npm beta tags remain 1.0.12-beta.13.
macOS is signed and notarized; Windows is unsigned. Linux x64 and ARM64 packages
are available. All release files match the original verified candidate.

The new desktop uses the signed compatibility bridge for affected older servers.
The new server accepts signed npm updates to newer versions across channels and
continues to reject automatic downgrades. Existing history and connection
credentials are retained by the normal managed installer.

For affected older named servers moving from Beta to Stable, install the new
desktop app once from the direct download, keeping the existing server,
connection profiles and chat data. Open the new app and connect to the server;
it will prepare the signed server update and wait for current work to finish.
The old beta.13 app's server-first automatic update cannot perform this
transition, and its settings do not expose a separate server-update action.

The signed and notarized Mac candidate, build 1287, was exercised against an
unchanged named beta.13 server using the retained app profile. Real Codex and
Claude tasks finished, each queued follow-up ran once, and the server updated
through the signed bridge. Both native session identities, prior history and
context remained available after the upgrade and after quitting and reopening
the app. This validates the one-time direct-install route, not automatic
replacement by the old beta app.

All 13 hosted upgrade/recovery jobs and both Linux rollback jobs completed
successfully on these exact candidate bytes. Their scoped reports retain limits
for populated provider history and fresh setup/reboot; the real-provider result
above is a separate named-server test, not a blanket acceptance of those cases.

An additional Linux limitation remains:
the safe-restart check can report an unknown tmux process owner when an isolated
tmux daemon has no sessions. It did not prevent the tested managed upgrade, but
normal safe-restart acceptance is not claimed. See the
[release record](RELEASE_1.0.14_PLAN.md) for publication verification and the
recorded validation boundaries.
