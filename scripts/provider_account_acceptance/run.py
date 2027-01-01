"""Offscreen macOS Electron and isolated AgentsServer acceptance for named accounts.

Run after building electron/out. The driver requires websockets>=15. Point
--server-python at a Python environment with the AgentsServer dependencies.
Custom mode runs the installed Codex CLI against two local Responses fixtures.
Legacy mode checks the UI against a simulated pre-account server contract.
"""

import argparse
import base64
import json
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from websockets.sync.client import connect

here = Path(__file__).resolve().parent
repo = here.parents[1]
arg = argparse.ArgumentParser()
arg.add_argument("--main", type=Path, default=repo / "electron/out/main/index.js")
arg.add_argument("--mode", choices=["custom", "legacy"], default="custom")
arg.add_argument("--server-python", default=sys.executable)
arg.add_argument("--codex", default=shutil.which("codex"))
arg.add_argument(
    "--electron",
    type=Path,
    default=repo
    / "electron/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
)
arg.add_argument(
    "--output", type=Path, default=repo / "build/provider-account-acceptance"
)
args = arg.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
root = Path(tempfile.mkdtemp(prefix=args.mode + "-", dir=args.output.resolve()))
if not args.codex and args.mode == "custom":
    arg.error("Custom mode requires an installed Codex CLI.")
assert args.main.is_file() and args.electron.is_file(), (
    "Build the Electron client and install dependencies first."
)
print("Acceptance directory", root, flush=True)
for name in ["home", "state", "config", "workspace", "profile", "app", "tmp"]:
    (root / name).mkdir(mode=0o700)
compilation = args.main.resolve()
shutil.copyfile(here / "bootstrap.cjs", root / "app/bootstrap.cjs")
(root / "app/package.json").write_text(
    json.dumps(
        {"name": "connection-acceptance", "version": "0.0.0", "main": "bootstrap.cjs"}
    )
)


def freeport():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


port = freeport()
debug = freeport()
url = f"http://127.0.0.1:{port}"
token = secrets.token_urlsafe(32)
env = {
    "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
    "LANG": "en_US.UTF-8",
    "HOME": str(root / "home"),
    "TMPDIR": str(root / "tmp"),
    "QA_ROOT": str(root),
    "QA_SERVER": str(repo / "server"),
    "AGENTSDOCK_AGENT_CWD": str(root / "workspace"),
    "AGENTSDOCK_STATE_DIR": str(root / "state"),
    "AGENTS_SERVER_CONFIG_DIR": str(root / "config"),
    "CODEX_HOME": str(root / "home/codex"),
    "CLAUDE_CONFIG_DIR": str(root / "home/claude"),
    "AGENTSDOCK_DISABLE_ANALYTICS": "1",
    "AGENTSDOCK_AUTO_TITLES": "0",
    "AGENTSDOCK_DISABLE_LOCAL_SERVER_DISCOVERY": "1",
    "AGENTSDOCK_TEAM_HUB_MODE": "disabled",
    "CODEX_BIN": "/usr/bin/false",
    "CLAUDE_BIN": "/usr/bin/false",
    "GEMINI_BIN": "/usr/bin/false",
    "OPENCODE_BIN": "/usr/bin/false",
    "CURSOR_BIN": "/usr/bin/false",
    "PYTHONDONTWRITEBYTECODE": "1",
}
if args.mode == "legacy":
    env["QA_LEGACY"] = "1"
env.update(
    AGENTSDOCK_AGENT_PORT=str(port),
    CODEX_BIN=args.codex or "/usr/bin/false",
    AGENTS_SERVER_ADMIN_DIR=str(root / "admin"),
    XDG_CONFIG_HOME=str(root / "config"),
    XDG_DATA_HOME=str(root / "state"),
)
Path(env["CODEX_HOME"]).mkdir(parents=True, exist_ok=True)
(Path(env["CODEX_HOME"]) / "config.toml").write_text(
    'cli_auth_credentials_store = "file"\n'
)


def get(address, headers=None):
    with urllib.request.urlopen(
        urllib.request.Request(address, headers=headers or {}), timeout=4
    ) as response:
        return json.load(response)


