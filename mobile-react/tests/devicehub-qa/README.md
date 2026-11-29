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
binary's PID before the XCTest runner resolves its active window. Discovery
requires a unique exact device name across the inventory and the sidebar.
It cross-checks the UUID-bearing row when available and confirms selection
before enabling a pose action.

The posture suite seeds two disposable offline chats and types an unsent
multiline draft. It requests Open, Partially Open, Rotate Left, Rotate Right
twice (back through portrait), and Closed. After each action it captures both
integrated displays and checks that the original app process is alive.
The iOS tests verify the exact draft after the first landscape rotation
and again after closing. Inspect the UI and display screenshots to identify
the rendered posture, keyboard placement and available panels. A control
click by itself only records the request.

Each state has its own XCTest result. The sandboxed Mac UI runner reads the
ownership receipt, adds scoped screenshots and JSON observations as XCTest
attachments, and emits bounded `AGENTSDOCK_DEVICEHUB_CHECKPOINT` records to
standard output. The host verifies their run, source, UUID and action.
No changes to the machine's accessibility permissions are required by the
workflow. If Apple denies automation, the suite reports the failure.
