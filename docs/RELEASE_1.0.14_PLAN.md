# AgentsDock 1.0.14 stable release

Status: published on 2026-12-07 UTC. The frozen 1.0.13 candidate and its
failed upgrade evidence remain preserved. This release starts from its exact source
`22a8e03fcbd10ce75358c64a771e2b25316bb3c1`, with only the channel-transition fix
and new-version preparation. It does not import subsequent main features.

## Correction

The named/legacy-layout npm runner through 1.0.13 accepts a signed forward
cross-channel reservation but rejects activation. The desktop now selects the
existing signed legacy bridge before admission for those affected installations.
Split installations and same-channel updates retain their npm path. Corrected
server runners permit forward signed npm channel transitions while rejecting
downgrades, equal versions, missing current versions and mismatched tracks.

## Immutable preparation

Use the new 1.0.14 version for desktop, npm runtime, short CLI and signed legacy
bridge. Recheck public and draft identities before staging. Reserve the next
desktop build from the actual preparation workflow counter. Do not overwrite
1.0.13 artifacts, tags, build reservations or original acceptance records.

The installer is unchanged from the reviewed 1.0.13 bytes, SHA-256
`1bdb273aebcaf84316386f99e618f4c4bb0a79ec083b9a7d52295a5fbd185abd`.
Register 1.0.14 separately against the existing independently pinned stable
1.0.11, beta.6 and beta.13 baselines. Previous acceptance results are not receipts
for new artifacts.

## Required acceptance

- Reproduce the old named beta.13 channel failure, then exercise the corrected
  app against that unchanged old server through the real production transport.
  Verify exact signed bridge bytes, identity, history and queued work.
- Separately test the installed beta.13 app's update entry point. The new app's
  correction cannot change code in an app that has not installed it yet. Verify
  whether its server-first update requires the existing manual signed-server
  bridge action; do not claim an automatic upgrade based only on launching the
  new app. Document and validate any required migration step before publication.
- Verify corrected npm forward channel changes, no downgrade, signature/track
  rejection, native idle and active-work behavior, failed/offline retry and
  retained context after reopening. Keep real providers separate from fixtures.
- Prepare and verify the matched CLI/runtime, signed/notarized Mac package,
  unsigned Windows package, both Linux targets and all exact inventories. Run
  the relevant native CLI and isolated upgrade/rollback gates for these bytes.

Publication was gated on these results and the direct/npm release checks.
The accepted npm packages and signed legacy bridge were published and verified
before exposing the desktop feed. No mobile build is included.

## Prepared candidate and observed boundaries

- Frozen product source: `6080d78ebc68f37dbfcf7209dea4d52e26fee324`;
  desktop build 1287. The signed npm runtime, matched short CLI and legacy
  bridge are prepared. Source CI, all server shards and native CLI lifecycle
  checks passed. All four desktop platforms passed preparation, including
  Developer ID signing and notarization on macOS. Windows remains unsigned
  under the existing distribution policy. Preparation did not change public
  feeds or npm tags; publication is recorded separately below.
- The actual signed Mac app upgraded an unchanged named beta.13 server through
  the production client/server boundary. The old failed cross-channel update
  record was retained. Two real provider tasks and two queued messages completed
  before activation; both native session identities and the complete observed
  history prefixes were preserved. Both providers recalled their earlier
  context after upgrade and after native quit/reopen. The installed runtime's
  139 files matched the signed legacy archive; the installer's documented
  executable-mode adjustment was checked separately.
- The isolated distribution fixture served only the exact signed archive,
  descriptor and signature. It did not substitute a signature, relax the
  production verifier or establish that these files are publicly available.
- The old beta.13 app cannot use its automatic server-first transition for an
  affected named server. Its separate server controls are hidden. The verified
  migration is a one-time direct installation of the new desktop app with the
  retained profile, followed by its automatic signed server bridge.
- A separate Linux safe-restart diagnostic reports an unknown tmux cgroup for
  a live isolated daemon with no sessions. The managed update completed, but
  the strict general restart-idle check did not pass. Preserve that result;
  do not describe this candidate as having passed normal safe-restart acceptance.
- The exact-candidate [native replay](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/47757806444)
  completed all 13 jobs, and the separate
  [Linux rollback rehearsal](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/47757809357)
  completed both installation-root modes. Fifteen original artifact archives
  and 37 scoped reports were verified against the candidate pins: 60 checks
  passed and 10 remain explicitly blocked by the fixtures' limited coverage.
  Those blocked observations concern populated native history, real busy work
  and parts of fresh setup/reboot acceptance. The separate real-provider result
  above covers its named beta.13 case; it does not rewrite these CI reports.
- The candidate receipt SHA-256 is
  `a6ac5ef224366c4fe3577fb3eb6dbf6231623302413106eb20efec4aa9e0c805`.
  The complete desktop checksum manifest SHA-256 is
  `125d4ea0339542e8f26429970b17c12d6254f6d52dc6802f18eb0797c6ebd727`.
  Original preparation and acceptance artifacts remain unchanged. Full
  production acceptance is not claimed.

## Public release verification

- [Paired npm publication](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/47766016933)
  succeeded using the reviewed workflow commit
  `f78eb7f6783e2ca670c9b3326786c050d1fd03fb` and the unchanged product source
  above. Both public archives match the accepted signed candidate. Both
  `latest` tags select `1.0.14`; both `beta` tags remain `1.0.12-beta.13`.
  A fresh scripts-disabled registry installation confirmed the exact dependency,
  versions and CLI help without operating any service.
- The [signed compatibility bridge](https://github.com/ZhengyiLuo/AgentsServer/releases/tag/v1.0.14)
  contains exactly the accepted three files. Its tag pins the canonical server
  export `4acd42e628f22e6490d1f78fb891575cc55996c8`; the signed descriptor pins
  the original product source. Runtime parity and public download verification
  passed before desktop publication.
- [Desktop publication](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/47767194230)
  passed inspection and all four native platform verifiers, then published
  [the canonical release](https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.14)
  and [the compatibility mirror](https://github.com/ZhengyiLuo/AgentsDock-Releases/releases/tag/v1.0.14).
  Both repositories expose the same 16 accepted asset hashes and reviewed notes.
  Anonymous downloads of the checksum manifest, signed npm descriptor/signature
  and all four stable update feeds matched the original candidate in both
  repositories. Stable update discovery resolves to `1.0.14`.
- Publication did not rebuild, repackage or re-sign any artifact, alter the
  original candidate receipts, or change the acceptance limits above.