def wait(description, action, seconds=10):
    deadline = time.monotonic() + seconds
    err = None
    while time.monotonic() < deadline:
        try:
            result = action()
            if result:
                return result
        except Exception as problem:
            err = problem
        time.sleep(0.15)
    raise TimeoutError(f"{description} ({err})")


def stop(proc):
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


server = app = ws = None
receipt = {
    "passed": False,
    "mode": args.mode,
    "surface": "Offscreen Electron and authenticated loopback AgentsServer",
    "compiled_main": str(compilation),
}
serial = 0


def call(method, **params):
    global serial
    serial += 1
    ws.send(json.dumps({"method": method, "params": params, "id": serial}))
    while True:
        result = json.loads(ws.recv(timeout=8))
        if result.get("id") == serial:
            assert "error" not in result, result.get("error")
            return result.get("result", {})


def js(expression):
    result = call(
        "Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=True
    )
    assert "exceptionDetails" not in result, result.get("exceptionDetails")
    return result.get("result", {}).get("value")


def click(expression):
    point = wait(
        "visible, hittable UI control",
        lambda: js(
            "(()=>{const e="
            + expression
            + ';if(!e)return null;e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()'
        ),
    )
    for kind in ("mousePressed", "mouseReleased"):
        call(
            "Input.dispatchMouseEvent", type=kind, button="left", clickCount=1, **point
        )


