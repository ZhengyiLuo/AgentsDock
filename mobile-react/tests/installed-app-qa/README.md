# Installed-app native QA

This standalone XCUITest bundle launches an already-installed
`com.zhengyiluo.ZenithDock`. It has no application build target or dependency,
does not rebuild the candidate, and uses only public XCTest APIs.

Use only a fresh disposable simulator with the reviewed artifact installed and
independently verified. The runner types dummy unsaved server fields, exercises
native Next focus transitions, captures control/keyboard geometry and screenshots,
requests the four orientations, and checks Back/Close discard behavior. It never
tests a server connection, saves credentials, or sends a message. A hittable letter
key inside the keyboard must exist before keyboard clearance can pass.

After that fresh-form test passes, the host stops the exact owned app and seeds
two small, authored **OFFLINE QA** chat snapshots into its cache. The seed checks
the artifact source's cache code, schema versions and AsyncStorage version, the
current run/device identity, installed app hashes and stopped process. It refuses
existing chats, credentials, populated profiles or drafts. No production container
is copied, and the product binary and JavaScript remain unchanged.

The separate offline-chat test selects Codex and Claude rows, types unsent drafts,
and checks draft isolation, sidebar hide/show, rotation and full software-keyboard
clearance. The configured endpoint is an owned loopback-only HTTP503 responder;
it never authenticates, serves provider data or accepts a message. Its process has
a bounded lifetime and exact-identity cleanup, including the workflow's final
cleanup step. The fixture receipt and method/path/status-only HTTP audit identify
this as offline layout coverage. Real server authentication, network sync and
provider behavior require separate acceptance.

The device orientation getter and viewport aspect do not prove the app accepted a
180-degree rotation. Direction remains unverified until separate screenshots or
system evidence confirm it. The harness does not move the hinge; the first hosted
run uses `default-unverified`. Closed, book, tabletop and open pose acceptance stays
pending until the actual Device Hub controls and resulting app have been inspected.

For a host-driven Duo test, `pose-prepare` opens the seeded Codex chat in the
already running app and types a three-line draft. After the host changes the
posture, `pose-verify` reads the exact draft before touching the composer and
records whether its keyboard stayed visible. It checks the full input, toolbar
and Send frames against their chat pane, owning window and actual keyboard
rectangles, including a side-by-side keyboard. A measured body under 124 points
can scroll its controls individually. The host must verify the same app process
and the actual device posture for every check.

## Reuse a verified app in hosted QA

The registered `ios-mobile-qa.yml` workflow has an optional artifact mode. Supply
`source_sha` as the exact reviewed infrastructure commit selected for the workflow,
plus both `artifact_run_id` and `artifact_source_sha` for the existing unsigned
app. Leaving both artifact inputs empty keeps the original product packaging job.
Providing only one fails closed. Artifact mode requires a GitHub-hosted ARM64 Mac
with Xcode 27.2. The unchanged artifact is built with SDK 27.2; the simulator OS is
selected explicitly and recorded independently:

| `artifact_device_target` | Exact device | Runtime / build |
| --- | --- | --- |
| `duo` (default) | iPhone Duo | iOS 27.2 / 24B91016s |
| `duo-27-1` | iPhone Duo | iOS 27.1 / 24A94425 |
| `phone` | iPhone 18 Pro | iOS 27.2 / 24B8117 |
| `ipad` | iPad Pro 11-inch (M5), 12GB | iOS 27.2 / 24B8117 |

`phone-and-ipad` runs two independent jobs. `all-supported` runs phone, iPad and
Duo 27.1 independently, so a Duo environment failure cannot cancel the ordinary
device checks. Each job creates one uniquely named owned device and uploads a
target-specific evidence artifact. Runtime ID, version, build and explicit model
support must match the selected target; there is no fallback or runtime download.
Phone/iPad results never establish Duo or fold acceptance. They skip DeviceHub
posture discovery; both Duo targets retain it. The four runtime/model pairs above
were observed in hosted inventory, which alone does not prove successful boot.

