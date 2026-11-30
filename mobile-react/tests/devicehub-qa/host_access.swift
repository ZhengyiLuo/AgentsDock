// Read-only capability probe for the disposable Actions session before running UI tests.
import AppKit
import ApplicationServices

enum ProbeError: Error { case environment, launch, identity, timeout }
let env = ProcessInfo.processInfo.environment
guard env["GITHUB_ACTIONS"] == "true", env["RUNNER_ENVIRONMENT"] == "github-hosted",
      env["GITHUB_EVENT_NAME"] == "workflow_dispatch", env["GITHUB_REPOSITORY"] == "ZhengyiLuo/AgentsDock",
      env["GITHUB_SHA"] == env["SOURCE_SHA"], env["SOURCE_SHA"]?.count == 40,
      env["DEVELOPER_DIR"] == "/Applications/Xcode_27.2.app/Contents/Developer" else { throw ProbeError.environment }
let app = URL(fileURLWithPath: env["DEVELOPER_DIR"]!).deletingLastPathComponent()
    .appendingPathComponent("Applications/DeviceHub.app")
guard Bundle(url: app)?.bundleIdentifier == "com.apple.dt.Devices" else { throw ProbeError.identity }
let path = app.appendingPathComponent("Contents/MacOS/DeviceHub").path
func shell(_ executable: String, _ arguments: [String]) throws -> String {
    let task = Process(), pipe = Pipe()
    task.executableURL = URL(fileURLWithPath: executable)
    task.arguments = arguments
    task.standardOutput = pipe
    try task.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    guard task.terminationStatus == 0 else { throw ProbeError.launch }
    return String(decoding: data, as: UTF8.self)
}
_ = try shell("/usr/bin/open", ["-a", app.path])
let deadline = Date().addingTimeInterval(45)
var verifiedPID: pid_t?
while Date() < deadline {
    let rows = try shell("/bin/ps", ["-A", "-o", "pid=,comm="]).split(separator: "\n")
    let matches = rows.compactMap { row -> pid_t? in
        let fields = row.split(maxSplits: 1, omittingEmptySubsequences: true, whereSeparator: { $0.isWhitespace })
        return fields.count == 2 && fields[1] == path ? pid_t(fields[0]) : nil
    }
    guard matches.count <= 1 else { throw ProbeError.identity }
    if let pid = matches.first { verifiedPID = pid; break }
    Thread.sleep(forTimeInterval: 0.5)
}
guard let pid = verifiedPID, pid > 0 else { throw ProbeError.timeout }
let appElement = AXUIElementCreateApplication(pid)
let trusted = AXIsProcessTrusted()
let windowDeadline = Date().addingTimeInterval(30)
var response = AXError.failure
var windowCount = 0
repeat {
    var value: CFTypeRef?
    response = AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &value)
    windowCount = (value as? [AXUIElement])?.count ?? 0
    if !trusted || windowCount > 0 || response == .apiDisabled { break }
    Thread.sleep(forTimeInterval: 1)
} while Date() < windowDeadline
let visible = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    as? [[String: Any]]
let layers = visible?.filter { $0[kCGWindowOwnerPID as String] as? Int == Int(pid) &&
                               $0[kCGWindowLayer as String] as? Int == 0 }.count
let evidence: [String: Any] = ["runID": env["GITHUB_RUN_ID"] ?? "", "source": env["GITHUB_SHA"] ?? "",
    "pid": Int(pid), "axTrusted": trusted, "axResult": response.rawValue,
    "axWindowCount": windowCount, "onScreenOwnedWindows": layers ?? -1]
let bytes = try JSONSerialization.data(withJSONObject: evidence, options: [.sortedKeys])
print("AGENTSDOCK_DEVICEHUB_HOST_ACCESS " + String(decoding: bytes, as: UTF8.self))
