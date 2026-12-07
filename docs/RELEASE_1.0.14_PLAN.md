# AgentsDock 1.0.14 stable preparation

Status: unpublished preparation. Preserve the frozen 1.0.13 candidate and its
failed upgrade evidence. This candidate starts from its exact source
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

Publication remains gated on these results and the direct/npm release checks.
Publish and verify accepted npm packages and the signed legacy bridge before
exposing the desktop feed. No mobile build is included.

## Prepared candidate and observed boundaries

- Frozen product source: `6080d78ebc68f37dbfcf7209dea4d52e26fee324`;
  desktop build 1287. The signed npm runtime, matched short CLI and legacy
  bridge are prepared. Source CI, all server shards and native CLI lifecycle
  checks passed. All four desktop platforms passed preparation, including
  Developer ID signing and notarization on macOS. Windows remains unsigned
  under the existing distribution policy. No public feed or npm tag changed.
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
- Exact-candidate hosted legacy-upgrade, failure-recovery and Linux rollback
  checks are pending. Their receipts must refer to this candidate's bytes;
  previous-version results do not close these gates.
