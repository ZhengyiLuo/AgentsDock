#!/bin/bash
set -euo pipefail
ROOT="$PWD/mobile-react/tests/keyboard-control"
STAGE="$RUNNER_TEMP/agentsdock-stock-keyboard"
mkdir -p "$STAGE/Stock.app"
cd "$STAGE"
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
xcrun --sdk iphonesimulator swiftc -parse-as-library -target arm64-apple-ios18.0-simulator -sdk "$sdk" "$ROOT/Stock.swift" -o Stock.app/Stock
python3 - <<'PY'
import pathlib,plistlib
pathlib.Path("Stock.app/Info.plist").write_bytes(plistlib.dumps(dict(CFBundleIdentifier="local.agentsdock.stockkeyboard", CFBundleName="Stock",CFBundleDisplayName="Stock keyboard",CFBundleExecutable="Stock",CFBundlePackageType="APPL",CFBundleVersion="1",CFBundleShortVersionString="1.0",MinimumOSVersion="18.0",UIDeviceFamily=[1,2],LSRequiresIPhoneOS=True, UILaunchScreen={},UISupportedInterfaceOrientations=["UIInterfaceOrientationPortrait","UIInterfaceOrientationLandscapeLeft","UIInterfaceOrientationLandscapeRight"],UIApplicationSceneManifest=dict(UIApplicationSupportsMultipleScenes=False,UISceneConfigurations={}))))
PY
codesign -s - Stock.app
cp "$ROOT/DuoInstalledAppTests.swift" .
cp "$GITHUB_WORKSPACE/mobile-react/tests/installed-app-qa/create_project.rb" .
RUBY_BIN="$(command -v ruby)"
if ! "$RUBY_BIN" -rxcodeproj -e 'puts Xcodeproj::VERSION'; then
  POD_PREFIX="$(brew --prefix cocoapods)"
  RUBY_BIN="$(brew --prefix ruby)/bin/ruby"
  export GEM_HOME="$POD_PREFIX/libexec"
  export GEM_PATH="$GEM_HOME"
fi
"$RUBY_BIN" create_project.rb
xcodebuild -quiet build-for-testing -project DuoInstalledAppQA.xcodeproj -scheme DuoInstalledAppTests -destination 'generic/platform=iOS Simulator' -derivedDataPath "$STAGE/DerivedData" CODE_SIGNING_ALLOWED=NO
udid="$(xcrun simctl create "AgentsDock-Stock-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro com.apple.CoreSimulator.SimRuntime.iOS-27-2)"
[[ "$udid" =~ ^[0-9A-Fa-f-]{36}$ ]]
cleanup() { xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid"; }
trap cleanup EXIT
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" Stock.app
xcodebuild test-without-building -xctestrun "$STAGE"/DerivedData/Build/Products/*.xctestrun -destination "platform=iOS Simulator,id=$udid" -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 -resultBundlePath "$STAGE/Control.xcresult" >"$STAGE/test.log" 2>&1 || status=$?
grep -E 'AGENTSDOCK_STOCK_KEYBOARD|error:|executed|Executed' "$STAGE/test.log" | tail -10 || true
exit "${status:-0}"
