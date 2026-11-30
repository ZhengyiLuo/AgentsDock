import AppKit
import Foundation
import XCTest

/// Acts only on the owned disposable simulator in the selected Xcode on a hosted Mac.
final class DeviceHubDiscoveryTests: XCTestCase {
    private let bundleID = "com.apple.dt.Devices"
    private var facts: [String: Any] = [:]

    func testDiscoverOwnedDevice() throws {
        continueAfterFailure = false
        executionTimeAllowance = 150
        let environment = ProcessInfo.processInfo.environment
        guard environment["DEVICEHUB_QA_HOSTED"] == "1",
              let name = environment["DEVICEHUB_QA_DEVICE_NAME"], name.hasPrefix("AgentsDock-Duo-"),
              let rawUUID = environment["DEVICEHUB_QA_DEVICE_UUID"], let uuid = UUID(uuidString: rawUUID),
              let appPath = environment["DEVICEHUB_QA_APP"],
              let runID = environment["DEVICEHUB_QA_RUN_ID"], !runID.isEmpty,
              let source = environment["DEVICEHUB_QA_SOURCE"], source.count == 40 else {
            throw XCTSkip("UNEXECUTED: a verified ephemeral hosted-device configuration is required")
        }
        let appURL = URL(fileURLWithPath: appPath).resolvingSymlinksInPath()
        guard Bundle(url: appURL)?.bundleIdentifier == bundleID else {
            throw failure("Selected Xcode's DeviceHub bundle identity differs")
        }
        try validateOwnedReceipt(environment, name: name, uuid: uuid)
        let suite = environment["DEVICEHUB_QA_SUITE"] ?? ""
        let action = environment["DEVICEHUB_QA_ACTION"] ?? "observe"
        let controls = ["open": "Open", "partial": "Partially Open", "closed": "Closed",
                        "rotate-left": "Rotate Left", "rotate-right": "Rotate Right"]
        guard let verifiedPID = Int32(environment["DEVICEHUB_QA_VERIFIED_PID"] ?? ""), verifiedPID > 0,
              action == "observe" || (suite == "duo-postures" && controls[action] != nil) else {
            throw failure("Invalid hosted DeviceHub process or requested action")
        }
        facts = ["schemaVersion": 1, "bundleID": bundleID, "runID": runID,
                 "runAttempt": environment["DEVICEHUB_QA_RUN_ATTEMPT"] ?? "",
                 "source": environment["DEVICEHUB_QA_ARTIFACT_SOURCE"] ?? "",
                 "target": environment["DEVICEHUB_QA_TARGET"] ?? "", "suite": suite, "requestedAction": action,
                 "infrastructureSource": source, "ownedDeviceName": name,
                 "ownedDeviceUUID": uuid.uuidString,
                 "selectionPerformed": false, "postureActionsPerformed": false,
                 "permissionChangesPerformed": false, "foldAcceptance": "pending",
                 "nativeAutomationAcceptance": "pending", "status": "before-activation"]
        defer {
            attachFacts("devicehub-discovery")
            emitCheckpoint("devicehub-native-final")
        }
        facts["processesBeforeActivation"] = runningProcesses()
        emitCheckpoint("devicehub-native-before-open")
        attachFacts("devicehub-before-activation")
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        guard running.count <= 1,
              running.allSatisfy({ $0.bundleURL?.resolvingSymlinksInPath() == appURL }) else {
            throw failure("DeviceHub process is ambiguous or belongs to another Xcode")
        }
        // LaunchServices previously reported a foreground DeviceHub with PID0.
        // Obtain an actual completion result through the public workspace API
        // before giving XCTest a proxy for it; never automate PID0 or a handoff
        // to an unverified executable/bundle.
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        configuration.createsNewApplicationInstance = false
        let completed = XCTestExpectation(description: "Selected DeviceHub open completed")
        let lock = NSLock()
        var opened: NSRunningApplication?
        var openError: NSError?
        NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { application, error in
            lock.lock()
            opened = application
            openError = error as NSError?
            lock.unlock()
            completed.fulfill()
        }
        let openCompleted = XCTWaiter.wait(for: [completed], timeout: 20) == .completed
        lock.lock()
        let actual = opened
        let launchError = openError
        lock.unlock()
        facts["workspaceOpenCompleted"] = openCompleted
        facts["workspaceOpenProcess"] = actual.map(processFacts) ?? [:]
        facts["workspaceOpenError"] = launchError.map { ["domain": $0.domain, "code": $0.code] as [String: Any] } ?? [:]
        facts["processesAfterWorkspaceOpen"] = runningProcesses()
        facts["status"] = "workspace-open-result"
        emitCheckpoint("devicehub-native-open-result")
        guard openCompleted, launchError == nil else { throw failure("Opening the selected DeviceHub failed") }
        // LaunchServices can return an unfinished proxy with PID -1 while the
        // trampoline hands off. Resolve the live application anew on each check.
        var current: NSRunningApplication?
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let candidates = NSRunningApplication.runningApplications(withBundleIdentifier: self.bundleID)
            current = candidates.first { $0.processIdentifier == verifiedPID && self.isSelectedExecutable($0, appURL: appURL) }
            return current?.isFinishedLaunching == true
        }, object: nil)
        let finished = XCTWaiter.wait(for: [ready], timeout: 30) == .completed
        facts["workspaceProcessReady"] = finished
        facts["verifiedHostPID"] = Int(verifiedPID)
        facts["processBeforeXCTest"] = current.map(processFacts) ?? [:]
        emitCheckpoint("devicehub-native-before-xctest")
        // The host already verified the unique live PID against the selected
        // executable via ps. A sandbox-hidden PID does not invalidate that
        // observation. Reject any visible conflicting process before activation.
        let visible = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        guard visible.allSatisfy({ $0.bundleURL?.resolvingSymlinksInPath() == appURL &&
                  ($0.processIdentifier <= 0 || $0.processIdentifier == verifiedPID) }) else {
            throw failure("The projected DeviceHub identity conflicts with the selected host process")
        }
        let hub = XCUIApplication(bundleIdentifier: bundleID)
        // NSWorkspace already requested activation. Asking XCTest to activate a
        // foreground app again can route a second request through a stale proxy.
        if hub.state != .runningForeground { hub.activate() }
        facts["applicationStateRaw"] = hub.state.rawValue
        facts["processesAfterActivation"] = runningProcesses()
        emitCheckpoint("devicehub-native-after-xctest")
        let hasWindow = hub.windows.firstMatch.waitForExistence(timeout: 20)
        facts["windowsPresent"] = hasWindow
        guard hasWindow else {
            facts["status"] = "no-native-windows"
            throw failure("DeviceHub exposes no native window; inspect startup and permission evidence")
        }
        let windowElements = Array(hub.windows.allElementsBoundByIndex.prefix(8))
        facts["windows"] = windowElements.map(snapshot)
        let initialImage = XCTAttachment(screenshot: hub.screenshot())
        initialImage.name = "devicehub-before-owned-selection"
        initialImage.lifetime = .keepAlways
        add(initialImage)
        let rowID = "TableRow.Device." + uuid.uuidString
        func exactRows() -> [XCUIElement] {
            hub.descendants(matching: .tableRow).matching(NSPredicate(format: "identifier ==[c] %@", rowID)).allElementsBoundByIndex
        }
        if exactRows().isEmpty {
            let expand = exactButtons("Expand to view all controls", in: hub)
            if expand.count == 1 && expand[0].isHittable { expand[0].click() }
        }
        let rows = exactRows()
        let namePredicate = NSPredicate(format: "label == %@ OR title == %@ OR value == %@ OR identifier == %@", name, name, name, name)
        let namedRows = hub.descendants(matching: .tableRow).allElementsBoundByIndex.filter {
            $0.label == name || $0.title == name || $0.value as? String == name || $0.descendants(matching: .any).matching(namePredicate).count > 0
        }
        // The configurator resolves this unique exact name and UUID together
        // against a fresh live inventory. Prefer the UUID if the row exposes it.
        guard rows.count <= 1, namedRows.count == 1, let row = namedRows.first,
              rows.isEmpty || row.identifier.caseInsensitiveCompare(rowID) == .orderedSame else {
            facts["windowTree"] = String(hub.debugDescription.prefix(64000))
            throw failure("Unique target not found in the DeviceHub sidebar")
        }
        facts["ownedUUIDObserved"] = !rows.isEmpty
        facts["verifiedOwnedRow"] = snapshot(row)
        if !row.isSelected {
            guard row.isHittable else { throw failure("Verified owned row is not hittable") }
            row.click()
            facts["selectionPerformed"] = true
        }
        let selected = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in row.isSelected }, object: nil)
        guard XCTWaiter.wait(for: [selected], timeout: 10) == .completed else {
            throw failure("Owned row selection was not confirmed; no posture action performed")
        }
        facts["ownedRowSelected"] = true
        facts["postureControlObservations"] = Set(controls.values).sorted().map { label -> [String: Any] in
            ["requestedLabel": label, "matches": exactButtons(label, in: hub).prefix(4).map(snapshot)]
        }
        if action != "observe", let label = controls[action] {
            let buttons = exactButtons(label, in: hub)
            guard row.isSelected, buttons.count == 1, let button = buttons.first,
                  button.isEnabled, button.isHittable else {
                facts["windowTree"] = String(hub.debugDescription.prefix(64000))
                throw failure("Documented control is unavailable or ambiguous: " + label)
            }
            facts["controlBefore"] = snapshot(button)
            button.click()
            facts["postureActionsPerformed"] = true
            guard row.exists, row.isSelected else { throw failure("Owned device selection changed during the action") }
            facts["controlAfter"] = snapshot(button)
        }
        facts["status"] = action == "observe" ? "owned-row-selected-controls-observed" : "requested-control-clicked"
        // This screenshot belongs to DeviceHub only; no desktop or other app.
        let image = XCTAttachment(screenshot: hub.screenshot())
        image.name = "devicehub-owned-process-window"
        image.lifetime = .keepAlways
        add(image)
    }

    private func exactButtons(_ title: String, in app: XCUIApplication) -> [XCUIElement] {
        app.buttons.matching(NSPredicate(format: "label ==[c] %@ OR title ==[c] %@ OR identifier ==[c] %@", title, title, title))
            .allElementsBoundByIndex
    }

    private func runningProcesses() -> [[String: Any]] {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).prefix(8).map(processFacts)
    }

    private func processFacts(_ process: NSRunningApplication) -> [String: Any] {
        ["pid": Int(process.processIdentifier), "bundleID": process.bundleIdentifier ?? "",
         "bundlePath": String((process.bundleURL?.path ?? "").prefix(1024)),
         "executablePath": String((process.executableURL?.path ?? "").prefix(1024)),
         "finishedLaunching": process.isFinishedLaunching, "terminated": process.isTerminated,
         "active": process.isActive]
    }

    private func isSelectedExecutable(_ process: NSRunningApplication, appURL: URL) -> Bool {
        // Both executables are present in the selected official DeviceHub
        // bundle: its CFBundleExecutable trampoline and its main UI binary.
        let executables = [Bundle(url: appURL)?.executableURL,
                           appURL.appendingPathComponent("Contents/MacOS/DeviceHub")]
            .compactMap { $0?.resolvingSymlinksInPath() }
        return process.processIdentifier > 0 && !process.isTerminated &&
            process.bundleIdentifier == bundleID && process.bundleURL?.resolvingSymlinksInPath() == appURL &&
            process.executableURL.map { executables.contains($0.resolvingSymlinksInPath()) } == true
    }

    private func validateOwnedReceipt(_ environment: [String: String], name: String, uuid: UUID) throws {
        guard let rawTemporary = environment["DEVICEHUB_QA_RUNNER_TEMP"],
              let rawEvidence = environment["DEVICEHUB_QA_EVIDENCE_DIR"],
              let attempt = environment["DEVICEHUB_QA_RUN_ATTEMPT"], !attempt.isEmpty,
              let source = environment["DEVICEHUB_QA_ARTIFACT_SOURCE"],
              source.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil,
              let target = environment["DEVICEHUB_QA_TARGET"], ["duo", "duo-27-1"].contains(target) else {
            throw failure("Owned discovery checkpoint directory is missing")
        }
        let temporary = URL(fileURLWithPath: rawTemporary).standardizedFileURL
        let evidence = URL(fileURLWithPath: rawEvidence).standardizedFileURL
        let expected = temporary.appendingPathComponent("agentsdock-ios-artifact-native-qa")
        let receiptURL = evidence.appendingPathComponent("owned-device.json")
        guard temporary.resolvingSymlinksInPath() == temporary,
              evidence == expected, evidence.resolvingSymlinksInPath() == evidence,
              receiptURL.resolvingSymlinksInPath() == receiptURL,
              let receipt = try JSONSerialization.jsonObject(with: Data(contentsOf: receiptURL)) as? [String: Any],
              receipt["schemaVersion"] as? Int == 1, ["devicehub-discovery", "duo-postures"].contains(receipt["suite"] as? String ?? ""), receipt["suite"] as? String == environment["DEVICEHUB_QA_SUITE"],
              receipt["name"] as? String == name, receipt["udid"] as? String == uuid.uuidString,
              receipt["runID"] as? String == environment["DEVICEHUB_QA_RUN_ID"],
              receipt["runAttempt"] as? String == attempt,
              receipt["infrastructureSource"] as? String == environment["DEVICEHUB_QA_SOURCE"],
              receipt["source"] as? String == source,
              receipt["target"] as? String == target else {
            throw failure("Owned discovery checkpoint provenance/path does not match")
        }
    }

    // The signed UI runner has read-only access to RUNNER_TEMP. XCTest owns
    // attachment persistence; stdout also survives interrupted result bundles.
    private func emitCheckpoint(_ name: String) {
        let keys = ["schemaVersion", "bundleID", "runID", "runAttempt", "source", "target", "suite",
                    "infrastructureSource", "ownedDeviceName", "ownedDeviceUUID",
                    "selectionPerformed", "postureActionsPerformed", "permissionChangesPerformed", "foldAcceptance",
                    "nativeAutomationAcceptance", "status", "processesBeforeActivation", "workspaceOpenCompleted",
                    "workspaceOpenProcess", "workspaceOpenError", "processesAfterWorkspaceOpen", "workspaceProcessReady",
                    "processBeforeXCTest", "applicationStateRaw", "processesAfterActivation", "windowsPresent",
                    "ownedUUIDObserved", "ownedRowSelected", "postureControlObservations", "verifiedHostPID", "requestedAction", "controlBefore", "controlAfter"]
        var checkpoint = facts.filter { keys.contains($0.key) }
        checkpoint["checkpoint"] = name
        guard let data = try? JSONSerialization.data(withJSONObject: checkpoint, options: [.sortedKeys]),
              data.count <= 128 * 1024 else { return }
        let attachment = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        var line = Data("AGENTSDOCK_DEVICEHUB_CHECKPOINT ".utf8)
        line.append(data)
        line.append(0x0A)
        FileHandle.standardOutput.write(line)
    }

    private func snapshot(_ element: XCUIElement) -> [String: Any] {
        let frame = element.frame
        var data: [String: Any] = ["typeRaw": element.elementType.rawValue,
            "identifier": String(element.identifier.prefix(256)), "label": String(element.label.prefix(256)),
            "selected": element.isSelected, "enabled": element.isEnabled, "hittable": element.isHittable,
            "frame": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]
                .mapValues { $0.isFinite ? Double($0) : 0 }]
        if let value = element.value as? String { data["value"] = String(value.prefix(256)) }
        return data
    }

    private func attachFacts(_ name: String) {
        guard !facts.isEmpty, let data = try? JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys, .prettyPrinted]) else { return }
        let attachment = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func failure(_ message: String) -> Error {
        NSError(domain: "DeviceHubDiscoveryQA", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
