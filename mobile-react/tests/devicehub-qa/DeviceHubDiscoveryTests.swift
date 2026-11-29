import AppKit
import Foundation
import XCTest

/// Discovery only, on the ephemeral hosted Mac. Selects only its uniquely
/// verified owned row; never changes postures or dismisses permissions.
final class DeviceHubDiscoveryTests: XCTestCase {
    private let bundleID = "com.apple.dt.Devices"
    private var facts: [String: Any] = [:]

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
        facts = ["schemaVersion": 1, "bundleID": bundleID, "runID": runID,
                 "infrastructureSource": source, "ownedDeviceName": name,
                 "ownedDeviceUUID": uuid.uuidString,
                 "selectionPerformed": false, "postureActionsPerformed": false,
                 "permissionChangesPerformed": false, "foldAcceptance": "pending",
                 "nativeAutomationAcceptance": "pending", "status": "before-activation"]
        defer { attachFacts("devicehub-discovery") }
        facts["processesBeforeActivation"] = runningProcesses()
        attachFacts("devicehub-before-activation")
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        guard running.count <= 1,
              running.allSatisfy({ $0.bundleURL?.resolvingSymlinksInPath() == appURL }) else {
            throw failure("DeviceHub process is ambiguous or belongs to another Xcode")
        }
        let hub = XCUIApplication(url: appURL)
        // Public XCTest activation respects native automation authorization.
        // It preserves an already-running DeviceHub; no relaunch/termination.
        hub.activate()
        facts["applicationStateRaw"] = hub.state.rawValue
        facts["processesAfterActivation"] = runningProcesses()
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
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).prefix(8).map { process in
            ["pid": Int(process.processIdentifier), "bundleID": process.bundleIdentifier ?? "",
             "bundlePath": process.bundleURL?.path ?? "", "executablePath": process.executableURL?.path ?? "",
             "finishedLaunching": process.isFinishedLaunching, "terminated": process.isTerminated,
             "active": process.isActive]
        }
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
