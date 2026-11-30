#!/usr/bin/env python3
"""Hosted-only, disposable REAL AgentsServer for native server-form acceptance.

No server is imported or started by importing this module. The application and
its lifespan/authentication remain production code. A restrictive outer guard
allows only the setup/initialization reads; it cannot create chats or jobs.
Raw runtime, audit and XCTest output must remain in the private directory.
"""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs
from urllib.request import ProxyHandler, Request, build_opener

PRODUCT_SOURCE = "17962c65f9248393d6617058a2511c366bc5224b"
SERVER_COMMIT = "b3fb08c073cfe65f53512490f6483376b965850b"
SERVER_TREE = "536d2f91c0e2c21dd384ec07ec31bfe5c2b3d5d1"
SERVER_VERSION = "1.0.12-beta.3"
TARGETS = {"duo": "Duo", "duo-27-1": "Duo-27-1", "phone": "Phone", "ipad": "iPad"}
SHA = re.compile(r"[0-9a-f]{40}")
UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
HTTP_READS = frozenset({"/api/health", "/api/sessions", "/api/jobs", "/api/runtime/catalog",
                        "/api/admin/update", "/api/admin/codex/goals"})
WS_READS = frozenset({"/api/team-mail-hints/events", "/api/emergency-alerts/events"})
TTL_SECONDS = 20 * 60


def require(condition, message="fixture contract rejected"):
    if not condition:
        raise ValueError(message)


def hosted_context(env, platform=sys.platform):
    require(platform == "darwin" and env.get("GITHUB_ACTIONS") == "true")
    require(env.get("RUNNER_ENVIRONMENT") == "github-hosted")
    require(env.get("GITHUB_REPOSITORY") == "ZhengyiLuo/AgentsDock")
    require(env.get("GITHUB_EVENT_NAME") == "workflow_dispatch")
    require(re.fullmatch(r"[0-9]+", env.get("GITHUB_RUN_ID", "")) is not None)
    require(re.fullmatch(r"[0-9]+", env.get("GITHUB_RUN_ATTEMPT", "")) is not None)
    require(SHA.fullmatch(env.get("SOURCE_SHA", "")) is not None)
    require(env["SOURCE_SHA"] == env.get("GITHUB_SHA"))
    require(env.get("ARTIFACT_SOURCE_SHA") == PRODUCT_SOURCE)
    target = env.get("ARTIFACT_DEVICE_TARGET")
    require(target in TARGETS)
    return {"schemaVersion": 1, "runID": env["GITHUB_RUN_ID"], "runAttempt": env["GITHUB_RUN_ATTEMPT"],
            "source": PRODUCT_SOURCE, "infrastructureSource": env["SOURCE_SHA"], "target": target,
            "name": f"AgentsDock-{TARGETS[target]}-Artifact-QA-{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}"}


def read_json(file, maximum=65536):
    require(file.is_file() and not file.is_symlink() and file.stat().st_size <= maximum)
    return json.loads(file.read_text())


def write_private(file, value, replace=False):
    text = json.dumps(value, indent=2) + "\n" if not isinstance(value, str) else value
    temporary = file.with_name(file.name + ".new") if replace else file
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as output:
        output.write(text)
    if replace:
        os.replace(temporary, file)


def private_root(env, target):
    # macOS /var aliases /private/var; canonicalize the trusted runner root,
    # then prohibit symlinks anywhere in the owned directory components.
    root = Path(env["RUNNER_TEMP"]).resolve(strict=True)
    require(root.is_dir() and root != Path("/"))
    result = root / "agentsdock-real-setup" / target / "private"
    require(result.resolve() == result)
    return result


def owned_context(file, env):
    context = hosted_context(env)
    owned = read_json(file)
    require(all(owned.get(key) == value for key, value in context.items()))
    require(UUID.fullmatch(owned.get("udid", "")) is not None)
    return {**context, "udid": owned["udid"]}


def git(repo, *arguments):
    return subprocess.check_output(["git", "-C", str(repo), *arguments], text=True, timeout=20).strip()


