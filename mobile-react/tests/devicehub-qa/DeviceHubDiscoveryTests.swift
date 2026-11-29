import AppKit
import Foundation
import XCTest

/// Discovery only, on the ephemeral hosted Mac. Selects only its uniquely
/// verified owned row; never changes postures or dismisses permissions.
final class DeviceHubDiscoveryTests: XCTestCase {
    private let bundleID = "com.apple.dt.Devices"
    private var facts: [String: Any] = [:]
    private var evidenceDirectory: URL?

    func testDiscoverOwnedDevice() throws {
        continueAfterFailure = false
        executionTimeAllowance = 90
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
        try validateEvidenceDirectory(environment, name: name, uuid: uuid)
        facts = ["schemaVersion": 1, "bundleID": bundleID, "runID": runID,
                 "runAttempt": environment["DEVICEHUB_QA_RUN_ATTEMPT"] ?? "",
                 "source": environment["DEVICEHUB_QA_ARTIFACT_SOURCE"] ?? "",
                 "target": environment["DEVICEHUB_QA_TARGET"] ?? "", "suite": "devicehub-discovery",
                 "infrastructureSource": source, "ownedDeviceName": name,
                 "ownedDeviceUUID": uuid.uuidString,
                 "selectionPerformed": false, "postureActionsPerformed": false,
                 "permissionChangesPerformed": false, "foldAcceptance": "pending",
                 "nativeAutomationAcceptance": "pending", "status": "before-activation"]
        defer {
            do { try persistCheckpoint("devicehub-native-final") }
            catch { XCTFail("Could not preserve the owned DeviceHub final checkpoint") }
            attachFacts("devicehub-discovery")
        }
        facts["processesBeforeActivation"] = runningProcesses()
        try persistCheckpoint("devicehub-native-before-open")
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
        facts["workspaceOpenError"] = launchError.map { ["domain": $0.domain, "code": $0.code,
            "description": String($0.localizedDescription.prefix(1000))] as [String: Any] } ?? [:]
        facts["processesAfterWorkspaceOpen"] = runningProcesses()
        facts["status"] = "workspace-open-result"
        try persistCheckpoint("devicehub-native-open-result")
        guard openCompleted, launchError == nil, let actual,
              isSelectedExecutable(actual, appURL: appURL) else {
            throw failure("Workspace did not produce a live selected-Xcode DeviceHub process; inspect durable checkpoint")
        }
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            actual.isFinishedLaunching && !actual.isTerminated
        }, object: nil)
        let finished = XCTWaiter.wait(for: [ready], timeout: 15) == .completed
        facts["workspaceProcessReady"] = finished
        facts["processBeforeXCTest"] = processFacts(actual)
        try persistCheckpoint("devicehub-native-before-xctest")
        guard finished, isSelectedExecutable(actual, appURL: appURL) else {
            throw failure("Selected DeviceHub did not finish launching with its verified process identity")
        }
        let hub = XCUIApplication(url: appURL)
        // Public XCTest activation respects native automation authorization.
        // It preserves an already-running DeviceHub; no relaunch/termination.
        hub.activate()
        facts["applicationStateRaw"] = hub.state.rawValue
        facts["processesAfterActivation"] = runningProcesses()
        try persistCheckpoint("devicehub-native-after-xctest")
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
        let deadline = Date().addingTimeInterval(15)
        var nodes: [[String: Any]] = []
        var matches: [[String: Any]] = []
        let rowID = "TableRow.Device." + uuid.uuidString
        let elements = hub.descendants(matching: .any).allElementsBoundByIndex
        for element in elements.prefix(350) {
            if Date() >= deadline { break }
            var node = snapshot(element)
            let identifier = element.identifier
            let exactUUID = identifier.caseInsensitiveCompare(rowID) == .orderedSame ||
                identifier.caseInsensitiveCompare(uuid.uuidString) == .orderedSame ||
                element.label.caseInsensitiveCompare(uuid.uuidString) == .orderedSame
            let exactName = element.label == name || identifier == name || element.value as? String == name
            if exactUUID || exactName {
                node["matchedBy"] = exactUUID ? "uuid" : "name"
                matches.append(node)
            }
            nodes.append(node)
        }
        facts["nodes"] = nodes
        facts["truncated"] = nodes.count < elements.count
        facts["ownedMatches"] = matches
        facts["ownedUUIDObserved"] = matches.contains { $0["matchedBy"] as? String == "uuid" }
        facts["status"] = matches.isEmpty ? "owned-device-not-observed" : "owned-device-observed"
        facts["nativeAutomationAcceptance"] = "discovery-only"
        // Root authorizes selecting this disposable device only when BOTH its
        // UUID-bearing row identifier and owned name agree, with no ambiguity.
        let exactRows = hub.descendants(matching: .tableRow)
            .matching(NSPredicate(format: "identifier ==[c] %@", rowID)).allElementsBoundByIndex
        guard exactRows.count == 1, let row = exactRows.first else {
            throw failure("A unique UUID-bearing owned device row was not observed; no selection performed")
        }
        let matchingNames = row.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@ OR value == %@ OR identifier == %@", name, name, name))
        guard row.label == name || row.value as? String == name || matchingNames.count > 0 else {
            throw failure("The UUID-bearing row does not contain the exact owned name; no selection performed")
        }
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
        let afterDeadline = Date().addingTimeInterval(15)
        var after: [[String: Any]] = []
        for element in hub.descendants(matching: .any).allElementsBoundByIndex.prefix(350) {
            if Date() >= afterDeadline { break }
            after.append(snapshot(element))
        }
        facts["nodesAfterOwnedSelection"] = after
        facts["postureControlObservations"] = ["Closed", "Partially Open", "Open"].map { label -> [String: Any] in
            let controls = hub.descendants(matching: .any)
                .matching(NSPredicate(format: "label == %@ OR identifier == %@", label, label))
                .allElementsBoundByIndex
            return ["requestedLabel": label, "matches": controls.prefix(8).map(snapshot),
                    "actionsPerformed": false]
        }
        facts["status"] = "owned-row-selected-controls-observed"
        // This screenshot belongs to DeviceHub only; no desktop or other app.
        let image = XCTAttachment(screenshot: hub.screenshot())
        image.name = "devicehub-owned-process-window"
        image.lifetime = .keepAlways
        add(image)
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

    private func validateEvidenceDirectory(_ environment: [String: String], name: String, uuid: UUID) throws {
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
              receipt["schemaVersion"] as? Int == 1, receipt["suite"] as? String == "devicehub-discovery",
              receipt["name"] as? String == name, receipt["udid"] as? String == uuid.uuidString,
              receipt["runID"] as? String == environment["DEVICEHUB_QA_RUN_ID"],
              receipt["runAttempt"] as? String == attempt,
              receipt["infrastructureSource"] as? String == environment["DEVICEHUB_QA_SOURCE"],
              receipt["source"] as? String == source,
              receipt["target"] as? String == target else {
            throw failure("Owned discovery checkpoint provenance/path does not match")
        }
        evidenceDirectory = evidence
    }

    private func persistCheckpoint(_ name: String) throws {
        let names = ["devicehub-native-before-open", "devicehub-native-open-result", "devicehub-native-before-xctest",
                     "devicehub-native-after-xctest", "devicehub-native-final"]
        guard names.contains(name), let evidenceDirectory,
              evidenceDirectory.resolvingSymlinksInPath() == evidenceDirectory else {
            throw failure("Unowned diagnostic destination")
        }
        // Fixed authored metadata only. Full UI trees stay in the XCTest
        // attachment; no process environments, arguments, or arbitrary error
        // userInfo dictionaries enter these independently uploaded checkpoints.
        let keys = ["schemaVersion", "bundleID", "runID", "runAttempt", "source", "target", "suite",
                    "infrastructureSource", "ownedDeviceName", "ownedDeviceUUID",
                    "selectionPerformed", "postureActionsPerformed", "permissionChangesPerformed", "foldAcceptance",
                    "nativeAutomationAcceptance", "status", "processesBeforeActivation", "workspaceOpenCompleted",
                    "workspaceOpenProcess", "workspaceOpenError", "processesAfterWorkspaceOpen", "workspaceProcessReady",
                    "processBeforeXCTest", "applicationStateRaw", "processesAfterActivation", "windowsPresent",
                    "ownedUUIDObserved", "ownedRowSelected", "postureControlObservations"]
        let checkpoint = facts.filter { keys.contains($0.key) }
        let data = try JSONSerialization.data(withJSONObject: checkpoint, options: [.sortedKeys, .prettyPrinted])
        try data.write(to: evidenceDirectory.appendingPathComponent(name + ".json"), options: .withoutOverwriting)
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
