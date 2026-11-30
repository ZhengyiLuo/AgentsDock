"""Run the existing offline phone test and observe its exact installed app."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


BUNDLE = "com.zhengyiluo.ZenithDock"
RUNNER_BUNDLE = "local.agentsdock.duoqa.DuoInstalledAppTests.xctrunner"
CATEGORIES = ("KeyboardSceneDelegate", "UIPeripheralHost", "InputWindowController",
              "KeyboardSignposts", "KeyboardTrackingCoordinator", "KeyboardArbiterClientLog",
              "Window", "UIResponder", "AppLifecycle")
TOPICS = {"resign": r"resign", "first_responder": r"first.?responder", "blur": r"blur",
          "become": r"become", "end_editing": r"end.?editing", "dismiss": r"dismiss",
          "keyboard_hide": r"keyboard.{0,15}hid|hid.{0,15}keyboard", "focus": r"focus",
          "deactivate": r"deactivat", "remove_input": r"remove.{0,10}input", "detach": r"detach",
          "key_window": r"key window"}


def read_state(command):
    for attempt in range(2):
        try:
            return subprocess.run(command, capture_output=True, text=True, timeout=180)
        except subprocess.TimeoutExpired:
            if attempt:
                raise


def capture_logs(directory, udid, pid, start):
    categories = ",".join(f'"{key}"' for key in CATEGORIES)
    predicate = f'processID == {pid} AND subsystem BEGINSWITH "com.apple." AND category IN {{{categories}}}'
    response = read_state(
        ["xcrun", "simctl", "spawn", udid, "log", "show", "--style", "ndjson",
         "--info", "--debug", "--signpost", "--start", f"@{start}", "--predicate", predicate])
    counts = {}
    with (directory / "keyboard-system-events.jsonl").open("x") as out:
        for line in response.stdout.splitlines():
            if not line.startswith("{"):
                continue
            row = json.loads(line)
            category = row.get("category", "")
            counts[category] = counts.get(category, 0) + 1
            template = row.get("formatString", "")
            classification = template + " " + row.get("eventMessage", "")
            topics = [key for key, pattern in TOPICS.items() if re.search(pattern, classification, re.I)]
            if not topics:
                continue
            # Only Apple's static format string and a bounded set of matched
            # topic names. Interpolated messages can include user input.
            print(json.dumps({"timestamp": row.get("timestamp"), "category": category,
                              "template": template[:400], "topics": topics}), file=out)
    return {"exit": response.returncode, "categoryCounts": counts}


def await_focused_draft(udid, source, test):
    deadline = time.monotonic() + 520
    caches = None
    while time.monotonic() < deadline:
        if test.poll() is not None:
            raise RuntimeError("XCTest ended before it prepared the draft")
        if caches is None:
            response = read_state(["xcrun", "simctl", "get_app_container", udid, RUNNER_BUNDLE, "data"])
            if response.returncode == 0:
                data = Path(response.stdout.strip()).resolve(strict=True)
                assert f"/Devices/{udid}/data/Containers/Data/Application/" in str(data)
                caches = data / "Library/Caches"
                assert caches.resolve() == caches
        if caches:
            ready = caches / "agentsdock-rotation-ready"
            if ready.exists():
                assert not ready.is_symlink() and ready.read_text() == source
                return caches / "agentsdock-rotation-armed"
        time.sleep(1)
    raise RuntimeError("No exact owned runner draft-ready marker")


def run():
    directory, udid, expected_hash = sys.argv[1:4]
    directory = Path(directory).resolve(strict=True)
    owned = json.loads((directory / "owned-device.json").read_text())
    assert (owned["udid"], owned["target"], owned["suite"]) == (udid, "phone", "offline-chat")
    assert owned["runID"] == os.environ["GITHUB_RUN_ID"] and owned["source"] == os.environ["ARTIFACT_SOURCE_SHA"]
    assert (directory / "offline-chat-fixture.json").is_file()
    assert "-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/testOfflineChatSidebarDraftAndResizing" in sys.argv[4:]
    container = read_state(["xcrun", "simctl", "get_app_container", udid, BUNDLE, "app"])
    container.check_returncode()
    binary = (Path(container.stdout.strip()) / "AgentsDock").resolve(strict=True)
    assert f"/Devices/{udid}/data/Containers/Bundle/Application/" in str(binary)
    assert hashlib.sha256(binary.read_bytes()).hexdigest() == expected_hash
    start = int(time.time())
    summary = {"target": "phone", "installedExecutableSHA256": expected_hash}
    observer = None
    pid = None
    test = None
    try:
        test = subprocess.Popen(["xcodebuild", *sys.argv[4:]])
        ack = await_focused_draft(udid, owned["source"], test)
        summary["unobservedDraftReadyEpoch"] = time.time()
        for _ in range(20):
            probe = read_state(["xcrun", "simctl", "spawn", udid, "launchctl", "list"])
            service = re.search(r"^\s*([1-9]\d*)\s+\S+\s+UIKitApplication:" + re.escape(BUNDLE) + r"\[",
                                probe.stdout, flags=re.M)
            if service:
                candidate = int(service.group(1))
                process = read_state(["ps", "-ww", "-p", str(candidate), "-o", "comm="])
                if process.returncode == 0 and Path(process.stdout.strip()).resolve() == binary:
                    pid = candidate
                    summary["pid"] = pid
                    break
            time.sleep(1)
        if pid:
            module = Path(__file__).with_name("ios_keyboard_lldb.py").resolve()
            env = dict(os.environ, QA_KEYBOARD_DIRECTORY=str(directory), QA_KEYBOARD_BINARY=str(binary),
                       QA_KEYBOARD_PID=str(pid))
            observer = subprocess.Popen(
                ["xcrun", "lldb", "--batch", "--no-lldbinit", "-o", f'command script import "{module}"',
                 "-o", "script ios_keyboard_lldb.run(lldb.debugger)"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
            stack_file = directory / "keyboard-responder-stacks.jsonl"
            deadline = time.monotonic() + 240
            while observer.poll() is None and time.monotonic() < deadline:
                if stack_file.exists() and '"event": "armed"' in stack_file.read_text():
                    summary["armedAfterDraftEpoch"] = time.time()
                    with ack.open("x") as out:
                        out.write(owned["source"])
                    break
                time.sleep(1)
        if "armedAfterDraftEpoch" not in summary:
            raise RuntimeError("The responder observer could not arm on the exact focused app")
        result = test.wait(timeout=600)
    finally:
        (directory / "keyboard-trace-finished").touch()
        if observer is not None:
            try:
                summary["observerExit"] = observer.wait(timeout=12)
            except subprocess.TimeoutExpired:
                observer.terminate()
                summary["observerExit"] = "timed_out_detaching"
        if test is not None and test.poll() is None:
            test.terminate()
        if pid:
            try:
                summary["systemLog"] = capture_logs(directory, udid, pid, start)
            except (OSError, subprocess.SubprocessError, ValueError) as exc:
                summary["systemLogError"] = type(exc).__name__
        (directory / "keyboard-trace-summary.json").write_text(json.dumps(summary, indent=2))
    return result


if __name__ == "__main__":
    sys.exit(run())
