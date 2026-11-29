# Hosted DeviceHub discovery

This separate macOS XCTest target is **unexecuted discovery tooling**. It uses
public `XCUIApplication(url:)` and `activate()` for the DeviceHub bundle inside
the selected Xcode. It does not rebuild or launch the mobile candidate, fold a
device, change permissions, or dismiss an alert.

Run only on the ephemeral GitHub-hosted Mac after the iOS orchestrator created
and booted its unique disposable Duo. The configurator validates the current
run/source ownership receipt and a fresh `simctl list devices --json` inventory.
It refuses a local or self-hosted environment. The native test records real
`NSRunningApplication` process IDs and executable paths, bounded DeviceHub
accessibility elements, and exact owned-name/UUID matches. Its screenshot is
scoped to DeviceHub. It may select one row only after a unique
`TableRow.Device.<owned UUID>` identifier and its exact owned name both match.
It then records the canvas and actual Closed / Partially Open / Open control
availability without invoking them. A green discovery test is not posture or
fold acceptance.

Copy this directory to `$RUNNER_TEMP/agentsdock-devicehub-ui-runner`, generate
the project with the already-installed CocoaPods Ruby/xcodeproj, and build only
the runner:

```sh
ruby create_project.rb
xcodebuild build-for-testing -project DeviceHubDiscoveryQA.xcodeproj \
  -scheme DeviceHubDiscoveryTests -configuration Debug -sdk macosx \
  -destination 'platform=macOS,arch=arm64' \
  -derivedDataPath "$RUNNER_TEMP/agentsdock-devicehub-ui-runner/DerivedData" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGN_IDENTITY=- \
  CLANG_MODULE_CACHE_PATH="$RUNNER_TEMP/agentsdock-devicehub-ui-runner/ModuleCache.noindex" \
  SWIFT_MODULECACHE_PATH="$RUNNER_TEMP/agentsdock-devicehub-ui-runner/ModuleCache.noindex"
```

Configure the generated xctestrun using `configure_run.py INPUT OUTPUT
--owned-device OWNERSHIP_RECEIPT` with the existing hosted source/run environment.
The explicit manual workflow must set `ARTIFACT_SUITE=devicehub-discovery` and
`ARTIFACT_DEVICE_TARGET` to the receipt's exact Duo target. Other suites and
non-dispatch events are refused before any Simulator inventory probe.
The output remains beside its input. Invoke `xcodebuild test-without-building`
with that xctestrun, `-destination 'platform=macOS,arch=arm64'`, disabled parallel
testing, the exact `DeviceHubDiscoveryTests/DeviceHubDiscoveryTests/testDiscoverOwnedDevice`
selector, and an external result-bundle path. Bound the host command to 180
seconds and retain the xcresult even on failure. Normal macOS automation/TCC
requirements apply; a denied permission is an explicit blocker, never bypassed.

The first evidence must be reviewed before any separate control implementation.
The existing JXA evidence showed PID 0 and no windows, which does not distinguish
an inaccessible process from a launch/component-update failure. DeviceHub's
official bundle starts `DevicesTrampoline`, which may perform component setup
before starting its main executable. This test observes that state without
clicking through setup or permission dialogs.

Native discovery also reproduced the PID 0 state. It now calls the standard
`NSWorkspace.openApplication` API and records its actual completion/error before
XCTest activation. A positive live PID, the selected Xcode's bundle URL, and a
known executable inside that bundle must all match before proceeding. No process
termination, forced new instance, component repair, or permission bypass is used.

Small `devicehub-native-*.json` checkpoints are written directly to the canonical
owned evidence directory and refuse overwriting earlier files. The runner checks
the ownership receipt's run, attempt, source, suite, target and UUID before writing.
These records contain only allowlisted process/launch and control metadata; they
survive an unfinished xcresult. Full UI trees remain XCTest attachments. Process
arguments, environments, and arbitrary error user-info dictionaries are excluded.
