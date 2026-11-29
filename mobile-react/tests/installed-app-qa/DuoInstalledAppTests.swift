import Foundation
import UIKit
import XCTest

/// Separate UI-test runner. Exercises only an already-installed disposable app.
/// Pose is controlled outside this bundle; no private APIs or hinge simulation.
final class DuoInstalledAppTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.zhengyiluo.ZenithDock")
    private let dummyName = "Duo QA UNSAVED"
    private let dummyURL = "http://127.0.0.1:9"
    private let dummyToken = "DUO-QA-DUMMY-NOT-A-CREDENTIAL"
    private let offlineCodexID = "duo-offline-codex"
    private let offlineClaudeID = "duo-offline-claude"
    private let offlineCanary = "Synthetic offline layout fixture. Keep the complete final word visible after rotation."
    private let offlineReply = "This cached reply contains no provider output."
    private var phase: String { ProcessInfo.processInfo.environment["DUO_QA_PHASE"] ?? "form" }
    private var deviceTarget: String { ProcessInfo.processInfo.environment["DUO_QA_DEVICE_TARGET"] ?? "duo" }
    private var isDuoTarget: Bool { ["duo", "duo-27-1"].contains(deviceTarget) }
    private var stage = "starting"
    private var observations: [[String: Any]] = []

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
            "providerTurns": 0, "serverConnectionActionsInvokedByTest": 0,
            "automaticConnectionAttemptsMeasured": false,
            "saveOrAddInvoked": false, "observations": observations,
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
        name.typeText(dummyName)
        try tap(app.keyboards.buttons["Next"])
        // typeText requires native focus; it does not call the React handler.
        url.typeText(dummyURL)
        try tap(app.keyboards.buttons["Next"])
        token.typeText(dummyToken)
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
            if orientation == .portraitUpsideDown && !requestAndAxisObserved {
                // iPhone may reject upside-down. Never report this as a pass.
                continue
            }
            try require(requestAndAxisObserved, "Requested native orientation/axis not observed; inspect frames and image")
            // Do not tap or manually scroll the token after rotating: that could
            // conceal the automatic keyboard-following regression.
            try expectTokenClear(label)
        }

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
        try tap(item("server-profile-token"))
        try wait("Full software keyboard did not appear") { self.visibleAlphabeticKey() != nil }
        item("server-profile-token").typeText(dummyToken)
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

        let draft = "UNSENT DUO QA draft\nSecond synthetic line\nThird synthetic line"
        stage = "offline-chat-type-draft"
        try tap(item("chat-composer-input"))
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
            if orientation != .portraitUpsideDown || requestAndAxisObserved {
                try require(requestAndAxisObserved, "Chat orientation request/axis was not observed")
            }
            // No refocus/scroll after rotation: automatic keyboard avoidance
            // and exact draft retention must work without a recovery tap.
            try expectComposerClear(stage, draft: draft)
            if try exerciseSidebarIfAvailable(stage, draft: draft) { sidebarCycles += 1 }
        }
        observations.append(["stage": "offline-sidebar-coverage", "completedHideShowCycles": sidebarCycles])
        try require(sidebarCycles > 0, "No expanded sidebar was exercised; this pose has incomplete sidebar coverage")

        // Verify drafts stay owned by their chat, including a real compact Back
        // navigation if the final viewport uses stacked navigation.
        stage = "offline-chat-draft-isolation"
        try openSyntheticChat(offlineClaudeID, title: "OFFLINE QA — Claude layout")
        try require(fieldIsBlank(item("chat-composer-input")), "Codex draft leaked into Claude fixture")
        let claudeDraft = "UNSENT DUO QA draft - Claude"
        try tap(item("chat-composer-input"))
        item("chat-composer-input").typeText(claudeDraft)
        try expectComposerClear("offline-claude", draft: claudeDraft)
        try openSyntheticChat(offlineCodexID, title: "OFFLINE QA — Codex layout")
        try expectDraft(draft)
        capture("offline-codex-draft-return")
        try openSyntheticChat(offlineClaudeID, title: "OFFLINE QA — Claude layout")
        try expectDraft(claudeDraft)
        capture("offline-claude-draft-return")
        stage = "offline-chat-completed"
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
        try wait("Synthetic chat did not open with the selected title") {
            self.item("chat-composer-input").isHittable &&
                self.item("workspace-chat").staticTexts[title].firstMatch.exists
        }
        try wait("Synthetic canary/reply are absent from the selected chat") {
            self.syntheticText(self.offlineCanary) != nil && self.syntheticText(self.offlineReply) != nil
        }
        try require(!item("chat-send").isEnabled, "Offline fixture unexpectedly allows sending")
        capture("selected-" + sessionID)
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
        try expectComposerClear(label + "-sidebar-hidden", draft: draft)
        try tap(item("chat-toggle-sidebar"))
        try wait("Sidebar did not reopen") {
            self.item("chat-toggle-sidebar").label == "Hide sidebar" &&
                self.item("chat-row-" + self.offlineClaudeID).isHittable
        }
        try expectComposerClear(label + "-sidebar-shown", draft: draft)
        return true
    }

    private func expectComposerClear(_ label: String, draft: String) throws {
        try expectDraft(draft)
        try wait("Chat needs a full software keyboard, not only an accessory bar") {
            self.visibleAlphabeticKey() != nil
        }
        try waitForStableFrame(item("chat-composer-input"))
        try waitForStableFrame(item("chat-composer-toolbar"))
        let window = mainWindowFrame()
        let frames = visibleKeyboardFrames()
        let keyboardTop = frames.map(\.minY).min() ?? 0
        var clear = true
        let controls = ["chat-composer-input", "chat-composer-toolbar", "chat-send"].map { id -> [String: Any] in
            let element = item(id)
            let frame = element.frame
            let contained = element.exists && frame.width > 0 && frame.height > 0 && window.contains(frame)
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
        ])
        capture(label + "-composer")
        try require(clear && item("chat-composer-input").isHittable && visibleAlphabeticKey() != nil,
                    "Composer input, toolbar or Send is clipped/covered by the actual keyboard")
        try require(!item("chat-send").isEnabled, "Offline Send unexpectedly became enabled")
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

    private func fieldIsBlank(_ field: XCUIElement) -> Bool {
        let value = field.value as? String ?? ""
        return value.isEmpty || value == field.placeholderValue
    }

    private func tap(_ element: XCUIElement) throws {
        try wait("Control is absent or cannot be tapped") { element.exists && element.isHittable }
        try waitForStableFrame(element)
        element.tap()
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

    private func visibleKeyboardFrames() -> [CGRect] {
        app.keyboards.allElementsBoundByIndex.filter { $0.exists }.map(\.frame)
            .filter { $0.width > 0 && $0.height > 0 && $0.intersects(self.app.frame) }
    }

    private func visibleAlphabeticKey() -> XCUIElement? {
        let frames = visibleKeyboardFrames()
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
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
        let ids = ["server-management-close", "server-editor-back", "server-profile-scroll",
                   "server-profile-name", "server-profile-url", "server-profile-token",
                   "server-profile-add", "sidebar-setup-server", "sidebar", "workspace-chat", "workspace-sidebar",
                   "chat-row-" + offlineCodexID, "chat-row-" + offlineClaudeID,
                   "chat-composer-input", "chat-composer-toolbar", "chat-send", "chat-toggle-sidebar"]
        observations.append([
            "stage": label + "-snapshot", "appFrame": rect(app.frame),
            "windowFrames": app.windows.allElementsBoundByIndex.filter { $0.exists }.map { rect($0.frame) },
            "keyboardFrames": visibleKeyboardFrames().map(rect),
            "hittableAlphabeticKeyInsideKeyboard": visibleAlphabeticKey() != nil,
            "syntheticTextFrames": [offlineCanary, offlineReply].map { text -> [String: Any] in
                let element = syntheticText(text)
                return ["fixtureText": text, "accessible": element != nil,
                        "frame": element.map { rect($0.frame) } ?? [:],
                        "pixelWrappingVerified": false]
            },
            "controls": ids.map { id -> [String: Any] in
                let element = item(id)
                return ["id": id, "exists": element.exists,
                        "hittable": element.exists && element.isHittable,
                        "frame": element.exists ? rect(element.frame) : [:]]
            },
            "screenshotPixels": ["width": shot.image.size.width * shot.image.scale,
                                  "height": shot.image.size.height * shot.image.scale],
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