def verify_server_source(repo, context):
    require(git(repo, "rev-parse", "HEAD") == context["infrastructureSource"])
    checkout = repo / ".agentsdock-qa-server"
    source = checkout / "server"
    require(source.resolve(strict=True) == source)
    require(git(checkout, "rev-parse", "--show-toplevel") == str(checkout))
    require(git(checkout, "rev-parse", "HEAD") == SERVER_COMMIT)
    require(git(checkout, "rev-parse", "HEAD:server") == SERVER_TREE)
    require(not git(checkout, "status", "--porcelain", "--untracked-files=all", "--", "server"))
    require((source / "VERSION").read_text().strip() == SERVER_VERSION)
    return source


def server_environment(env, private, port, token):
    # Preserve HOME without exposing its contents. Never inherit provider/GH
    # credentials, provider paths, managed instance settings or proxy variables.
    result = {key: env[key] for key in ("HOME", "USER", "LOGNAME", "LANG") if key in env}
    result.update({"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "SHELL": "/bin/zsh",
                   "TMPDIR": str(private / "tmp"), "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1",
                   "AGENTSDOCK_STATE_DIR": str(private / "state"),
                   "AGENTS_SERVER_CONFIG_DIR": str(private / "config"),
                   "AGENTSDOCK_AGENT_CWD": str(private / "workspace"),
                   "AGENTSDOCK_AGENT_BIND": "127.0.0.1", "AGENTSDOCK_AGENT_PORT": str(port),
                   "AGENTSDOCK_AGENT_TOKEN": token, "AGENTSDOCK_SERVER_NAME": "Real native setup QA",
                   "AGENTSDOCK_BACKEND": "codex", "AGENTSDOCK_CODEX_TRANSPORT": "app-server",
                   "AGENTSDOCK_TEAM_HUB_MODE": "disabled", "AGENTSDOCK_AUTO_TITLES": "0",
                   "CODEX_SESSIONS_ROOT": str(private / "empty-provider-data"),
                   "CLAUDE_PROJECTS_ROOT": str(private / "empty-provider-data"),
                   "CLAUDE_CONFIG_DIR": str(private / "empty-provider-data"),
                   "TMUX_TMPDIR": str(private / "tmux")})
    for key in ("CODEX_BIN", "CLAUDE_BIN", "CURSOR_BIN", "OPENCODE_BIN", "AGENTSDOCK_GEMINI_BIN"):
        result[key] = str(private / "provider-execution-disabled")
    return result


def sandbox_profile(home, private, server, script, runtime, python_base):
    paths = [private, server, script, runtime, python_base]
    require(all(path.is_absolute() and path not in (Path("/"), home) for path in paths))
    lines = ["(version 1)", "(allow default)", "(deny file-write*)",
             f"(allow file-write* (subpath {json.dumps(str(private))}))",
             '(allow file-write* (literal "/dev/null"))',
             f"(deny file-read* (subpath {json.dumps(str(home))}))",
             f"(allow file-read-metadata (literal {json.dumps(str(home / '.nvm/versions/node'))}))"]
    for path in paths:
        kind = "literal" if path == script else "subpath"
        lines.append(f"(allow file-read* ({kind} {json.dumps(str(path))}))")
    # uv's venv Python may traverse a version alias outside both the venv and
    # resolved interpreter directory. Permit stat/readlink on those exact path
    # components. File contents and sibling paths stay under the home deny.
    python = runtime / "bin/python"
    traversal = set()
    targets = [*paths, python]
    if python.is_symlink():
        targets.append(python.parent / python.readlink())
    for path in targets:
        for component in (path, *path.parents):
            if component.is_relative_to(home):
                traversal.add(component)
    for component in sorted(traversal):
        lines.append(f"(allow file-read-metadata (literal {json.dumps(str(component))}))")
    lines += ['(deny network-outbound)', '(allow network-outbound (remote ip "localhost:*"))']
    return "\n".join(lines) + "\n"


