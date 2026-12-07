# AgentsDock 1.0.14 — draft stable release notes

Unpublished candidate. This carries the feature scope in the
[1.0.13 draft notes](RELEASE_1.0.13.md), plus a correction for older named servers
moving between Beta and Stable. Desktop, server and short CLI share version
1.0.14; no additional main features or mobile release are included.

The new desktop uses the signed compatibility bridge for affected older servers.
The new server accepts signed npm updates to newer versions across channels and
continues to reject automatic downgrades. Existing history and connection
credentials are retained by the normal managed installer.

Signed-package preparation and real upgrade acceptance are pending. In
particular, the update entry point in an already-installed beta app must be
verified separately from the corrected app's behavior. Final release notes must
state any required migration action and the actual validation limits before
publication. See the [preparation plan](RELEASE_1.0.14_PLAN.md).
