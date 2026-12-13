import Foundation
import UIKit
import Vision
import XCTest

/// Separate UI-test runner. Exercises only an already-installed disposable app.
/// Pose is controlled outside this bundle; no private APIs or hinge simulation.
final class DuoInstalledAppTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.zhengyiluo.ZenithDock")
    private let dummyName = "Duo QA UNSAVED"
    private let dummyURL = "http://127.0.0.1:9"
    private let dummyToken = "DUO-QA-DUMMY-NOT-A-CREDENTIAL"
    private var unexpectedKeyboardDismissals: [String] = []
    private let offlineCodexID = "duo-offline-codex"
    private let offlineClaudeID = "duo-offline-claude"
    private let offlineCanary = "Synthetic offline layout fixture. Keep the complete final word visible after rotation."
    private let offlineReply = "This cached reply contains no provider output."
    private var phase: String { ProcessInfo.processInfo.environment["DUO_QA_PHASE"] ?? "form" }
    private var deviceTarget: String { ProcessInfo.processInfo.environment["DUO_QA_DEVICE_TARGET"] ?? "duo" }
    private var isDuoTarget: Bool { ["duo", "duo-27-1"].contains(deviceTarget) }
    private var stage = "starting"
    private var observations: [[String: Any]] = []
    private var serverTestsInvoked = 0
    private var profileSavesInvoked = 0
    private var realServerUICompleted = false
    private var notificationPermissionDenied = false

    override func setUpWithError() throws {
        continueAfterFailure = false
        // The operator must attest this is a fresh, disposable installation.
        guard ProcessInfo.processInfo.environment["DUO_QA_DISPOSABLE"] == "1" else {
            throw XCTSkip("UNEXECUTED: set DUO_QA_DISPOSABLE=1 only for the owned fresh simulator")
        }
    }

    override func tearDownWithError() throws {
        if app.state == .runningForeground { capture("final-" + stage) }
        let facts: [String: Any] = [
            "appBundleID": "com.zhengyiluo.ZenithDock",
            "sourceCommitExpected": ProcessInfo.processInfo.environment["DUO_QA_SOURCE"] ?? "unspecified",
            "poseLabelFromOperator": ProcessInfo.processInfo.environment["DUO_QA_POSE"] ?? "unverified",
            "poseVerifiedByThisTest": false,
            "appBinaryVerifiedByThisTest": false,
            "phase": phase,
            "deviceTargetFromOperator": deviceTarget,
            "deviceTargetVerifiedByThisTest": false,
            "duoNativeAcceptance": isDuoTarget ? "pending" : "not-tested",
            "foldAcceptance": isDuoTarget ? "pending-external-posture-review" : "not-tested",
            "liveServerOrProviderAcceptance": false,
            "textClippingVisualAcceptance": "pending-external-screenshot-review",
            "providerTurns": 0, "serverConnectionActionsInvokedByTest": serverTestsInvoked,
            "automaticConnectionAttemptsMeasured": false,
            "saveOrAddInvoked": profileSavesInvoked > 0,
            "profileSavesInvoked": profileSavesInvoked,
            "realServerSetupUICompleted": realServerUICompleted,
            "serverHTTPAcceptance": "requires-owned-server-audit",
            "rawNativeResultContainsEphemeralAuth": phase == "real-server",
            "ownedNotificationPermissionChoice": notificationPermissionDenied ? "dont-allow" : "not-presented-or-not-handled",
            "observations": observations,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: facts, options: [.prettyPrinted, .sortedKeys]) {
            let attachment = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
            attachment.name = "duo-ui-observations"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        // No termination or orientation reset: retain the last native state for
        // the operator's full display screenshot / Device Hub pose inspection.
    }

    /// Uses an open Duo showing the sidebar and two idle chats in one workspace.
    func testWorkspaceChatReturnsToTheBottomWithoutAKeyboard() throws {
        guard phase == "workspace-keyboard" else { throw XCTSkip("Requires a two-chat workspace on an unfolded Duo") }
        app.activate()
        let field = item("chat-composer-input")
        let attachmentButton = item("chat-attach")
        let sideButton = item("workspace-side-chat-rail-button")
        let tabs = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "workspace-tab-"))
        guard let originalID = tabs.allElementsBoundByIndex.first(where: { $0.isSelected })?.identifier,
              let adjacentID = tabs.allElementsBoundByIndex.first(where: { !$0.isSelected && $0.isHittable })?.identifier else {
            XCTFail("Open a workspace with two visible chat tabs on the disposable fixture")
            return
        }

        func expectRestingToolbar(_ label: String) throws {
            stage = label
            try wait("Keyboard stayed visible or the composer stayed raised after " + label) {
                guard self.visibleKeyboardFrames().isEmpty, attachmentButton.isHittable, sideButton.isHittable else { return false }
                let bottom = self.mainWindowFrame().maxY
                // The right rail and chat each have a bottom control. Both must
                // remain near the window edge even on the very first check.
                return bottom - sideButton.frame.maxY < 100
                    && abs(sideButton.frame.maxY - attachmentButton.frame.maxY) < 65
            }
            capture(label)
        }

        func focusComposer() throws {
            try tap(field)
            try waitForTypingReadiness(field)
            try wait("The software keyboard covers the attachment button") {
                guard let top = self.visibleKeyboardFrames().map(\.minY).min() else { return false }
                return attachmentButton.frame.maxY <= top && attachmentButton.isHittable
            }
        }

        try expectRestingToolbar("initial-chat")
        try focusComposer()
        try tap(item(adjacentID))
        try wait("The adjacent chat never became active") { self.item(adjacentID).isSelected }
        try expectRestingToolbar("focused-tab-switch")
        try tap(item(originalID))
        try wait("The original chat never became active") { self.item(originalID).isSelected }
        try focusComposer()
        XCUIDevice.shared.press(.home)
        app.activate()
        try expectRestingToolbar("foreground-without-keyboard")
    }

    /// Run on the disposable fixture with a chat open and a cross-app image on
    /// the clipboard. The app must require user intent for cross-app paste.
    func testFocusedAddMenuPresentsSystemPasteControl() throws {
        guard phase == "paste-chooser" else { throw XCTSkip("Requires the cross-app clipboard fixture") }
        app.activate()
        let field = item("chat-composer-input")
        try tap(field)
        try waitForTypingReadiness(field)
        let draft = field.value as? String
        try tap(item("chat-attach"))
        try tap(app.buttons["Paste image"].firstMatch)

        let control = item("composer-system-paste")
        let failure = app.alerts["Could not paste image"]
        let deny = NSPredicate(format: "label IN %@", ["Don’t Allow Paste", "Don't Allow Paste"])
        let systemDeny = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons.matching(deny).firstMatch
        let appDeny = app.buttons.matching(deny).firstMatch
        try wait("Paste permission, the system Paste control, or a failure must appear") {
            control.isHittable || failure.exists || systemDeny.isHittable || appDeny.isHittable
        }
        if systemDeny.isHittable { systemDeny.tap() }
        else if appDeny.isHittable { appDeny.tap() }
        try wait("The system Paste control must follow the Add menu dismissal") { control.isHittable || failure.exists }
        try require(!failure.exists && control.isHittable, "Add produced an error before showing the system Paste control")
        try tap(app.buttons["Cancel"].firstMatch)
        try wait("Cancelling the paste chooser must return to the original composer") { !control.exists && field.isHittable }
        try require(field.value as? String == draft, "Cancelling Add > Paste changed the draft")
    }

    func testUnsavedServerFormKeyboardRotationsAndDismissal() throws {
        try require(phase == "form", "Server form requires the isolated form phase")
        stage = "launch"
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        try wait("Installed app did not become foreground", timeout: 30) { self.app.state == .runningForeground }
        try openFreshForm()
        let name = item("server-profile-name")
        let url = item("server-profile-url")
        let token = item("server-profile-token")

        stage = "native-next-chain"
        try tap(name)
        try waitForTypingReadiness(name)
        name.typeText(dummyName)
        try expectPlainField(name, equals: dummyName)
        try tapKeyboardAction("Next")
        try expectPlainField(name, equals: dummyName)
        // typeText requires native focus; it does not call the React handler.
        try waitForTypingReadiness(url)
        url.typeText(dummyURL)
        try expectPlainField(url, equals: dummyURL)
        try tapKeyboardAction("Next")
        try expectPlainField(url, equals: dummyURL)
        try waitForTypingReadiness(token)
        token.typeText(dummyToken)
        try expectSecureFieldLength(token, equals: dummyToken.count)
        try expectTokenClear("initial-pose")

        let rotations: [(String, UIDeviceOrientation)] = [
            ("portrait", .portrait), ("landscape-left", .landscapeLeft),
            ("landscape-right", .landscapeRight), ("upside-down", .portraitUpsideDown),
        ]
        for (label, orientation) in rotations {
            stage = label
            XCUIDevice.shared.orientation = orientation
            try waitForStableFrame(token)
            let actual = XCUIDevice.shared.orientation
            let window = mainWindowFrame()
            let landscape = orientation == .landscapeLeft || orientation == .landscapeRight
            let aspectMatches = landscape ? window.width > window.height : window.height > window.width
            let requestAndAxisObserved = actual == orientation && aspectMatches
            observations.append([
                "stage": label, "requestedOrientationRaw": orientation.rawValue,
                "reportedDeviceOrientationRaw": actual.rawValue,
                "windowFrame": rect(window), "aspectMatchesRequest": aspectMatches,
                "nativeRequestAndAxisObserved": requestAndAxisObserved,
                // The device getter can echo its requested pose while the app
                // declines the 180-degree rotation. A portrait aspect does not
                // prove upside-down, nor a landscape aspect left versus right.
                "appRotationDirectionVerified": false,
                "appRotationDirectionEvidence": "requires-external-image-or-system-proof",
                "status": requestAndAxisObserved ? "native-request-and-axis-observed-app-direction-unverified" : "orientation-request-not-confirmed",
            ])
            capture(label + "-rotation")
            if !isDuoTarget && orientation == .portraitUpsideDown && !requestAndAxisObserved {
                // iPhone may reject upside-down. Never report this as a pass.
                continue
            }
            try checkRequestedRotation(orientation, actual: actual, axisObserved: requestAndAxisObserved)
            // Do not tap or manually scroll the token after rotating: that could
            // conceal the automatic keyboard-following regression.
            try expectTokenClear(label)
        }

        stage = "form-background-and-return"
        XCUIDevice.shared.press(.home)
        try wait("Home did not background the owned app") { self.app.state != .runningForeground }
        app.activate()
        try wait("Owned app did not reactivate") { self.app.state == .runningForeground }
        try expectSecureFieldLength(item("server-profile-token"), equals: dummyToken.count)
        try focusTokenInForm()
        try expectTokenClear(stage)

        stage = "back-cancels-unsaved-form"
        try tap(item("server-editor-back"))
        try wait("Back did not cancel editor") { !self.item("server-profile-editor").exists && self.item("server-profile-add").exists }
        capture(stage)
        try tap(item("server-profile-add"))
        try wait("Add did not reopen editor") { self.item("server-profile-token").exists }
        try require(fieldIsBlank(item("server-profile-name")), "Canceled name remained in a fresh draft")
        try require(fieldIsBlank(item("server-profile-url")), "Canceled URL remained in a fresh draft")
        try require(fieldIsBlank(item("server-profile-token")), "Canceled token remained in a fresh draft")

        stage = "close-while-keyboard-visible"
        try focusTokenInForm()
        try wait("Full software keyboard did not appear") { self.visibleAlphabeticKey() != nil }
        item("server-profile-token").typeText(dummyToken)
        try expectSecureFieldLength(item("server-profile-token"), equals: dummyToken.count)
        try require(!fieldIsBlank(item("server-profile-token")), "Close-discard precondition: dummy token was not entered")
        try tap(item("server-management-close"))
        try wait("Close did not dismiss manager") { !self.item("server-management-close").exists && !self.item("server-profile-editor").exists }
        capture(stage)
        stage = "reopen-after-close"
        try openFreshForm()
        try require(fieldIsBlank(item("server-profile-token")), "Close retained an unsaved token")
        try tap(item("server-management-close"))
        try wait("Second close failed") { !self.item("server-management-close").exists }
        stage = "completed"
    }

    /// The host seeds two synthetic snapshots only after the fresh form test.
    /// There is no credential, live connection, provider output or send action.
    func testOfflineChatSidebarDraftAndResizing() throws {
        try require(phase == "offline-chat", "Offline chat requires its separately seeded phase")
        stage = "offline-chat-launch"
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        try wait("Installed app did not become foreground", timeout: 30) { self.app.state == .runningForeground }

        // Select both real rows before typing, so a stale selection cannot make
        // the row-selection check pass. All text is fixture-owned and public.
        try openSyntheticChat(offlineCodexID, title: "OFFLINE QA — Codex layout")
        try require(fieldIsBlank(item("chat-composer-input")), "Codex fixture must start with an empty draft")
        try openSyntheticChat(offlineClaudeID, title: "OFFLINE QA — Claude layout")
        try require(fieldIsBlank(item("chat-composer-input")), "Claude fixture must start with an empty draft")
        try openSyntheticChat(offlineCodexID, title: "OFFLINE QA — Codex layout")

        // Accessibility exposes the complete string even when a native text
        // view only paints its first line. Read the actual pixels in each card.
        try verifyVisibleMessageEndings()
        let viewport = item("chat-timeline")
        let latest = app.buttons["Scroll to latest message"]
        func visibleTailCount() -> Int {
            let frame = viewport.frame
            let tail = [syntheticText(offlineCanary), selectedChatReply(offlineCodexID)]
            return tail.compactMap { $0 }.filter { frame.intersects($0.frame) }.count
        }
        for _ in 0..<4 { viewport.swipeDown(velocity: .fast) }
        try wait("Past short rows did not replace the wrapped messages") {
            latest.isHittable && visibleTailCount() == 0
        }
        try tap(latest)
        try wait("Scroll to latest did not restore the cached messages") { visibleTailCount() == 2 }
        try verifyVisibleMessageEndings()
        let sidebar = item("chat-toggle-sidebar")
        if sidebar.exists && sidebar.isHittable && sidebar.label == "Hide sidebar" {
            try tap(sidebar)
            try wait("Sidebar did not collapse before checking wrapped text") { sidebar.label == "Show sidebar" }
            try waitForStableFrame(viewport)
            try wait("Resizing moved the live edge out of view") { visibleTailCount() == 2 }
            try verifyVisibleMessageEndings()
            try tap(sidebar)
            try wait("Sidebar did not reopen before checking wrapped text") { sidebar.label == "Hide sidebar" }
            try waitForStableFrame(viewport)
            try wait("Resizing moved the live edge out of view") { visibleTailCount() == 2 }
            try verifyVisibleMessageEndings()
        }

        if sidebar.exists && sidebar.isHittable && sidebar.label == "Hide sidebar" {
            // Move a few screens into history without flinging to its beginning.
            let from = viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.56, dy: 0.17))
            let to = viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.56, dy: 0.83))
            for _ in 0..<3 { from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.15) }
            try wait("Older rows did not enter the reading viewport") { latest.isHittable && visibleTailCount() == 0 }
            let prefix = "message-copy-duo-offline-codex-"
            let markers = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).allElementsBoundByIndex
            let middle = viewport.frame.midY
            let marker = try XCTUnwrap(markers.filter { element in
                guard let seq = Int(element.identifier.dropFirst(prefix.count)) else { return false }
                return (8..<77).contains(seq) && viewport.frame.contains(element.frame)
            }.min { abs($0.frame.midY - middle) < abs($1.frame.midY - middle) })
            let id = marker.identifier
            let originalY = marker.frame.midY - viewport.frame.minY
            for expected in ["Show sidebar", "Hide sidebar"] {
                try tap(sidebar)
                try wait("Sidebar did not resize the reading viewport") { sidebar.label == expected }
                try waitForStableFrame(viewport)
                try wait("Resizing lost the older message being read") {
                    let message = self.item(id)
                    return message.exists && viewport.frame.contains(message.frame) &&
                        abs(message.frame.midY - viewport.frame.minY - originalY) < viewport.frame.height * 0.3
                }
            }
            try tap(latest)
            try wait("Latest messages did not return after history reading") { visibleTailCount() == 2 }
        }

        var draft = "UNSENT DUO QA draft\nSecond synthetic line\nThird synthetic line"
        stage = "offline-chat-type-draft"
        try tap(item("chat-composer-input"))
        try waitForTypingReadiness(item("chat-composer-input"))
        item("chat-composer-input").typeText(draft)
        try expectComposerClear(stage, draft: draft)

        var sidebarCycles = 0
        let rotations: [(String, UIDeviceOrientation)] = [
            ("landscape-left", .landscapeLeft), ("landscape-right", .landscapeRight),
            ("upside-down", .portraitUpsideDown), ("portrait-return", .portrait),
        ]
        for (label, orientation) in rotations {
            stage = "offline-chat-" + label
            XCUIDevice.shared.orientation = orientation
            try waitForStableFrame(item("chat-composer-input"))
            let actual = XCUIDevice.shared.orientation
            let window = mainWindowFrame()
            let landscape = orientation == .landscapeLeft || orientation == .landscapeRight
            let aspectMatches = landscape ? window.width > window.height : window.height > window.width
            let requestAndAxisObserved = actual == orientation && aspectMatches
            observations.append([
                "stage": stage, "requestedOrientationRaw": orientation.rawValue,
                "reportedDeviceOrientationRaw": actual.rawValue,
                "windowFrame": rect(window), "aspectMatchesRequest": aspectMatches,
                "nativeRequestAndAxisObserved": requestAndAxisObserved,
                "appRotationDirectionVerified": false,
                "appRotationDirectionEvidence": "requires-external-image-or-system-proof",
                "status": requestAndAxisObserved ? "native-request-and-axis-observed-app-direction-unverified" : "orientation-request-not-confirmed",
            ])
            capture(stage + "-rotation")
            if isDuoTarget || orientation != .portraitUpsideDown || requestAndAxisObserved {
                try checkRequestedRotation(orientation, actual: actual, axisObserved: requestAndAxisObserved)
            }
            draft = try expectComposerClear(stage, draft: draft, afterLayoutChange: true,
                                            verifyTyping: orientation == .landscapeLeft)
            if try exerciseSidebarIfAvailable(stage, draft: draft) { sidebarCycles += 1 }
        }
        observations.append(["stage": "offline-sidebar-coverage", "completedHideShowCycles": sidebarCycles,
                             "expandedSidebarExercised": sidebarCycles > 0])
        if sidebarCycles == 0 {
            // A Duo outer display can keep a compact chat across all rotations.
            // Require the compact navigation entry; the round-trip below must
            // then recover each chat's original draft via real list rows.
            try require(isDuoTarget && app.buttons["Chats"].isHittable,
                        "Neither an expanded sidebar nor Duo compact chat navigation was exercised")
        }

        // Verify drafts stay owned by their chat, including a real compact Back
        // navigation if the final viewport uses stacked navigation.
        stage = "offline-chat-draft-isolation"
        try openSyntheticChat(offlineClaudeID, title: "OFFLINE QA — Claude layout")
        try require(fieldIsBlank(item("chat-composer-input")), "Codex draft leaked into Claude fixture")
        let claudeDraft = "UNSENT DUO QA draft - Claude"
        try tap(item("chat-composer-input"))
        try waitForTypingReadiness(item("chat-composer-input"))
        item("chat-composer-input").typeText(claudeDraft)
        try expectComposerClear("offline-claude", draft: claudeDraft)
        try openSyntheticChat(offlineCodexID, title: "OFFLINE QA — Codex layout")
        try expectDraft(draft)
        capture("offline-codex-draft-return")
        try openSyntheticChat(offlineClaudeID, title: "OFFLINE QA — Claude layout")
        try expectDraft(claudeDraft)
        capture("offline-claude-draft-return")
        observations.append(["stage": "offline-chat-draft-isolation-completed", "bothDraftsRetained": true,
                             "unexpectedKeyboardDismissals": unexpectedKeyboardDismissals])
        try require(unexpectedKeyboardDismissals.isEmpty,
                    "Active composer keyboard was dismissed during: " + unexpectedKeyboardDismissals.joined(separator: ", "))
        stage = "offline-chat-completed"
    }

    private let postureDraft = "UNSENT posture check\nBook and tabletop\nKeep this entire draft."

    func testPrepareRetainedDraftForPosture() throws {
        try activateRunningPostureApp(for: "pose-prepare")
        try openSyntheticChat(offlineCodexID, title: "OFFLINE QA — Codex layout")
        let input = item("chat-composer-input")
        try require(fieldIsBlank(input), "Posture fixture already contains a draft")
        try tap(input)
        try waitForPostureKeyboard()
        try waitForStableFrame(input)
        input.typeText(postureDraft)
        try expectDraft(postureDraft)
        try checkPostureComposer(draft: postureDraft)
        stage = "posture-draft-prepared"
    }

    func testVerifyRetainedDraftAfterPosture() throws {
        try activateRunningPostureApp(for: "pose-verify")
        // Check identity and text before any tap, scroll, or refocus. Typing
        // again would hide a remount or draft loss during the host's action.
        try expectDraft(postureDraft)
        try require(selectedChatReply(offlineCodexID) != nil, "Posture transition lost the active fixture chat")
        // Let the owned keyboard finish transitioning to the cover display
        // before classifying the interaction as needing a manual refocus.
        let keyboardWasVisible = (try? waitForPostureKeyboard()) != nil
        observations.append(["stage": "after-posture-before-refocus", "exactDraftRetained": true,
                             "keyboardVisibleBeforeRefocus": keyboardWasVisible])
        if !keyboardWasVisible {
            try tap(item("chat-composer-input"))
            try waitForPostureKeyboard()
        }
        let draft = try insertSoftwareLetter(into: postureDraft, afterRefocus: !keyboardWasVisible)
        try checkPostureComposer(draft: draft)
        try require(keyboardWasVisible, "Closing the Duo dismissed the keyboard; typing required a manual refocus")
        stage = "posture-draft-verified"
    }

    private func checkRequestedRotation(_ requested: UIDeviceOrientation, actual: UIDeviceOrientation,
                                        axisObserved: Bool) throws {
        if isDuoTarget {
            // A Duo's active pane can retain its aspect when the device turns.
            // Record the app frame separately and exercise its real controls.
            try require(actual == requested, "Duo device did not report the requested rotation")
        } else {
            try require(axisObserved, "Requested native orientation/axis not observed; inspect frames and image")
        }
    }

    private func activateRunningPostureApp(for expected: String) throws {
        try require(isDuoTarget && phase == expected, "Posture check requires the owned Duo phase")
        stage = expected
        let state = app.state
        try require([.runningForeground, .runningBackground, .runningBackgroundSuspended].contains(state),
                    "Posture check requires the same running app")
        if state != .runningForeground { app.activate() }
        try wait("Owned app did not resume") { self.app.state == .runningForeground }
    }

    private func waitForPostureKeyboard() throws {
        try wait("Posture check requires visible, hittable software letter keys") {
            self.visibleAlphabeticKey(in: self.ownedKeyboardFrames()) != nil
        }
    }

    private func checkPostureComposer(draft: String) throws {
        let input = item("chat-composer-input"), dock = item("chat-composer-dock")
        let chat = item("workspace-chat"), toolbar = item("chat-composer-toolbar"), send = item("chat-send")
        try waitForStableFrame(input)
        try waitForStableFrame(dock)
        let owners = app.windows.containing(.any, identifier: "chat-composer-input").allElementsBoundByIndex
        guard let window = owners.filter({ $0.exists && !$0.frame.isEmpty }).min(by: {
            $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height
        }) else { throw NSError(domain: "DuoInstalledAppQA", code: 4,
                                userInfo: [NSLocalizedDescriptionKey: "Cannot locate the window containing the composer"]) }
        func clear(_ element: XCUIElement) -> Bool {
            guard element.exists else { return false }
            // Accessibility element frames use screen coordinates. The owned
            // keyboard can sit beside or below the app's pane when folded.
            let frame = element.frame, keyboards = ownedKeyboardFrames()
            return !frame.isEmpty && window.frame.contains(frame) && chat.frame.contains(frame) &&
                dock.frame.contains(frame) && !keyboards.isEmpty && keyboards.allSatisfy { $0.intersection(frame).isEmpty }
        }
        let body = item("chat-available-body"), shelves = item("chat-interaction-shelves")
        let height = body.exists ? body.frame.height - (shelves.exists ? shelves.frame.height : 0) : 0
        let scrollable = height > 0 && height < 124 && dock.frame.height <= height + 0.5 &&
            !dock.frame.isEmpty && window.frame.contains(dock.frame) && chat.frame.contains(dock.frame) &&
            ownedKeyboardFrames().allSatisfy { $0.intersection(dock.frame).isEmpty }
        func reveal(_ controls: [XCUIElement], inputEnd: Bool) throws {
            if scrollable {
                for _ in 0..<3 where !controls.allSatisfy(clear) {
                    if inputEnd { dock.swipeDown() } else { dock.swipeUp() }
                    try waitForStableFrame(controls[0])
                }
            }
            try require(controls.allSatisfy(clear), "Composer control is outside its pane or covered by the keyboard")
        }
        try reveal([input], inputEnd: true)
        try require(input.isHittable, "Composer input cannot be tapped")
        let inputFrame = input.frame
        try reveal([toolbar, send], inputEnd: false)
        try require(!send.isEnabled, "Offline posture fixture unexpectedly allows sending")
        try expectDraft(draft)
        observations.append(["stage": "posture-composer", "window": rect(window.frame), "chat": rect(chat.frame),
                             "dock": rect(dock.frame), "input": rect(inputFrame), "toolbar": rect(toolbar.frame),
                             "send": rect(send.frame), "keyboards": ownedKeyboardFrames().map(rect),
                             "scrollableTinyComposer": scrollable, "draftRetained": true])
        if scrollable { try reveal([input], inputEnd: true) }
    }

    /// This phase runs against an owned real AgentsServer. The host keeps its
    /// xctestrun, console and xcresult private because typeText records actions.
    func testRealServerAddAuthenticationRetryAndPersistence() throws {
        try require(phase == "real-server", "Real server requires its private fixture phase")
        let environment = ProcessInfo.processInfo.environment
        guard let url = environment["DUO_QA_SERVER_URL"],
              let identity = environment["DUO_QA_SERVER_IDENTITY"],
              let accessToken = environment["DUO_QA_ACCESS_TOKEN"],
              let endpoint = URLComponents(string: url), endpoint.scheme == "http",
              endpoint.host == "127.0.0.1", endpoint.port != nil,
              !identity.isEmpty, accessToken.count >= 16 else {
            throw NSError(domain: "DuoInstalledAppQA", code: 2,
                          userInfo: [NSLocalizedDescriptionKey: "Private real-server fixture is missing or invalid"])
        }
        let originalName = "REAL SERVER QA — disposable"
        let renamed = "REAL SERVER QA — renamed"
        let rejectedToken = "INVALID-QA-TOKEN"
        let notificationMonitor = addUIInterruptionMonitor(withDescription: "Owned AgentsDock notification permission only") { [weak self] alert in
            self?.denyOwnedNotificationPrompt(alert) ?? false
        }
        defer { removeUIInterruptionMonitor(notificationMonitor) }
        stage = "real-server-launch"
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        try wait("Owned app did not launch", timeout: 30) { self.app.state == .runningForeground }
        // This suite starts on its own fresh installation, before any offline
        // profile exists. Use the real first-run setup route, as the dummy form
        // phase does; the configured-profile selector only exists after Add.
        try openFreshForm()
        try require(fieldIsBlank(item("server-profile-name")) && fieldIsBlank(item("server-profile-url")) &&
                    fieldIsBlank(item("server-profile-token")), "Refusing a populated Add form")
        try tap(item("server-profile-name"))
        try waitForTypingReadiness(item("server-profile-name"))
        item("server-profile-name").typeText(originalName)
        try expectPlainField(item("server-profile-name"), equals: originalName)
        try tapKeyboardAction("Next")
        try waitForTypingReadiness(item("server-profile-url"))
        item("server-profile-url").typeText(url)
        try expectPlainField(item("server-profile-url"), equals: url)
        try tapKeyboardAction("Next")
        try waitForTypingReadiness(item("server-profile-token"))
        item("server-profile-token").typeText(accessToken)
        try expectSecureFieldLength(item("server-profile-token"), equals: accessToken.count)
        try tapKeyboardAction("Done")
        stage = "real-server-valid-test"
        try testOwnedServer(expectedIdentity: identity)
        try require(app.buttons["Add"].isEnabled, "Successful connection test did not enable Add")
        profileSavesInvoked += 1
        try tapServerFormAction(app.buttons["Add"])
        try wait("Add did not finish and dismiss the editor", timeout: 30) {
            self.handleOwnedNotificationPromptIfPresent()
            return !self.item("server-profile-editor").exists && !self.item("server-management-close").exists
        }
        // Add activates its new profile as part of the real product workflow.
        // No separate profile switch, chat creation or provider action is used.
        try openServerManager()
        try openOwnedServerEditor(originalName)
        try require(fieldIsBlank(item("server-profile-token")) &&
                    item("server-profile-token").placeholderValue == "Leave blank to keep saved token",
                    "Saved token was not retained behind the blank Edit field")
        stage = "real-server-rejected-token"
        try replacePlainField(item("server-profile-name"), with: renamed)
        try tapKeyboardAction("Next")
        try tapKeyboardAction("Next")
        try waitForTypingReadiness(item("server-profile-token"))
        item("server-profile-token").typeText(rejectedToken)
        try expectSecureFieldLength(item("server-profile-token"), equals: rejectedToken.count)
        try tapKeyboardAction("Done")
        serverTestsInvoked += 1
        try tapServerFormAction(item("server-profile-test"))
        try wait("Rejected token did not show an authentication error", timeout: 30) {
            self.serverNotice("server-profile-feedback", containing: "unauthorized") != nil
        }
        try require(!item("server-profile-test-result").exists && !app.buttons["Save"].isEnabled,
                    "Failed authentication retained success or left Save enabled")
        observations.append(["stage": stage, "authenticationErrorVisible": true, "saveDisabled": true,
                             "http401VerifiedByThisTest": false])
        capture(stage)

        stage = "real-server-stored-token-retry"
        try tap(item("server-profile-token"))
        item("server-profile-token").typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: rejectedToken.count))
        try require(fieldIsBlank(item("server-profile-token")), "Only the typed rejected token must be cleared")
        // Never tap Remove saved access token. A blank field must reuse it.
        try require(item("server-profile-clear-token").value as? String == "0", "Saved-token removal switch changed")
        try tapKeyboardAction("Done")
        try testOwnedServer(expectedIdentity: identity)
        try require(item("server-profile-name").value as? String == renamed, "Failed test discarded the edited name")
        try require(app.buttons["Save"].isEnabled, "Stored-token retry did not enable Save")
        profileSavesInvoked += 1
        try tapServerFormAction(app.buttons["Save"])
        try wait("Save did not return to server list") { self.item("server-profile-list").exists && !self.item("server-profile-editor").exists }
        try tap(item("server-management-close"))
        try openServerManager()
        try openOwnedServerEditor(renamed)
        try require(item("server-profile-name").value as? String == renamed, "Renamed profile was not persisted")
        try require(fieldIsBlank(item("server-profile-token")) &&
                    item("server-profile-token").placeholderValue == "Leave blank to keep saved token",
                    "Saved token was lost or exposed after rename")
        // A final real test after reopening proves the persisted credential,
        // not only the prior editor's temporary in-memory test result.
        stage = "real-server-reopened-persistence"
        try testOwnedServer(expectedIdentity: identity)
        try tap(item("server-management-close"))
        try wait("Final server manager Close failed") { !self.item("server-management-close").exists }
        realServerUICompleted = true
        stage = "real-server-completed"
    }

    private func openServerManager() throws {
        handleOwnedNotificationPromptIfPresent()
        if item("server-profile-list").exists { return }
        if !item("server-profile-selector").isHittable {
            if app.buttons["Chats"].isHittable { try tap(app.buttons["Chats"]) }
            else if item("chat-toggle-sidebar").label == "Show sidebar" { try tap(item("chat-toggle-sidebar")) }
        }
        try tap(item("server-profile-selector"))
        try wait("Server selector did not open management") { self.item("server-profile-list").exists }
    }

    private func denyOwnedNotificationPrompt(_ alert: XCUIElement) -> Bool {
        guard phase == "real-server", alert.exists else { return false }
        let expected = "agentsdock would like to send you notifications"
        let titleMatches = alert.staticTexts.allElementsBoundByIndex.contains { text in
            text.label.replacingOccurrences(of: "“", with: "").replacingOccurrences(of: "”", with: "")
                .replacingOccurrences(of: "\"", with: "").lowercased() == expected
        }
        guard titleMatches, alert.buttons["Allow"].exists else { return false }
        for name in ["Don’t Allow", "Don't Allow"] {
            let deny = alert.buttons[name]
            if deny.exists && deny.isHittable {
                deny.tap()
                notificationPermissionDenied = true
                observations.append(["stage": stage + "-notification-permission", "app": "AgentsDock", "choice": "dont-allow"])
                return true
            }
        }
        return false
    }

    private func handleOwnedNotificationPromptIfPresent() {
        guard phase == "real-server" else { return }
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for alert in app.alerts.allElementsBoundByIndex + springboard.alerts.allElementsBoundByIndex {
            if denyOwnedNotificationPrompt(alert) { return }
        }
    }

    private func openOwnedServerEditor(_ name: String) throws {
        try tap(app.buttons["More actions for " + name])
        try tap(app.buttons["Edit"])
        try wait("Owned profile Edit did not open") {
            self.item("server-management-title").label == "Edit server" &&
                self.item("server-profile-name").value as? String == name
        }
    }

    private func replacePlainField(_ field: XCUIElement, with value: String) throws {
        let old = field.value as? String ?? ""
        try tap(field)
        // The end of this visible single-line QA name is inside the input.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + value)
        try require(field.value as? String == value, "Native field replacement did not preserve the requested QA name")
    }

    private func tapServerFormAction(_ action: XCUIElement) throws {
        let scroll = item("server-profile-scroll")
        for _ in 0..<3 {
            if action.isHittable { break }
            if !scroll.exists || !scroll.isHittable { break }
            scroll.swipeUp()
            if action.exists { try waitForStableFrame(action) }
        }
        try tap(action)
    }

    private func serverNotice(_ id: String, containing text: String) -> XCUIElement? {
        let filter = NSPredicate(format: "label CONTAINS[cd] %@", text)
        let alert = item(id)
        if alert.exists {
            if alert.label.localizedCaseInsensitiveContains(text) { return alert }
            if alert.descendants(matching: .any).matching(filter).firstMatch.exists { return alert }
        }
        // UIKit can flatten the React Native alert and publish its visible text
        // under the editor or sheet. Only the exact expected connection notice qualifies.
        for scope in [item("server-profile-editor"), item("server-profile-scroll")] where scope.exists {
            for type in [XCUIElement.ElementType.staticText, .other] {
                let matching = scope.descendants(matching: type).matching(filter).firstMatch
                if matching.exists && matching.frame.intersects(mainWindowFrame()) { return matching }
            }
        }
        return nil
    }

    private func testOwnedServer(expectedIdentity: String) throws {
        serverTestsInvoked += 1
        try tapServerFormAction(item("server-profile-test"))
        let connected = "Connected · " + expectedIdentity
        var matched: XCUIElement?
        do {
            try wait("Real server test did not return the expected identity", timeout: 30) {
                matched = self.serverNotice("server-profile-test-result", containing: connected)
                return matched != nil
            }
        } catch {
            let result = item("server-profile-test-result"), feedback = item("server-profile-feedback")
            observations.append(["stage": stage, "responseCheck": [
                "resultExists": result.exists, "feedbackExists": feedback.exists,
                "expectedIdentityMatched": matched != nil,
                "authenticationErrorMatched": serverNotice("server-profile-feedback", containing: "unauthorized") != nil,
                "networkErrorMatched": serverNotice("server-profile-feedback", containing: "Network request failed") != nil,
                "upgradeRequiredMatched": serverNotice("server-profile-feedback", containing: "Server upgrade required") != nil,
                "serverTestHittable": item("server-profile-test").isHittable]])
            throw error
        }
        try require(!item("server-profile-feedback").exists, "Connection result retained an error")
        guard let result = matched else { throw NSError(domain: "DuoInstalledAppQA", code: 6) }
        try waitForStableFrame(result)
        try require(mainWindowFrame().contains(result.frame), "Test result is clipped instead of revealed")
        observations.append(["stage": stage, "expectedServerIdentityVisible": true,
                             "testResultFrame": rect(result.frame), "http200VerifiedByThisTest": false])
        capture(stage)
    }

    private func revealSyntheticRows() throws {
        try wait("Synthetic sidebar or chat navigation did not appear", timeout: 25) {
            self.item("chat-row-" + self.offlineCodexID).isHittable ||
                self.item("chat-toggle-sidebar").isHittable || self.app.buttons["Chats"].isHittable
        }
        if item("chat-row-" + offlineCodexID).isHittable { return }
        let toggle = item("chat-toggle-sidebar")
        if toggle.exists && toggle.isHittable {
            try require(toggle.label == "Show sidebar", "Sidebar rows are inaccessible while its control says visible")
            try tap(toggle)
        } else {
            try tap(app.buttons["Chats"])
        }
        try wait("Synthetic sidebar rows cannot be tapped") {
            self.item("chat-row-" + self.offlineCodexID).isHittable &&
                self.item("chat-row-" + self.offlineClaudeID).isHittable
        }
    }

    private func openSyntheticChat(_ sessionID: String, title: String) throws {
        try revealSyntheticRows()
        let row = item("chat-row-" + sessionID)
        try require(row.label.contains(title), "Refusing a row without the expected synthetic title")
        try tap(row)
        // On iPad the header can draw the correct title without exposing a
        // StaticText nested beneath the workspace AX node. Wait for the chosen
        // chat's unique rendered message instead. Test hittability when the
        // field is actually tapped, after the navigation transition settles.
        try wait("Selected fixture chat did not render its own reply and composer", timeout: 25) {
            self.selectedChatReply(sessionID) != nil && self.syntheticText(self.offlineCanary) != nil &&
                self.item("chat-composer-input").exists
        }
        try waitForStableFrame(item("chat-composer-input"))
        try require(!item("chat-send").isEnabled, "Offline fixture unexpectedly allows sending")
        capture("selected-" + sessionID)
    }

    private func selectedChatReply(_ sessionID: String) -> XCUIElement? {
        let backend: String
        switch sessionID {
        case offlineCodexID: backend = "codex"
        case offlineClaudeID: backend = "claude"
        default: return nil
        }
        return syntheticText(offlineReply + " Selected chat: " + backend + ".")
    }

    private func verifyVisibleMessageEndings() throws {
        for (prefix, ending) in [(offlineCanary, "orchard zebra"), (offlineReply, "maple garden")] {
            let paragraph = try XCTUnwrap(syntheticText(prefix))
            try waitForStableFrame(paragraph)
            let screenshot = paragraph.screenshot()
            let image = try XCTUnwrap(screenshot.image.cgImage)
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.recognitionLanguages = ["en-US"]
            request.usesLanguageCorrection = false
            try VNImageRequestHandler(cgImage: image).perform([request])

            let lines = (request.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
            let words = lines.compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
            let normalized = words.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
            let endingVisible = normalized.contains(ending.replacingOccurrences(of: " ", with: ""))
            if !endingVisible || lines.count < 2 {
                let evidence = XCTAttachment(screenshot: screenshot)
                evidence.name = "wrapped-paragraph-" + ending
                evidence.lifetime = .keepAlways
                add(evidence)
            }
            try require(lines.count >= 2 && endingVisible,
                        "Expected multiple drawn lines ending in '\(ending)'; OCR read '\(words)'")
            observations.append(["stage": stage, "pixelVerifiedEnding": ending, "drawnLines": lines.count])
        }
    }

    private func syntheticText(_ text: String) -> XCUIElement? {
        let predicate = NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)
        for kind in [XCUIElement.ElementType.staticText, .textView] {
            let element = app.descendants(matching: kind).matching(predicate).firstMatch
            if element.exists { return element }
        }
        return nil
    }

    private func expectDraft(_ expected: String) throws {
        try wait("Unsent draft changed or disappeared") {
            self.item("chat-composer-input").value as? String == expected
        }
    }

    private func exerciseSidebarIfAvailable(_ label: String, draft: String) throws -> Bool {
        let toggle = item("chat-toggle-sidebar")
        guard toggle.exists && toggle.isHittable else {
            observations.append(["stage": label + "-sidebar", "status": "expanded-sidebar-control-not-offered"])
            return false
        }
        if toggle.label == "Show sidebar" { try tap(toggle) }
        try wait("Show sidebar did not expose its rows") {
            self.item("chat-toggle-sidebar").label == "Hide sidebar" &&
                self.item("chat-row-" + self.offlineClaudeID).isHittable
        }
        try expectDraft(draft)
        try tap(item("chat-toggle-sidebar"))
        try wait("Hide sidebar did not remove its tap targets") {
            self.item("chat-toggle-sidebar").label == "Show sidebar" &&
                !self.item("chat-row-" + self.offlineClaudeID).isHittable
        }
        try expectComposerClear(label + "-sidebar-hidden", draft: draft, afterLayoutChange: true)
        try tap(item("chat-toggle-sidebar"))
        try wait("Sidebar did not reopen") {
            self.item("chat-toggle-sidebar").label == "Hide sidebar" &&
                self.item("chat-row-" + self.offlineClaudeID).isHittable
        }
        try expectComposerClear(label + "-sidebar-shown", draft: draft, afterLayoutChange: true)
        return true
    }

    /// A key tap targets the keyboard without focusing the composer. Its exact
    /// edit proves the retained responder still accepts input after a resize.
    private func insertSoftwareLetter(into draft: String, afterRefocus: Bool = false) throws -> String {
        let frames = phase == "pose-verify" ? ownedKeyboardFrames() : visibleKeyboardFrames()
        let key = try XCTUnwrap(visibleAlphabeticKey(in: frames), "Software letter key is missing")
        let letter = key.label
        try require(["a", "A", "q", "Q", "w", "W"].contains(letter), "Unexpected software letter key")
        var expected = [draft + letter]
        if afterRefocus {
            // A recovery tap can place the caret in the middle. Require the
            // complete original draft with exactly the tapped letter inserted.
            expected += draft.indices.map { String(draft[..<$0]) + letter + String(draft[$0...]) }
        }
        try tap(key)
        let input = item("chat-composer-input")
        var edited: String?
        try wait("Tapping the software key did not make the exact expected edit to the draft") {
            guard let value = input.value as? String, expected.contains(value) else { return false }
            edited = value
            return true
        }
        observations.append(["stage": stage + "-software-key-edit", "tappedLetter": letter,
                             "manualRefocus": afterRefocus, "exactEditedDraftObserved": true])
        return try XCTUnwrap(edited)
    }

    @discardableResult
    private func expectComposerClear(_ label: String, draft originalDraft: String, afterLayoutChange: Bool = false,
                                     verifyTyping: Bool = false) throws -> String {
        var draft = originalDraft
        var keyboardRetained = true
        try expectDraft(draft)
        do {
            try wait("Chat needs a full software keyboard, not only an accessory bar") {
                self.visibleAlphabeticKey() != nil
            }
        } catch {
            guard afterLayoutChange else { throw error }
            keyboardRetained = false
            // Keep the regression as a test failure even if tapping restores the
            // keyboard. Continue to measure navigation and per-chat draft ownership.
            unexpectedKeyboardDismissals.append(label)
            observations.append(["stage": label, "keyboardDismissedWithoutUserAction": true,
                                 "manualRefocusAttempted": true])
            let input = item("chat-composer-input")
            try tap(input)
            try waitForTypingReadiness(input)
            try expectDraft(draft)
        }
        try waitForStableFrame(item("chat-composer-input"))
        try waitForStableFrame(item("chat-composer-toolbar"))
        if verifyTyping && keyboardRetained {
            draft = try insertSoftwareLetter(into: draft)
        }
        let window = mainWindowFrame()
        let frames = visibleKeyboardFrames()
        let keyboardTop = frames.map(\.minY).min() ?? 0
        let dock = item("chat-composer-dock")
        let body = item("chat-available-body")
        let shelves = item("chat-interaction-shelves")
        let shelfHeight = shelves.exists ? shelves.frame.height : 0
        let availableComposerHeight = body.exists ? body.frame.height - shelfHeight : 0
        let justifiedTinyViewport = body.exists && dock.exists && availableComposerHeight > 0 &&
            availableComposerHeight < 124 && window.contains(body.frame) && body.frame.maxY <= keyboardTop &&
            dock.frame.height > 0 && dock.frame.height <= availableComposerHeight + 0.5 &&
            window.contains(dock.frame) && dock.frame.maxY <= keyboardTop
        var clear = true
        let controls = ["chat-composer-input", "chat-composer-toolbar", "chat-send"].map { id -> [String: Any] in
            let element = item(id)
            let frame = element.frame
            let contained = element.exists && frame.width > 0 && frame.height > 0 && window.contains(frame) &&
                dock.exists && dock.frame.contains(frame)
            let aboveKeyboard = contained && frame.maxY <= keyboardTop
            clear = clear && aboveKeyboard
            return ["id": id, "frame": rect(frame), "entireControlInWindow": contained,
                    "entireControlAboveKeyboard": aboveKeyboard, "clearancePoints": keyboardTop - frame.maxY,
                    "hittable": element.isHittable, "enabled": element.isEnabled]
        }
        observations.append([
            "stage": label + "-composer-clearance", "windowFrame": rect(window),
            "keyboardFrames": frames.map(rect), "controls": controls,
            "hittableAlphabeticKeyInsideKeyboard": visibleAlphabeticKey() != nil,
            "exactSyntheticDraftRetained": item("chat-composer-input").value as? String == draft,
            "syntheticCanaryAccessible": syntheticText(offlineCanary) != nil,
            "canaryPixelWrappingVerified": false,
            "availableComposerHeight": availableComposerHeight,
            "composerDockFrame": dock.exists ? rect(dock.frame) : [:],
            "tinyViewportScrollJustified": justifiedTinyViewport,
        ])
        capture(label + "-composer")
        if !clear && justifiedTinyViewport {
            // Product explicitly scrolls this measured body below 124 points.
            // Each control must still be fully reachable above the keyboard;
            // this is not a waiver for an ordinary-height clipped composer.
            try expectTinyComposerReachable(label, draft: draft, dock: dock)
            return draft
        }
        try require(clear && item("chat-composer-input").isHittable && visibleAlphabeticKey() != nil,
                    "Composer input, toolbar or Send is clipped/covered by the actual keyboard")
        try require(!item("chat-send").isEnabled, "Offline Send unexpectedly became enabled")
        return draft
    }

    private func expectTinyComposerReachable(_ label: String, draft: String, dock: XCUIElement) throws {
        func isClear(_ id: String) -> Bool {
            let element = item(id)
            let keyboardTop = visibleKeyboardFrames().map(\.minY).min() ?? 0
            return element.exists && element.frame.width > 0 && element.frame.height > 0 &&
                dock.frame.contains(element.frame) && mainWindowFrame().contains(element.frame) &&
                element.frame.maxY <= keyboardTop
        }
        func reveal(_ ids: [String], towardInput: Bool) throws {
            for _ in 0..<3 {
                if ids.allSatisfy({ isClear($0) }) { break }
                if towardInput { dock.swipeDown() } else { dock.swipeUp() }
                try waitForStableFrame(item(ids[0]))
            }
            try expectDraft(draft)
            try require(ids.allSatisfy({ isClear($0) }) && visibleAlphabeticKey() != nil,
                        "Tiny composer cannot scroll its full controls above the actual keyboard")
        }
        try reveal(["chat-composer-input"], towardInput: true)
        try require(item("chat-composer-input").isHittable, "Scrolled input is not reachable")
        capture(label + "-tiny-input-revealed")
        try reveal(["chat-composer-toolbar", "chat-send"], towardInput: false)
        try require(!item("chat-send").isEnabled, "Offline Send unexpectedly became enabled")
        capture(label + "-tiny-toolbar-revealed")
        observations.append(["stage": label + "-tiny-composer", "visibilityMode": "scrolled-individual-controls",
                             "inputAndToolbarReachable": true, "draftRetained": true])
        try reveal(["chat-composer-input"], towardInput: true)
    }

    private func openFreshForm() throws {
        try wait("Fresh setup entry not available", timeout: 25) {
            self.item("server-setup-configure").exists || self.item("sidebar-setup-server").exists ||
                self.item("server-profile-token").exists || self.item("server-profile-add").exists
        }
        if item("server-setup-configure").exists { try tap(item("server-setup-configure")) }
        else if item("sidebar-setup-server").exists { try tap(item("sidebar-setup-server")) }
        else if item("server-profile-add").exists { try tap(item("server-profile-add")) }
        try wait("Manual Add server form not available") { self.item("server-profile-name").exists && self.item("server-profile-token").exists }
        try require(item("server-management-title").label == "Add server", "Refusing an existing profile editor")
        try require(fieldIsBlank(item("server-profile-name")) && fieldIsBlank(item("server-profile-url")) && fieldIsBlank(item("server-profile-token")),
                    "Refusing a populated server form")
    }

    private func item(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func keyboardAction(_ name: String) -> XCUIElement? {
        let predicate = NSPredicate(format: "label ==[c] %@ OR identifier ==[c] %@", name, name)
        let frames = visibleKeyboardFrames()
        // UIKit exposes return actions as Key on some OS keyboards and Button
        // on others. Only an exact named, hittable keyboard descendant counts.
        for kind in [XCUIElement.ElementType.key, .button] {
            for element in app.keyboards.descendants(matching: kind).matching(predicate).allElementsBoundByIndex {
                if element.exists && element.isHittable && element.frame.width > 0 && element.frame.height > 0 &&
                    frames.contains(where: { $0.contains(element.frame) }) { return element }
            }
        }
        return nil
    }

    private func tapKeyboardAction(_ name: String) throws {
        do {
            try wait("Exact native keyboard action is absent or cannot be tapped") { self.keyboardAction(name) != nil }
        } catch {
            if phase == "form" { captureDummyKeyboardControls(name) }
            throw error
        }
        guard let action = keyboardAction(name) else {
            throw NSError(domain: "DuoInstalledAppQA", code: 3,
                          userInfo: [NSLocalizedDescriptionKey: "Native keyboard action disappeared"])
        }
        observations.append(["stage": stage + "-keyboard-action", "requestedAction": name,
                             "observedLabel": action.label, "elementTypeRaw": action.elementType.rawValue,
                             "frame": rect(action.frame)])
        try tap(action)
    }

    private func captureDummyKeyboardControls(_ action: String) {
        guard phase == "form" else { return }
        let controls = [XCUIElement.ElementType.key, .button].flatMap { kind in
            app.keyboards.descendants(matching: kind).allElementsBoundByIndex.prefix(100).map { element -> [String: Any] in
                ["label": element.label, "identifier": element.identifier,
                 "elementTypeRaw": element.elementType.rawValue, "frame": rect(element.frame),
                 "hittable": element.isHittable]
            }
        }
        observations.append(["stage": stage + "-missing-keyboard-action", "requestedAction": action,
                             "dummyPhaseKeyboardControlsOnly": controls])
    }

    private func waitForTypingReadiness(_ field: XCUIElement) throws {
        try wait("Full keyboard and native field are not ready for typing") {
            field.exists && field.isHittable && self.visibleAlphabeticKey() != nil
        }
        try waitForStableFrame(field)
    }

    private func expectPlainField(_ field: XCUIElement, equals expected: String) throws {
        defer {
            if phase == "form" {
                observations.append(["stage": stage + "-dummy-input", "id": field.identifier,
                                     "expected": expected, "observed": field.value as? String ?? "",
                                     "exactMatch": field.value as? String == expected])
            }
        }
        try wait("Native plain field did not retain the exact entered text") { field.value as? String == expected }
    }

    private func expectSecureFieldLength(_ field: XCUIElement, equals expected: Int) throws {
        try wait("Secure input did not retain the expected character count") {
            !self.fieldIsBlank(field) && (field.value as? String)?.count == expected
        }
        observations.append(["stage": stage + "-secure-input", "expectedCharacterCount": expected,
                             "observedCharacterCount": (field.value as? String)?.count ?? 0,
                             "valueRedacted": true])
    }

    private func fieldIsBlank(_ field: XCUIElement) -> Bool {
        let value = field.value as? String ?? ""
        return value.isEmpty || value == field.placeholderValue
    }

    private func tap(_ element: XCUIElement) throws {
        try wait("Control is absent or cannot be tapped") { element.exists && element.isHittable }
        try waitForStableFrame(element)
        element.tap()
    }

    private func focusTokenInForm() throws {
        let token = item("server-profile-token"), scroll = item("server-profile-scroll")
        // A freshly opened or resumed landscape form may start at its top with
        // the keyboard closed. Reach the field through the form's own scroll.
        // An open keyboard must already leave the focused field accessible.
        if !token.isHittable && ownedKeyboardFrames().isEmpty {
            try require(scroll.exists && scroll.isHittable, "Server editor cannot scroll to the token")
            for _ in 0..<3 {
                if token.isHittable { break }
                scroll.swipeUp()
                try waitForStableFrame(token)
            }
        }
        try tap(token)
    }

    private func waitForStableFrame(_ element: XCUIElement) throws {
        var previous: CGRect?
        var stable = 0
        try wait("Native control did not settle", timeout: 12) {
            guard element.exists else { return false }
            let frame = element.frame
            if let prior = previous, abs(prior.minX - frame.minX) < 0.5,
               abs(prior.minY - frame.minY) < 0.5, abs(prior.width - frame.width) < 0.5,
               abs(prior.height - frame.height) < 0.5 { stable += 1 } else { stable = 0 }
            previous = frame
            return stable >= 2 && frame.width > 0 && frame.height > 0
        }
    }

    private func expectTokenClear(_ label: String) throws {
        let token = item("server-profile-token")
        try wait("Full software keyboard is absent (a shortcut bar alone is insufficient)") {
            self.visibleAlphabeticKey() != nil
        }
        try waitForStableFrame(token)
        let frames = visibleKeyboardFrames()
        let alphabeticKey = visibleAlphabeticKey()
        let window = mainWindowFrame()
        let field = token.frame
        let keyboardTop = frames.map(\.minY).min() ?? 0
        let entirelyInWindow = window.contains(field)
        let entirelyAboveKeyboard = field.maxY <= keyboardTop
        observations.append([
            "stage": label + "-keyboard-clearance", "tokenFrame": rect(field),
            "keyboardFrames": frames.map(rect), "windowFrame": rect(window),
            "clearancePoints": keyboardTop - field.maxY,
            "entireFieldInWindow": entirelyInWindow,
            "entireFieldAboveKeyboard": entirelyAboveKeyboard, "tokenHittable": token.isHittable,
            "hittableAlphabeticKeyInsideKeyboard": alphabeticKey != nil,
            "alphabeticKeyFrame": alphabeticKey.map { rect($0.frame) } ?? [:],
        ])
        capture(label + "-keyboard")
        try require(alphabeticKey != nil && entirelyInWindow && entirelyAboveKeyboard && token.isHittable,
                    "Full token field is clipped or covered by the actual keyboard")
    }

    private func mainWindowFrame() -> CGRect {
        app.windows.allElementsBoundByIndex.filter { $0.exists }.map(\.frame)
            .max(by: { $0.width * $0.height < $1.width * $1.height }) ?? app.frame
    }

    private func ownedKeyboardFrames() -> [CGRect] {
        app.keyboards.allElementsBoundByIndex.filter { $0.exists }.map(\.frame)
            .filter { $0.width > 0 && $0.height > 0 }
    }

    private func visibleKeyboardFrames() -> [CGRect] {
        ownedKeyboardFrames().filter { $0.intersects(app.frame) }
    }

    private func visibleAlphabeticKey(in keyboardFrames: [CGRect]? = nil) -> XCUIElement? {
        let frames = keyboardFrames ?? visibleKeyboardFrames()
        guard !frames.isEmpty else { return nil }
        // English is an explicit harness prerequisite. Letter keys distinguish
        // a real expanded keyboard from the collapsed accessory/password bar.
        for label in ["a", "A", "q", "Q", "w", "W"] {
            let key = app.keyboards.keys[label].firstMatch
            if key.exists && key.isHittable {
                let frame = key.frame
                if frame.width > 0 && frame.height > 0 && frames.contains(where: { $0.contains(frame) }) {
                    return key
                }
            }
        }
        return nil
    }

    private func rect(_ value: CGRect) -> [String: Double] {
        ["x": value.minX, "y": value.minY, "width": value.width, "height": value.height]
            .mapValues { $0.isFinite ? Double($0) : 0 }
    }

    private func capture(_ label: String) {
        // Even secure text may briefly paint its newest character. Auth phase
        // screenshots are retained only after the typed field is blank/absent.
        let token = item("server-profile-token")
        let allowScreenshot = phase != "real-server" || !token.exists || fieldIsBlank(token)
        let shot = allowScreenshot ? XCUIScreen.main.screenshot() : nil
        if let shot {
            let attachment = XCTAttachment(screenshot: shot)
            attachment.name = label
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        let chatPhase = ["offline-chat", "pose-prepare", "pose-verify"].contains(phase)
        let ids: [String]
        if chatPhase {
            ids = ["workspace-chat", "workspace-sidebar", "chat-row-" + offlineCodexID, "chat-row-" + offlineClaudeID,
                   "chat-composer-input", "chat-composer-toolbar", "chat-send", "chat-toggle-sidebar",
                   "chat-available-body", "chat-interaction-shelves", "chat-composer-dock"]
        } else {
            let formIDs = ["server-management-close", "server-editor-back", "server-profile-scroll",
                           "server-profile-name", "server-profile-url", "server-profile-token",
                           "server-profile-add", "sidebar-setup-server"]
            ids = phase == "real-server" ? formIDs + ["server-profile-test-result", "server-profile-feedback"] : formIDs
        }
        let keyboardFrames = visibleKeyboardFrames()
        let fixtureText = chatPhase ? [offlineCanary, offlineReply] : []
        observations.append([
            "stage": label + "-snapshot", "appFrame": rect(app.frame),
            "windowFrames": app.windows.allElementsBoundByIndex.filter { $0.exists }.map { rect($0.frame) },
            "keyboardFrames": keyboardFrames.map(rect),
            "hittableAlphabeticKeyInsideKeyboard": visibleAlphabeticKey(in: keyboardFrames) != nil,
            "syntheticTextFrames": fixtureText.map { text -> [String: Any] in
                let element = syntheticText(text)
                return ["fixtureText": text, "accessible": element != nil,
                        "frame": element.map { rect($0.frame) } ?? [:],
                        "pixelWrappingVerified": false]
            },
            "controls": ids.map { id -> [String: Any] in
                let element = item(id)
                let exists = element.exists
                return ["id": id, "exists": exists, "hittable": exists && element.isHittable,
                        "frame": exists ? rect(element.frame) : [:]]
            },
            "screenshotSuppressedForTypedCredential": !allowScreenshot,
            "screenshotPixels": shot.map { ["width": $0.image.size.width * $0.image.scale,
                                              "height": $0.image.size.height * $0.image.scale] } ?? [:],
        ])
    }

    private func wait(_ message: String, timeout: TimeInterval = 15, _ condition: @escaping () -> Bool) throws {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
        try require(XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed, message)
    }

    private func require(_ condition: Bool, _ message: String) throws {
        if !condition { throw NSError(domain: "DuoInstalledAppQA", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
    }
}