def safe_request_record(scope, nonce):
    headers = dict(scope.get("headers", []))
    path = scope.get("path", "")
    known = path in HTTP_READS or path in WS_READS
    # Never retain an arbitrary path: a malformed client might put a token there.
    return {"kind": scope["type"], "method": scope.get("method", "WEBSOCKET"),
            "path": path if known else "[outside-fixture-scope]", "status": None, "responseIdentityMatches": None,
            "preflight": headers.get(b"x-fixture-preflight", b"") == nonce.encode(),
            "zenithDockTokenPresent": bool(headers.get(b"x-zenithdock-token")),
            "agentsDockTokenPresent": bool(headers.get(b"x-agentsdock-token")),
            "bearerPresent": headers.get(b"authorization", b"").startswith(b"Bearer "),
            "originPresent": b"origin" in headers,
            "secFetchPresent": any(key.startswith(b"sec-fetch-") for key in headers),
            "queryCredentialsPresent": any(key.lower() in ("token", "access_token", "authorization")
                for key in parse_qs(scope.get("query_string", b"").decode("ascii", "replace"))),
            "blocked": not ((scope["type"] == "http" and scope.get("method") == "GET" and path in HTTP_READS)
                            or (scope["type"] == "websocket" and path in WS_READS))}


def audited_application(application, audit_file, nonce):
    async def audited(scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await application(scope, receive, send)
        record = safe_request_record(scope, nonce)
        written = False
        health_body = bytearray()
        native_health = record["path"] == "/api/health" and not record["preflight"]

        def flush():
            nonlocal written
            if not written:
                with audit_file.open("a") as stream:
                    stream.write(json.dumps(record) + "\n")
                written = True

        async def capture(message):
            if message["type"] == "http.response.start":
                record["status"] = message["status"]
                if not native_health or record["status"] != 200:
                    flush()
            elif message["type"] == "http.response.body" and native_health and record["status"] == 200:
                # Compare locally. Never serialize any response payload or identity into the audit.
                if len(health_body) <= 512 * 1024:
                    health_body.extend(message.get("body", b"")[:512 * 1024 + 1 - len(health_body)])
                if not message.get("more_body", False):
                    try:
                        expected = read_json(audit_file.parent / "fixture-receipt.json").get("serverIdentity")
                        actual = json.loads(health_body)["server_identity"]
                        record["responseIdentityMatches"] = isinstance(expected, str) and actual == expected
                    except (OSError, KeyError, ValueError, TypeError):
                        record["responseIdentityMatches"] = False
                    flush()
            elif message["type"] in ("websocket.accept", "websocket.close"):
                record["status"] = 101 if message["type"] == "websocket.accept" else message.get("code", 1000)
                flush()
            await send(message)

        try:
            if record["blocked"]:
                if scope["type"] == "websocket":
                    await capture({"type": "websocket.close", "code": 4403})
                else:
                    await capture({"type": "http.response.start", "status": 403, "headers": []})
                    await capture({"type": "http.response.body", "body": b"fixture scope violation"})
                return
            await application(scope, receive, capture)
        finally:
            flush()
    return audited


def process_command(pid):
    value = subprocess.run(["/bin/ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True, timeout=5)
    require(value.returncode in (0, 1))
    return value.stdout.strip()


def owner_is_alive(pid, probe=os.kill):
    # Signal zero checks existence without delivering a signal. The hosted
    # sandbox can decline inspection of a live process; the hard expiry still
    # bounds the lease if the PID is inaccessible or later reused.
    require(type(pid) is int and pid > 1)
    try:
        probe(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def stop_process(receipt, kill=os.kill, command=process_command, wait=time.sleep):
    pid = receipt["pid"]
    require(isinstance(pid, int) and pid > 1)
    try:
        kill(pid, 0)
    except ProcessLookupError:
        return "already_stopped"
    expected = [str(Path(__file__).resolve()), "serve", "--private", receipt["privateDirectory"], "--nonce", receipt["launcherNonce"]]
    require(" ".join(expected) in command(pid), "refusing to signal an unowned process")
    try:
        kill(pid, signal.SIGTERM)
        for _ in range(100):
            wait(0.1)
            if not command(pid):
                return "stopped"
        # Fence again immediately before escalation; a reused PID is not ours.
        current = command(pid)
        if not current:
            return "stopped"
        require(" ".join(expected) in current)
        kill(pid, signal.SIGKILL)
        return "killed_after_grace"
    except ProcessLookupError:
        return "already_stopped"


def health_probe(url, token, nonce):
    headers = {"X-Fixture-Preflight": nonce}
    if token is not None:
        headers["X-ZenithDock-Token"] = token
    try:
        # Do not let ambient CI proxy settings route this loopback credential
        # through a proxy outside the sandboxed child process.
        with build_opener(ProxyHandler({})).open(Request(url + "/api/health", headers=headers), timeout=2) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        return error.code, None


def start(owned_file, env):
    context = owned_context(owned_file, env)
    private = private_root(env, context["target"])
    repo = Path(env["GITHUB_WORKSPACE"]).resolve(strict=True)
    require(Path(__file__).resolve() == repo / "mobile-react/scripts/ios-real-server-fixture.py")
    server = verify_server_source(repo, context)
    runtime = private.parents[1] / "runtime/.venv"
    require(runtime.resolve() == runtime and runtime.is_dir())
    python = runtime / "bin/python"
    require(python.is_file())
    base = Path(subprocess.check_output([str(python), "-I", "-c", "import sys;print(sys.base_prefix)"],
                                       text=True, timeout=15).strip()).resolve(strict=True)
    require(base not in (Path("/"), Path(env["HOME"]).resolve()))
    private.mkdir(parents=True, mode=0o700, exist_ok=False)
    os.chmod(private, 0o700)
    for name in ("state", "config", "workspace", "tmp", "tmux", "empty-provider-data"):
        (private / name).mkdir(mode=0o700)
    token, nonce = secrets.token_urlsafe(32), secrets.token_hex(24)
    write_private(private / "fixture-token", token)
    write_private(private / "http-audit.jsonl", "")
    profile = sandbox_profile(Path(env["HOME"]).resolve(), private, server, Path(__file__).resolve(), runtime, base)
    write_private(private / "sandbox.sb", profile)
    parent_pid = os.getppid()  # long-lived Node orchestrator, not this short helper
    require(parent_pid > 1)
    receipt = {**context, "privateDirectory": str(private), "tokenFile": str(private / "fixture-token"),
               "serverSourceTree": SERVER_TREE, "serverVersion": SERVER_VERSION, "serverRoot": str(server),
               "launcherNonce": nonce, "ownerPID": parent_pid,
               "createdAt": time.time(), "expiresAt": time.time() + TTL_SECONDS,
               "providerCredentialsCopied": False, "providerExecutionEnabled": False, "serviceInstalled": False,
               "ready": False}
    # Bind once and pass the open socket: no release/rebind race.
    with socket.socket() as binding, (private / "server.log").open("x") as log:
        binding.bind(("127.0.0.1", 0))
        binding.listen(128)
        port = binding.getsockname()[1]
        receipt.update(url=f"http://127.0.0.1:{port}", socketFD=binding.fileno())
        write_private(private / "fixture-receipt.json", receipt)
        child_env = server_environment(env, private, port, token)
        # Only non-secret hosted provenance is forwarded to the child gate.
        for key in ("GITHUB_ACTIONS", "RUNNER_ENVIRONMENT", "GITHUB_REPOSITORY", "GITHUB_EVENT_NAME",
                    "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "SOURCE_SHA", "GITHUB_SHA", "ARTIFACT_SOURCE_SHA",
                    "ARTIFACT_DEVICE_TARGET", "RUNNER_TEMP"):
            child_env[key] = env[key]
        child = subprocess.Popen(["/usr/bin/sandbox-exec", "-f", str(private / "sandbox.sb"), str(python),
                                  str(Path(__file__).resolve()), "serve", "--private", str(private), "--nonce", nonce],
                                 cwd=private / "workspace", env=child_env, stdin=subprocess.DEVNULL,
                                 stdout=log, stderr=subprocess.STDOUT, pass_fds=(binding.fileno(),))
        receipt["pid"] = child.pid
        write_private(private / "fixture-receipt.json", receipt, replace=True)
        try:
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    # Only fixed categories leave the private fixture directory.
                    # Exit 71 from sandbox-exec is EX_OSERR, including exec denial.
                    reason = "launcher-exit-71" if child.returncode == 71 else "server-exited"
                    write_private(private / "startup-status.json", {"reason": reason})
                    raise RuntimeError("fixture exited before readiness")
                try:
                    status, health = health_probe(receipt["url"], token, nonce)
                    if status == 200:
                        require(health.get("ok") is True and health.get("auth_required") is True)
                        require(health.get("server_version") == SERVER_VERSION)
                        identity = health.get("server_identity")
                        require(isinstance(identity, str) and 0 < len(identity) <= 256)
                        require(health_probe(receipt["url"], None, nonce)[0] == 401)
                        require(health_probe(receipt["url"], secrets.token_urlsafe(32), nonce)[0] == 401)
                        receipt.update(ready=True, serverIdentity=identity)
                        write_private(private / "fixture-receipt.json", receipt, replace=True)
                        return {"ready": True, "receipt": str(private / "fixture-receipt.json"), "tokenFile": receipt["tokenFile"]}
                except OSError:
                    pass
                time.sleep(0.25)
            write_private(private / "startup-status.json", {"reason": "health-deadline"})
            raise RuntimeError("fixture readiness deadline exceeded")
        except BaseException:
            stop_process(receipt)
            raise


def load_receipt(owned_file, env):
    context = owned_context(owned_file, env)
    private = private_root(env, context["target"])
    require(private.stat().st_uid == os.getuid() and stat.S_IMODE(private.stat().st_mode) == 0o700)
    receipt = read_json(private / "fixture-receipt.json")
    require(all(receipt.get(key) == value for key, value in context.items()))
    require(receipt.get("privateDirectory") == str(private))
    require(receipt.get("serverSourceTree") == SERVER_TREE and receipt.get("serverVersion") == SERVER_VERSION)
    require(re.fullmatch(r"[0-9a-f]{48}", receipt.get("launcherNonce", "")) is not None)
    return private, receipt


def verify_audit(private, receipt):
    require(receipt.get("ready") is True)
    audit = private / "http-audit.jsonl"
    require(audit.stat().st_size <= 2 * 1024 * 1024 and not audit.is_symlink())
    records = [json.loads(line) for line in audit.read_text().splitlines()]
    require(0 < len(records) <= 10000)
    fields = set(safe_request_record({"type": "http"}, "validation"))
    for row in records:
        require(isinstance(row, dict) and set(row) == fields)
        require(type(row["status"]) is int and 100 <= row["status"] <= 4999)
        require(all(type(value) is bool for key, value in row.items() if key.endswith("Present") or key in ("blocked", "preflight")))
    require(all(row.get("blocked") is False for row in records), "out-of-scope request attempted")
    native = [row for row in records if row.get("preflight") is False and row.get("kind") == "http"]
    health = [row for row in native if row.get("path") == "/api/health"]
    statuses = [row["status"] for row in health]
    require(any(status == 401 and 200 in statuses[:index] and 200 in statuses[index + 1:]
                for index, status in enumerate(statuses)), "native success/rejection/retry sequence missing")
    require(all(row.get("method") == "GET" and row.get("path") in HTTP_READS for row in native))
    require(all(row.get("zenithDockTokenPresent") is True and not row.get("originPresent")
                and not row.get("secFetchPresent") and not row.get("queryCredentialsPresent") for row in health))
    for name in ("sessions.json", "jobs.json"):
        file = private / "state" / name
        require(not file.exists() or read_json(file) == {}, "fixture unexpectedly created execution state")
    children = private / "state/admin/provider-children.json"
    require(not children.exists() or read_json(children).get("children") == [])
    counts = {}
    for row in native:
        key = f"{row['method']} {row['path']} {row['status']}"
        counts[key] = counts.get(key, 0) + 1
    # Deliberately construct an allowlisted public summary; never copy raw
    # receipt, raw request data, private paths, log output or fixture credential.
    return {"schemaVersion": 1, "verified": True, "source": receipt["source"],
            "infrastructureSource": receipt["infrastructureSource"], "target": receipt["target"],
            "runID": receipt["runID"], "runAttempt": receipt["runAttempt"], "udid": receipt["udid"],
            "serverVersion": SERVER_VERSION, "serverSourceTree": SERVER_TREE,
            "nativeHTTPCounts": counts, "emptySessions": True, "emptyJobs": True,
            "providerExecutionEnabled": False, "nativeHealthTokenHeaderPresent": True,
            "nativeUIAcceptance": "requires separate XCTest result", "credentialsIncluded": False}


def serve(private, nonce, env):
    context = hosted_context(env)
    require(private == private_root(env, context["target"]))
    receipt = read_json(private / "fixture-receipt.json")
    require(all(receipt.get(key) == value for key, value in context.items()))
    require(receipt["launcherNonce"] == nonce and re.fullmatch(r"[0-9a-f]{48}", nonce))
    require(receipt["serverSourceTree"] == SERVER_TREE and receipt["serverVersion"] == SERVER_VERSION)
    require(receipt["expiresAt"] - receipt["createdAt"] <= TTL_SECONDS + 1)
    require(time.time() < receipt["expiresAt"])

    def watchdog():
        try:
            while time.time() < receipt["expiresAt"]:
                if not owner_is_alive(receipt["ownerPID"]):
                    break
                time.sleep(1)
        except Exception:
            pass  # Losing the owner probe also ends this disposable process.
        os.kill(os.getpid(), signal.SIGTERM)
        time.sleep(10)
        os.kill(os.getpid(), signal.SIGKILL)
    threading.Thread(target=watchdog, daemon=True).start()
    import runpy
    import uvicorn
    sys.path.insert(0, receipt["serverRoot"])
    application = runpy.run_path(str(Path(receipt["serverRoot"]) / "agent_server.py"), run_name="owned_setup_fixture_server")["app"]
    config = uvicorn.Config(audited_application(application, private / "http-audit.jsonl", nonce),
                            access_log=False, log_level="warning", proxy_headers=False, server_header=False,
                            timeout_graceful_shutdown=5)
    binding = socket.socket(fileno=receipt["socketFD"])
    require(binding.getsockname() == ("127.0.0.1", int(env["AGENTSDOCK_AGENT_PORT"])))
    uvicorn.Server(config).run(sockets=[binding])


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "stop", "verify-audit", "serve"])
    parser.add_argument("--owned-device", type=Path)
    parser.add_argument("--private", type=Path)
    parser.add_argument("--nonce")
    args = parser.parse_args()
    try:
        hosted_context(os.environ)
        if args.action == "serve":
            require(args.private is not None and args.nonce is not None and args.owned_device is None)
            serve(args.private, args.nonce, os.environ)
            return
        require(args.owned_device is not None and args.private is None and args.nonce is None)
        if args.action == "start":
            result = start(args.owned_device, os.environ)
        else:
            private, receipt = load_receipt(args.owned_device, os.environ)
            if args.action == "verify-audit":
                result = verify_audit(private, receipt)
            else:
                result = {"status": stop_process(receipt)}
                receipt["stopped"] = True
                write_private(private / "fixture-receipt.json", receipt, replace=True)
        print(json.dumps(result))
    except Exception as error:
        # Exception text and subprocess output may contain sensitive runtime
        # details. The private directory is the only diagnostic destination.
        print(json.dumps({"ok": False, "stage": args.action, "errorType": type(error).__name__}), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
