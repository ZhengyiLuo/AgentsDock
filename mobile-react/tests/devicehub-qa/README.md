# Hosted iPhone Duo posture tests

Use the unsigned iOS artifact workflow with an explicit source, build run,
and Duo device target. The `devicehub-discovery` suite only opens Device Hub
and observes its controls. The `duo-postures` suite also operates the
[Apple-documented pose and rotation buttons](https://developer.apple.com/documentation/xcode/interacting-with-your-app-in-device-hub).

The orchestrator creates a disposable simulator, verifies the packaged app,
and validates the selected Xcode and the live simulator name, UUID, runtime,
and model. It opens the selected Device Hub and waits for the exact executable
to appear after its trampoline. On the hosted Mac, LaunchServices may expose
a startup proxy with PID -1. The host independently checks the selected
binary's PID before accessing its windows. The posture suite uses the public
Accessibility API with the host's existing authorization. The separate
macOS XCTest discovery suite remains available for comparison. Discovery
requires a unique exact device name across the inventory and the sidebar.
It cross-checks the UUID-bearing row when available and confirms selection
before enabling a pose action.

The posture suite seeds two disposable offline chats and types an unsent
multiline draft before opening Device Hub. One control process then revalidates
the selected UUID-bearing sidebar row before every action. It requests Open, Partially Open, Rotate Right, Rotate Left
twice (back through portrait), and Closed. After each action it captures both
integrated displays and checks that the original app process is alive.
The iOS tests verify the exact draft after closing. Intermediate screenshots
retain the visible state on both built-in displays. Inspect the UI and display screenshots to identify
the rendered posture, keyboard placement and available panels. A control
click by itself only records the request.

The posture run records each accessibility action, both simulator displays,
and the scoped Device Hub window when screen capture is authorized. Rotation
can use the documented Controls menu as well as the bezel. A failed native
draft assertion leaves the run failed and preserves subsequent pose captures
while the same app process remains live. The standalone host access suite
reads the verified Device Hub window count without starting a simulator.
