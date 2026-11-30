"""Stock LLDB observer for an already verified, synthetic-only Simulator app."""
import json
import os
import time
from pathlib import Path

import lldb


BREAKPOINTS = [
    "-[UITextView becomeFirstResponder]", "-[UITextView resignFirstResponder]",
    "-[UIResponder resignFirstResponder]", "-[UIView endEditing:]",
    "-[RCTTextInputComponentView blur]", "-[RCTTextInputComponentView prepareForRecycle]",
    "-[RCTTextInputComponentView didMoveToWindow]", "-[RCTTextInputComponentView textInputDidEndEditing]",
]


def run(debugger):
    directory = Path(os.environ["QA_KEYBOARD_DIRECTORY"])
    with (directory / "keyboard-responder-stacks.jsonl").open("x") as record:
        def emit(kind, **fields):
            print(json.dumps({"event": kind, "wallTime": time.time(), **fields}), file=record, flush=True)

        target = debugger.CreateTarget(os.environ["QA_KEYBOARD_BINARY"])
        error = lldb.SBError()
        listener = lldb.SBListener("OwnedOfflineKeyboardObserver")
        process = target.AttachToProcessWithID(listener, int(os.environ["QA_KEYBOARD_PID"]), error)
        if not error.Success() or not process.IsValid():
            emit("attach_failed", code=error.GetError(), reason=(error.GetCString() or "")[:300])
            return
        try:
            points = {target.BreakpointCreateByName(name).GetID(): name for name in BREAKPOINTS}
            emit("attached", pid=process.GetProcessID(),
                 locations={name: target.FindBreakpointByID(key).GetNumLocations() for key, name in points.items()})
            debugger.SetAsync(True)
            resumed = process.Continue()
            if not resumed.Success():
                emit("resume_failed", code=resumed.GetError())
                return
            emit("armed")
            counts = {}
            receiver_ids = {}
            deadline = time.monotonic() + 600
            while time.monotonic() < deadline and not (directory / "keyboard-trace-finished").exists():
                event = lldb.SBEvent()
                if not listener.WaitForEvent(1, event):
                    continue
                state = lldb.SBProcess.GetStateFromEvent(event)
                if state in (lldb.eStateExited, lldb.eStateDetached, lldb.eStateCrashed):
                    emit("process_ended", state=state)
                    break
                if state != lldb.eStateStopped or process.GetState() != lldb.eStateStopped:
                    continue
                for thread in process:
                    if thread.GetStopReason() != lldb.eStopReasonBreakpoint:
                        continue
                    key = thread.GetStopReasonDataAtIndex(0)
                    if key not in points:
                        continue
                    counts[key] = counts.get(key, 0) + 1
                    # Only symbol names and image basenames. Do not evaluate
                    # expressions, inspect arguments or emit formatters/values.
                    frames = []
                    for i in range(min(thread.GetNumFrames(), 45)):
                        frame = thread.GetFrameAtIndex(i)
                        frames.append({"image": frame.GetModule().GetFileSpec().GetFilename(),
                                       "symbol": frame.GetFunctionName() or frame.GetDisplayFunctionName()})
                    # arm64's Objective-C receiver register is used only to
                    # correlate instance identity; never read object contents.
                    receiver = thread.GetFrameAtIndex(0).FindRegister("x0").GetValueAsUnsigned()
                    ordinal = receiver_ids.setdefault(receiver, len(receiver_ids) + 1) if receiver else None
                    emit("breakpoint", name=points[key], receiverOrdinal=ordinal, frames=frames)
                    if counts[key] >= 100:
                        target.FindBreakpointByID(key).SetEnabled(False)
                process.Continue()
        finally:
            if process.IsValid() and process.GetState() not in (lldb.eStateDetached, lldb.eStateExited):
                process.Detach()
            emit("observer_finished")