try:
    server = subprocess.Popen(
        [args.server_python, str(here / "seed_server.py"), str(port)],
        env={**env, "AGENTSDOCK_AGENT_TOKEN": token},
        cwd=root / "workspace",
        stdout=(root / "server.log").open("w"),
        stderr=subprocess.STDOUT,
    )
    health = wait(
        "health", lambda: get(url + "/api/health", {"X-AgentsDock-Token": token})
    )
    profile = {
        "id": "accounts-qa",
        "name": "Connections QA",
        "serverUrl": url,
        "serverIdentity": health["server_identity"],
        "serverSetupComplete": True,
        "keychainAccessToken": False,
        "encryptedAccessToken": base64.b64encode(b"isolated-fixture-token").decode(),
        "createdAt": "2026-12-02T00:00:00Z",
        "updatedAt": "2026-12-02T00:00:00Z",
    }
    (root / "profile/settings.json").write_text(
        json.dumps(
            {
                "schemaVersion": 2,
                "profiles": [profile],
                "activeProfileId": profile["id"],
            }
        )
    )
    (root / "profile/app-language.json").write_text('{"preference":"en"}')
    binary = args.electron
    app = subprocess.Popen(
        [
            str(binary),
            str(root / "app"),
            f"--remote-debugging-port={debug}",
            f"--remote-allow-origins=http://localhost:{debug}",
            "--disable-background-timer-throttling",
        ],
        env={
            **env,
            "QA_COMPILED_MAIN": str(compilation),
            "QA_FIXTURE_TOKEN": token,
            "AGENTSDOCK_USER_DATA": str(root / "profile"),
        },
        cwd=root / "app",
        stdout=(root / "electron.log").open("w"),
        stderr=subprocess.STDOUT,
    )
    page = wait(
        "CDP page",
        lambda: next(
            (
                p
                for p in get(f"http://127.0.0.1:{debug}/json/list")
                if p["type"] == "page"
            ),
            None,
        ),
    )
    ws = connect(
        page["webSocketDebuggerUrl"],
        origin=f"http://localhost:{debug}",
        max_size=24 * 1024 * 1024,
        proxy=None,
    )
    call("Runtime.enable")
    call("Page.enable")

    def button(name, parent="document"):
        return (
            "[..."
            + parent
            + '.querySelectorAll("button")].find(e=>e.innerText.trim()==='
            + json.dumps(name)
            + " && e.offsetWidth)"
        )

    def query(selector):
        return "document.querySelector(" + json.dumps(selector) + ")"

    def key(code, n):
        for kind in ("keyDown", "keyUp"):
            call(
                "Input.dispatchKeyEvent",
                type=kind,
                key=code,
                code=code,
                windowsVirtualKeyCode=n,
            )

    def shown(txt):
        return js("document.body.innerText.includes(" + json.dumps(txt) + ")")

    def wire():
        return (
            [json.loads(s) for s in (root / "ops.jsonl").read_text().splitlines()]
            if (root / "ops.jsonl").exists()
            else []
        )

    wait("old chat", lambda: shown("Old default"))
    click(query(".session-row"))
    click(query(".sidebar-settings-button"))
    click(button("My Agents"))
    group = '[...document.querySelectorAll(".provider-group")].find(e=>e.querySelector("summary strong")?.innerText==="Codex")'
    click(group + '.querySelector("summary")')
    if args.mode == "legacy":
        assert not js(group + '.innerText.includes("Add account")')
        key("Escape", 27)
        click(query(".backend-chip"))
        assert not any("/provider-accounts" in row["path"] for row in wire())
        receipt.update(
            passed=True,
            cases=["Existing chat opens; unsupported account management stays hidden."],
        )
        sys.exit(0)
    from endpoint import start

    endpoints = {"North": start("North", hold_response=True), "South": start("South")}
    for name, endpoint in endpoints.items():
        click(button("Add account", group))
        form = group + '.querySelector("input[maxlength]").closest("form")'
        click(form + '.querySelector("input")')
        call("Input.insertText", text=name)
        click(form + '.querySelector("input[value=custom]")')
        click(button("Add account", form))
        editor = (
            "[..."
            + group
            + '.querySelectorAll("strong")].find(e=>e.innerText==='
            + json.dumps(name)
            + ").parentElement"
        )
        click(button("Configure API", editor))
        urlinput = editor + '.querySelector("input[type=url]")'
        click(urlinput)
        js(urlinput + ".select()")
        call(
            "Input.insertText",
            text="http://127.0.0.1:" + str(endpoint.server_port) + "/v1",
        )
        assert (
            js(urlinput + ".value")
            == "http://127.0.0.1:" + str(endpoint.server_port) + "/v1"
        )
        click(editor + '.querySelector("input[type=password]")')
        call("Input.insertText", text=endpoint.key)
        click(button("Connect", editor))
        wait(
            "saved " + name,
            lambda: js(
                editor
                + '.innerText.includes("Default model") || !!('
                + editor
                + ').querySelector("[role=alert]")'
            ),
            25,
        )
        wait(
            "scoped model discovered",
            lambda: js(
                editor
                + '.querySelector("select")?.innerText.includes("model-'
                + name.lower()
                + '")'
            ),
            26,
        )
    click(
        "[..."
        + group
        + '.querySelectorAll("button")].find(e=>e.innerText.startsWith("North ·"))'
    )
    wait(
        "existing account detail",
        lambda: any("/by-id/" in r["path"] and r["status"] == 200 for r in wire()),
    )
    key("Escape", 27)
    wait(
        "settings closed",
        lambda: not js('document.querySelector(".app-settings-provider-page")'),
    )
    add = '[...document.querySelectorAll("button")].find(e=>e.offsetWidth && e.ariaLabel==="New chat")'
    click(add)
    wait(
        "first fresh chat",
        lambda: any(
            r["method"] == "POST" and r["path"] == "/api/sessions" for r in wire()
        ),
    )
    click(query(".backend-chip"))
    click(
        '[...document.querySelectorAll("[role=menuitemcheckbox]")].find(e=>e.innerText.includes("North"))'
    )
    wait(
        "old pristine chat account assigned",
        lambda: any(
            r["id"] and r["method"] == "PATCH" and r["status"] == 200 for r in wire()
        ),
    )
    click(query(".runtime-chip"))
    wait("north model", lambda: shown("model-north"))
    assert not js(
        '[...document.querySelectorAll("[data-runtime-section=model]")].some(e=>e.innerText.includes("model-south"))'
    )
    click(
        '[...document.querySelectorAll("[data-runtime-section=model]")].find(e=>e.innerText.includes("model-north"))'
    )
    wait(
        "model selected",
        lambda: js(
            'document.querySelector(".runtime-chip")?.innerText.includes("model-north")'
        ),
    )

    def send():
        click(query(".composer textarea"))
        call("Input.insertText", text="Which fixture handled this request?")
        key("Enter", 13)

    send()
    wait(
        "North received Responses call",
        lambda: any(r[0] == "POST" for r in endpoints["North"].records),
        45,
    )
    click(add)
    wait(
        "quick create inherited north",
        lambda: any(
            r["id"]
            and r["method"] == "POST"
            and r["path"] == "/api/sessions"
            and r["status"] in (200, 201)
            for r in wire()
        ),
    )
    click(query(".backend-chip"))
    click(
        '[...document.querySelectorAll("[role=menuitemcheckbox]")].find(e=>e.innerText.includes("South"))'
    )
    wait(
        "second bound",
        lambda: (
            len(
                {
                    r["id"]
                    for r in wire()
                    if r["id"] and r["method"] == "PATCH" and r["status"] == 200
                }
            )
            >= 2
        ),
    )
    click(query(".runtime-chip"))
    wait("south model", lambda: shown("model-south"))
    assert not js(
        '[...document.querySelectorAll("[data-runtime-section=model]")].some(e=>e.innerText.includes("model-north"))'
    )
    click(
        '[...document.querySelectorAll("[data-runtime-section=model]")].find(e=>e.innerText.includes("model-south"))'
    )
    wait(
        "model selected",
        lambda: js(
            'document.querySelector(".runtime-chip")?.innerText.includes("model-south")'
        ),
    )
    send()
    wait(
        "South received Responses call",
        lambda: any(r[0] == "POST" for r in endpoints["South"].records),
        45,
    )
    endpoints["North"].release.set()
    wait("South reply", lambda: shown("South endpoint answered"), 25)

    click(
        '[...document.querySelectorAll(".session-row")].find(e=>e.innerText.includes("Old default"))'
    )
    wait(
        "legacy account still default",
        lambda: js('document.querySelector(".backend-chip")?.innerText==="Codex"'),
    )
    click(
        '[...document.querySelectorAll(".session-row")].find(e=>e.innerText.includes("North") || e.innerText.includes("qa-north"))'
    )
    wait(
        "reopen north",
        lambda: js(
            'document.querySelector(".backend-chip")?.innerText.includes("North")'
        ),
    )
    call("Page.reload", ignoreCache=True)
    wait(
        "relaunch into North",
        lambda: js(
            'document.querySelector(".backend-chip")?.innerText.includes("North")'
        ),
    )
    wait("North reply after refresh", lambda: shown("North endpoint answered"))
    counts = [
        len([r for r in ep.records if r[0] == "POST"]) for ep in endpoints.values()
    ]
    endpoints["North"].revoked = True
    send()
    wait(
        "wrong key rejected",
        lambda: any(r[0] == "POST" and r[2] == 401 for r in endpoints["North"].records),
        45,
    )
    wait(
        "error visible",
        lambda: shown("The endpoint rejected the provider API key.") or shown("fixture key rejected") or shown("Unauthorized"),
        35,
    )
    assert len([r for r in endpoints["South"].records if r[0] == "POST"]) == counts[1]
    assert all(
        r[3] == ep.model
        for ep in endpoints.values()
        for r in ep.records
        if r[0] == "POST"
    )

    north = endpoints["North"]
    south = endpoints["South"]
    assert (
        next(row[4] for row in south.records if row[0] == "POST") < north.completed[0]
    ), "Both provider calls must overlap"
    receipt.update(
        passed=True,
        ops=wire(),
        codex_version=subprocess.check_output(
            [args.codex, "--version"], env=env, text=True
        ).strip(),
        provider_events={n: e.records for n, e in endpoints.items()},
        cases=[
            "Two named Codex custom endpoints, real Codex app-server",
            "Separate API credentials, models and replies",
            "Revoked credential gives 401 only on owning endpoint",
            "Pristine chat choice",
            "Quick create inherits",
            "Model lookup scoped to home",
            "Switch and refresh persistence",
        ],
    )
except Exception as error:
    receipt["error"] = str(error)
    raise
finally:
    for endpoint in globals().get("endpoints", {}).values():
        endpoint.release.set()
        endpoint.shutdown()
        endpoint.server_close()
    if ws:
        ws.close()
    stop(app)
    stop(server)
    (root / "receipt.json").write_text(json.dumps(receipt, indent=2))
    print("receipt", root / "receipt.json", flush=True)
