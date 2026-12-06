# AgentsDock 1.0.13 stable preparation

Status: preparation, reviewed 2026-12-06. No 1.0.13 candidate is frozen,
signed, accepted or published by this plan. This replaces the stale scope in
PR #182; the historical 1.0.12 artifacts and release record remain unchanged.

## Version and source

- Published desktop, `agentsdock` and `@agentsdock/server` currently select
  stable **1.0.11** and beta **1.0.12-beta.13**. Stable desktop is build 1268;
  beta.13 is build 1285, source
  `da1e6da5c09e524354cf6ab24ee3c934883f9d52`.
- An unpublished **1.0.12** candidate already exists: desktop build 1277,
  source `d2342a5f0e2ae4add9f7a079a5c9b770bed64716`, with desktop, runtime,
  CLI and replay drafts. It predates the later beta fixes. Preserve its bytes,
  source association and evidence; do not overwrite it or publish it as the
  current main. A public release-by-tag 404 does not establish draft absence.
- Use the unoccupied **1.0.13 stable** version for the new matched desktop,
  signed npm runtime, legacy server bridge and short CLI. Neither npm package
  has that version and no matching canonical draft was listed at this review.
  Recheck availability immediately before reservation and staging.
- The product baseline is main
  `64a00387e66c44fac11b1ef768a1fc8a99050b5c`, including beta.13 and #203.
  The preparation branch has merged that main without conflicts. Freeze a new
  complete reviewed source only after the version and acceptance registration
  changes are committed and their checks pass.
- Main's development Electron `0.2.0` / build 86 is not a public reservation.
  The last observed desktop preparation run is 68 (build 1285). Reserve the
  actual next run using the audited ledger, not a guessed reusable build number.

Public baselines: [stable 1.0.11](https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.11)
and [beta.13](https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.12-beta.13).
The unchanged draft [1.0.12 release record](RELEASE_1.0.12.md) describes an
earlier candidate, not this stable preparation.

## Included scope

Carry the reviewed main changes since 1.0.11, summarized in the
[draft release notes](RELEASE_1.0.13.md): workspaces and cross-device layouts;
independent saved side chats; queue and provider-context recovery; terminal,
file and image usability; and recoverable coordinated updates. Do not add
unrelated features or incidental mobile builds during stabilization.

The previously listed product follow-ups are now merged: pending paired-server
updates (#170), external mailbox compatibility (#172), inline image bounds
(#177), and same-machine file reveal (#156). This is source inclusion, not a
claim that the final stable package has passed their native journeys.

#203 closes #166 and #168. Current beta.13 already hid the reported visible
Claude import copies; the new fix removes the remaining erroneous internal
continuation credit and redundant imports. Python and shell lock retirement
now tolerate a proven post-release handoff while retaining ownership and error
guards. Local real-provider/update and installer evidence is recorded in
`DEV_LOG.md`; it does not establish acceptance of a new signed stable package.

## Preparation gates

1. Add an explicit 1.0.13 candidate registration to the input guards, native
   desktop/server harnesses and tests. Register independently verified stable
   1.0.11 and latest beta.13 incumbents; retain existing legacy baseline cases.
   The 1.0.13 mappings and beta.13 incumbent profile are now registered in this
   release branch, including the installer digest. Native results remain pending.
2. Review and pin the new candidate's exact installer bytes for legacy root
   normalization. #203 changed `install.sh`; historical beta/stable digest pins
   must not be changed to make a new candidate pass. Do not reuse the old
   1.0.12 candidate's installer approval or acceptance receipts.
3. Set the matched server/CLI version and desktop preparation inputs, then
   commit. Recheck hosted signing/notarization and publication prerequisites
   with existing protected identities. Do not copy secrets into source/logs.
4. Prepare the immutable runtime/CLI pair, sign its descriptor, and build the
   four desktop targets from the same reviewed source and reserved build.
   macOS remains Developer ID signed and notarized; Windows remains explicitly
   unsigned. Verify exact files, executable permissions and all checksums.

## Accept the exact candidate

Use isolated installations and the signed candidate through the real app's
production transport. Preserve failed observations and identify any simulated
provider boundaries; old beta receipts are not results for new stable bytes.

| Journey | Required observation |
| --- | --- |
| Stable 1.0.11 and beta.13 to candidate | Coordinated app/server replacement; retained connections, history, language and track preference; stable offered to both eligible tracks. |
| Legacy installation and failed update | Exercise 0755/0750 roots, pre-takeover failure with incumbent health retained, exact fence cleanup, missing-stage retry, offline server recovery, and the visible pending/force-update controls. |
| Active work and history | Real Codex and Claude context survives the supported interruption/resume path; queued follow-up arrives once; refresh/reopen does not add imported duplicates and genuine repeated human messages remain. Unsupported background continuation stays explicitly blocked, not silently forced. |
| Fresh npm installation | Actual native install/start/restart, matched runtime and CLI, named instances, authenticated health and independence from original package/cache locations on macOS and Linux. |
| Daily desktop use | Send/retry with retained drafts, independent side chats and provider-delete choices, workspace sync/conflict recovery, pins, file splits, image bounds on Linux, terminal stdout/stderr and input response. |

Carry forward [direct-release](DIRECT_RELEASES.md) and
[npm-release](NPM_CLI_RELEASES.md) checks. Resolve or explicitly assess every
remaining native acceptance gap before stable publication. Prior beta results
do not establish Windows native updating, reboot survival, normal Mac quit,
exactly-once external tool effects, or all populated-history migrations.

## Distribution order

After source, exact packages and selected real-use checks pass, record source,
build, signed descriptor, inventory and original acceptance receipts. Publish
and verify the accepted runtime/CLI and matching legacy bridge before exposing
the paired desktop release, preserving canonical and legacy feeds. Advance
stable npm tags only for this accepted stable version. Verify registry bytes,
public feeds and an installed update journey, then record actual availability
in `DEV_LOG.md`. Do not call a draft or successful download a completed release.
