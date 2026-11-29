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
            "providerTurns": 0, "serverConnectionsRequested": 0,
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
                   "server-profile-add", "sidebar-setup-server", "sidebar"]
        observations.append([
            "stage": label + "-snapshot", "appFrame": rect(app.frame),
            "windowFrames": app.windows.allElementsBoundByIndex.filter { $0.exists }.map { rect($0.frame) },
            "keyboardFrames": visibleKeyboardFrames().map(rect),
            "hittableAlphabeticKeyInsideKeyboard": visibleAlphabeticKey() != nil,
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
