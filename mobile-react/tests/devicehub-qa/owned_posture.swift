// Operate the documented controls in the verified Device Hub's accessibility tree.
import ApplicationServices
import Foundation

struct AXFailure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}
let environment = ProcessInfo.processInfo.environment
func required(_ key: String) throws -> String {
    guard let result = environment[key], !result.isEmpty else { throw AXFailure("Missing " + key) }
    return result
}
func get(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
    return value
}
let attributes = [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute,
                  kAXIdentifierAttribute, kAXValueAttribute, kAXChildrenAttribute]
var index = [AXUIElement: [String: Any]]()
func properties(_ element: AXUIElement) -> [String: Any] {
    if let saved = index[element] { return saved }
    var values: CFArray?
    let result = AXUIElementCopyMultipleAttributeValues(element, attributes as CFArray, [], &values)
    guard result == .success, let items = values as? [Any], items.count == attributes.count else { return [:] }
    let fields = Dictionary(uniqueKeysWithValues: zip(attributes, items))
    index[element] = fields
    return fields
}
func string(_ element: AXUIElement, _ attribute: String) -> String { properties(element)[attribute] as? String ?? "" }
func labels(_ element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXIdentifierAttribute, kAXValueAttribute]
        .map { string(element, $0) }.filter { !$0.isEmpty }
}
func matches(_ element: AXUIElement, _ label: String) -> Bool {
    labels(element).contains { $0.caseInsensitiveCompare(label) == .orderedSame }
}
func role(_ element: AXUIElement) -> String { string(element, kAXRoleAttribute) }
func children(_ element: AXUIElement) -> [AXUIElement] { properties(element)[kAXChildrenAttribute] as? [AXUIElement] ?? [] }
func tree(_ roots: [AXUIElement]) -> [AXUIElement] {
    var queue = roots, offset = 0
    var visited = Set<AXUIElement>()
    while offset < queue.count && queue.count <= 3000 {
        let item = queue[offset]; offset += 1
        if visited.insert(item).inserted { queue.append(contentsOf: children(item)) }
    }
    return Array(visited)
}
func snapshot(_ element: AXUIElement) -> [String: Any] {
    ["role": role(element), "labels": labels(element).map { String($0.prefix(220)) },
     "selected": get(element, kAXSelectedAttribute) as? Bool ?? false,
     "enabled": get(element, kAXEnabledAttribute) as? Bool ?? true]
}
let buttonRoles = Set([kAXButtonRole, kAXRadioButtonRole, kAXCheckBoxRole, kAXPopUpButtonRole, kAXMenuButtonRole])
func buttons(_ nodes: [AXUIElement], _ label: String) -> [AXUIElement] {
    nodes.filter { buttonRoles.contains(role($0)) && matches($0, label) }
}
func press(_ element: AXUIElement) throws {
    guard get(element, kAXEnabledAttribute) as? Bool != false else { throw AXFailure("Control disabled") }
    let result = AXUIElementPerformAction(element, kAXPressAction as CFString)
    guard result == .success else { throw AXFailure("AXPress returned " + String(result.rawValue)) }
}
func selected(_ row: AXUIElement) -> Bool { get(row, kAXSelectedAttribute) as? Bool == true }
func select(_ row: AXUIElement) throws {
    if selected(row) { return }
    if AXUIElementSetAttributeValue(row, kAXSelectedAttribute as CFString, kCFBooleanTrue) != .success {
        var current: AXUIElement? = row
        for _ in 0..<5 {
            guard let element = current else { break }
            if [kAXOutlineRole, kAXTableRole].contains(role(element)),
               AXUIElementSetAttributeValue(element, kAXSelectedRowsAttribute as CFString, [row] as CFArray) == .success { break }
            guard let parent = get(element, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
            current = (parent as! AXUIElement)
        }
    }
    if !selected(row) { try press(row) }
    let end = Date().addingTimeInterval(4)
    while !selected(row) && Date() < end { Thread.sleep(forTimeInterval: 0.2) }
    guard selected(row) else { throw AXFailure("Owned row selection could not be confirmed") }
}
func ownedRows(_ nodes: [AXUIElement], name: String, uuid: String) -> [AXUIElement] {
    let rowID = "tablerow.device." + uuid.lowercased()
    return nodes.filter { row in
        guard role(row) == kAXRowRole else { return false }
        let contents = tree([row])
        let identifiers = Set(contents.map { string($0, kAXIdentifierAttribute).lowercased() }
            .filter { $0.hasPrefix("tablerow.device.") })
        return identifiers == [rowID] && contents.contains { labels($0).contains(name) }
    }
}

var facts: [String: Any] = [:]
func perform(_ action: String) throws {
    guard try required("GITHUB_ACTIONS") == "true", try required("RUNNER_ENVIRONMENT") == "github-hosted",
          try required("GITHUB_REPOSITORY") == "ZhengyiLuo/AgentsDock", try required("GITHUB_EVENT_NAME") == "workflow_dispatch",
          try required("DEVICEHUB_QA_SUITE") == "duo-postures", try required("GITHUB_SHA") == required("DEVICEHUB_QA_SOURCE")
    else { throw AXFailure("Missing hosted posture configuration") }
    let name = try required("DEVICEHUB_QA_DEVICE_NAME"), uuid = try required("DEVICEHUB_QA_DEVICE_UUID")
    let runID = try required("GITHUB_RUN_ID")
    let controls = ["open": "Open", "partial": "Partially Open", "closed": "Closed",
                    "rotate-left": "Rotate Left", "rotate-right": "Rotate Right"]
    guard name.hasSuffix("-" + runID + "-" + (try required("GITHUB_RUN_ATTEMPT"))), UUID(uuidString: uuid) != nil,
          action == "observe" || controls[action] != nil, AXIsProcessTrusted(),
          let pid = pid_t(try required("DEVICEHUB_QA_VERIFIED_PID")), pid > 0 else { throw AXFailure("Unavailable verified target or accessibility") }
    let expected = try required("DEVICEHUB_QA_APP") + "/Contents/MacOS/DeviceHub"
    var buffer = [CChar](repeating: 0, count: 4096)
    guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0, String(cString: buffer) == expected else {
        throw AXFailure("Device Hub PID no longer belongs to its verified executable")
    }
    let app = AXUIElementCreateApplication(pid)
    func windows() -> [AXUIElement] { get(app, kAXWindowsAttribute) as? [AXUIElement] ?? [] }
    func nodes() -> [AXUIElement] { index.removeAll(keepingCapacity: true); return tree(windows()) }
    facts = ["runID": runID, "source": try required("DEVICEHUB_QA_ARTIFACT_SOURCE"),
             "infrastructureSource": try required("DEVICEHUB_QA_SOURCE"), "ownedDeviceUUID": uuid,
             "verifiedHostPID": Int(pid), "requestedAction": action, "postureActionsPerformed": false]
    if let appPID = pid_t(try required("DEVICEHUB_QA_APP_PID")), appPID > 0 {
        var pathBytes = [CChar](repeating: 0, count: 4096)
        let readable = proc_pidpath(appPID, &pathBytes, UInt32(pathBytes.count)) > 0
        let path = String(cString: pathBytes)
        facts["sameCandidateProcess"] = readable && path.contains("/Devices/" + uuid + "/data/Containers/Bundle/Application/") && path.hasSuffix("/AgentsDock.app/AgentsDock")
        facts["candidatePID"] = Int(appPID)
    }
    let visible = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    let ids = visible?.filter { $0[kCGWindowOwnerPID as String] as? Int == Int(pid) && $0[kCGWindowLayer as String] as? Int == 0 }
        .compactMap { $0[kCGWindowNumber as String] as? Int } ?? []
    if ids.count == 1 && CGPreflightScreenCaptureAccess() { facts["hostWindowID"] = ids[0] }
    var current = nodes()
    var rows = ownedRows(current, name: name, uuid: uuid)
    var didExpand = false
    let sidebarDeadline = Date().addingTimeInterval(30)
    while rows.isEmpty && Date() < sidebarDeadline {
        let expand = buttons(current, "Expand to view all controls")
        if !didExpand && expand.count == 1 { try press(expand[0]); didExpand = true }
        Thread.sleep(forTimeInterval: 1)
        current = nodes()
        rows = ownedRows(current, name: name, uuid: uuid)
    }
    func diagnostics(_ nodes: [AXUIElement]) {
        facts["visibleWindows"] = windows().map(snapshot)
        facts["availableControls"] = nodes.filter { buttonRoles.contains(role($0)) }.prefix(120).map(snapshot)
        facts["sidebarLabels"] = nodes.filter { role($0) == kAXRowRole }.prefix(50).map { tree([$0]).flatMap(labels).prefix(18).map { String($0.prefix(150)) } }
    }
    guard rows.count == 1 else { diagnostics(current); throw AXFailure("Unique owned sidebar row not found") }
    try select(rows[0])
    facts["ownedRowSelected"] = true
    facts["verifiedOwnedRow"] = tree([rows[0]]).flatMap(labels)
    let controlDeadline = Date().addingTimeInterval(15)
    repeat {
        current = nodes()
        if controls.values.contains(where: { !buttons(current, $0).isEmpty }) || Date() >= controlDeadline { break }
        Thread.sleep(forTimeInterval: 0.5)
    } while true
    facts["postureControlObservations"] = controls.values.sorted().map { ["label": $0, "matches": buttons(current, $0).map(snapshot)] }
    if action == "observe" { diagnostics(current) }
    if let title = controls[action] {
        let owned = ownedRows(current, name: name, uuid: uuid)
        var candidates = buttons(current, title)
        // Apple also exposes rotations in Controls, including Rotate Right on
        // devices whose bezel displays only one rotate button at a time.
        if candidates.isEmpty && ["rotate-left", "rotate-right"].contains(action) && owned.count == 1 && selected(owned[0]) {
            if let ref = get(app, kAXMenuBarAttribute), CFGetTypeID(ref) == AXUIElementGetTypeID() {
                let menus = children(ref as! AXUIElement).filter { role($0) == kAXMenuBarItemRole && matches($0, "Controls") }
                if menus.count == 1 {
                    try press(menus[0]); index.removeAll(keepingCapacity: true)
                    candidates = tree([menus[0]]).filter { role($0) == kAXMenuItemRole && matches($0, title) }
                    facts["controlLocation"] = "Controls menu"
                }
            }
        }
        guard owned.count == 1, selected(owned[0]), candidates.count == 1 else {
            diagnostics(current)
            throw AXFailure("Missing selected target or unique documented " + title + " control")
        }
        facts["controlBefore"] = snapshot(candidates[0])
        try press(candidates[0])
        facts["postureActionsPerformed"] = true
        Thread.sleep(forTimeInterval: 1.2)
        let after = nodes(), selectedRows = ownedRows(after, name: name, uuid: uuid)
        guard selectedRows.count == 1 && selected(selectedRows[0]) else { throw AXFailure("Owned selection changed following action") }
        facts["ownedRowAfterAction"] = tree([selectedRows[0]]).flatMap(labels)
        facts["controlAfter"] = buttons(after, title).map(snapshot)
    }
    facts["status"] = action == "observe" ? "owned-row-selected-controls-observed" : "requested-control-clicked"
}
while let action = readLine() {
    facts = [:]
    do { try perform(action) } catch { facts["status"] = "failed"; facts["error"] = String(describing: error).prefix(600).description }
    var json = try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
    json.append(0x0a)
    FileHandle.standardOutput.write(json)
}