`artifact_suite=layout` is the default and runs the unsaved form followed by the
synthetic offline chat. `server-setup` is a separate explicit suite, restricted
to phone/iPad targets, using a fresh app and an isolated real AgentsServer on
loopback. The compatibility test uses AgentsServer 1.0.12-beta.3 in a separate
checkout pinned to its commit and server tree. The QA helper verifies the
infrastructure checkout and the compatibility checkout independently. The
receipt identifies the tested server version. Coverage of the current
maintained server requires a run against that version.

The generated credential, test configuration, native results and
process logs stay in a private directory outside the upload paths. Only
allowlisted observations, server audit facts and explicitly captured screenshots
after the token field is blank can be exported. It never starts a provider turn.

`devicehub-discovery` is restricted to one explicit Duo target and uses a
separate macOS XCTest runner. It may select a row only when its exact owned UUID
and name match uniquely, then records available controls. It performs no fold
action. This diagnostic has its own workflow concurrency group so it cannot
replace a pending layout run. A passing discovery test does not establish
posture acceptance. Both additional suites require review of actual native
evidence before release claims.

Before any simulator boot, the job verifies Xcode first-launch readiness and, if
needed, runs the standard component setup on that disposable hosted Mac. It then
checks readiness again and retains the setup logs. No local setup is performed.

The verifier checks canonical repository/workflow/run provenance, successful
packaging steps, artifact name/digest/size, safe archive paths, the source-pinned
app configuration, native platform/SDK and executable/JavaScript hashes, followed
by the framework ABI check. It does not require a later smoke test to have passed.
The UI runner rechecks the verified app immediately before installation. GitHub
authentication is confined to the download step with read-only Actions access.

Each job builds only this test runner and creates one new disposable simulator.
Its result bundle, screenshots, bounded Device Hub observations and verification
receipt are retained even when UI tests fail. A separate always-cleanup step
validates the ownership receipt before deleting that exact simulator. The test
requires actual software letter keys; a missing keyboard or accessibility access
is a recorded test limitation rather than evidence of fold support.

Full-display captures enumerate the owned simulator's actual integrated screen
IDs and pass each ID explicitly to `simctl screenshot`. Both displays are
attempted, including when one is powered off; failures are recorded per display.
Screen dimensions never establish a fold posture. Command-start receipts and
bounded hard timeouts retain the failing operation before cleanup begins.

## Build only the runner

Use the runner's existing CocoaPods Ruby/xcodeproj installation; do not install
dependencies. Copy these source files to an isolated runner-temp directory, then
run `ruby create_project.rb` there. Build with:

```sh
xcodebuild build-for-testing \
  -project DuoInstalledAppQA.xcodeproj -scheme DuoInstalledAppTests \
  -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$RUNNER_TEMP/agentsdock-ios-ui-runner/DerivedData" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES IPHONEOS_DEPLOYMENT_TARGET=16.4 \
  CLANG_MODULE_CACHE_PATH="$RUNNER_TEMP/agentsdock-ios-ui-runner/ModuleCache.noindex" \
  SWIFT_MODULECACHE_PATH="$RUNNER_TEMP/agentsdock-ios-ui-runner/ModuleCache.noindex" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO
```

`configure_run.py` writes a pose-labeled copy of the generated `.xctestrun` beside
the original so `__TESTROOT__` continues to resolve. Its `--phase form|offline-chat`
selects exactly one native method per run, with separate result bundles and a
required executed-test count of one in each phase. The hosted orchestrator invokes
`test-without-building` with one exact newly owned UUID and disabled parallelism,
retains evidence, and removes only its recorded simulator. The separate
`--cleanup` entry point checks the current run/attempt and actual device identity
before acting. It never uses a generic `booted` selector or deletes other devices.

The input artifact verification, standalone runner build, native test outcome and
remaining fold/visual acceptance are distinct evidence. A green workflow does not
establish fold posture acceptance or authorize a release.
