"""Pure helper tests: never import or launch AgentsServer or a Simulator."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import signal
import stat
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/ios-real-server-fixture.py"
spec = importlib.util.spec_from_file_location("real_fixture", SCRIPT)
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


class RealServerFixtureTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.env = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted",
                    "GITHUB_REPOSITORY": "ZhengyiLuo/AgentsDock", "GITHUB_EVENT_NAME": "workflow_dispatch",
                    "GITHUB_RUN_ID": "12345", "GITHUB_RUN_ATTEMPT": "2", "ARTIFACT_DEVICE_TARGET": "phone",
                    "SOURCE_SHA": "a" * 40, "GITHUB_SHA": "a" * 40,
                    "ARTIFACT_SOURCE_SHA": fixture.PRODUCT_SOURCE, "RUNNER_TEMP": str(self.root),
                    "HOME": "/Users/disposable-runner", "USER": "disposable-runner"}
        self.context = fixture.hosted_context(self.env, "darwin")
        self.context["udid"] = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"

    def test_host_gate_rejects_local_other_repo_event_source_and_target(self):
        for key, value in {"GITHUB_ACTIONS": "false", "RUNNER_ENVIRONMENT": "self-hosted",
                           "GITHUB_REPOSITORY": "other/repo", "GITHUB_EVENT_NAME": "push",
                           "GITHUB_SHA": "b" * 40, "ARTIFACT_SOURCE_SHA": "c" * 40,
                           "ARTIFACT_DEVICE_TARGET": "arbitrary", "GITHUB_RUN_ID": "../escape"}.items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                fixture.hosted_context({**self.env, key: value}, "darwin")
        with self.assertRaises(ValueError):
            fixture.hosted_context(self.env, "linux")

    def test_previous_candidate_cannot_reuse_the_new_authenticated_acceptance_pin(self):
        with self.assertRaises(ValueError):
            fixture.hosted_context({**self.env, "ARTIFACT_SOURCE_SHA":
                                    "80893ce23716b9a196f1905742c3d5afa096d8ae"}, "darwin")

    def test_exact_owned_run_and_uuid_are_required(self):
        file = self.root / "owned-device.json"
        file.write_text(json.dumps(self.context))
        with patch.object(fixture, "hosted_context", return_value={key: value for key, value in self.context.items() if key != "udid"}):
            self.assertEqual(fixture.owned_context(file, self.env), self.context)
            for key in ("source", "infrastructureSource", "target", "name", "udid"):
                file.write_text(json.dumps({**self.context, key: "wrong"}))
                with self.subTest(key=key), self.assertRaises(ValueError):
                    fixture.owned_context(file, self.env)

    def test_private_root_canonicalizes_runner_alias_but_rejects_owned_symlink(self):
        alias = self.root / "alias"
        target = self.root / "target"
        target.mkdir()
        alias.symlink_to(target, target_is_directory=True)
        self.assertEqual(fixture.private_root({"RUNNER_TEMP": str(alias)}, "phone"),
                         target / "agentsdock-real-setup/phone/private")
        (target / "agentsdock-real-setup").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            fixture.private_root({"RUNNER_TEMP": str(alias)}, "phone")

    def test_source_pin_checks_real_tree_version_and_no_untracked_server_code(self):
        checkout = self.root / ".agentsdock-qa-server"
        server = checkout / "server"
        server.mkdir(parents=True)
        (server / "VERSION").write_text(fixture.SERVER_VERSION)
        valid = ["a" * 40, str(checkout), fixture.SERVER_COMMIT, fixture.SERVER_TREE, ""]
        with patch.object(fixture, "git", side_effect=valid) as git:
            self.assertEqual(fixture.verify_server_source(self.root, self.context), server)
            self.assertEqual(git.call_args_list[0].args[0], self.root)
            self.assertTrue(all(call.args[0] == checkout for call in git.call_args_list[1:]))
            self.assertIn("--untracked-files=all", git.call_args.args)
        for index, wrong in enumerate(["b" * 40, str(self.root), "b" * 40, "c" * 40, "?? server/injected.py"]):
            responses = valid.copy()
            responses[index] = wrong
            with self.subTest(index=index), patch.object(fixture, "git", side_effect=responses), self.assertRaises(ValueError):
                fixture.verify_server_source(self.root, self.context)
        (server / "VERSION").write_text("1.0.12")
        with patch.object(fixture, "git", side_effect=valid), self.assertRaises(ValueError):
            fixture.verify_server_source(self.root, self.context)

    def test_private_file_is_0600_and_never_overwrites_existing_token(self):
        file = self.root / "fixture-token"
        fixture.write_private(file, "secret-test-token")
        self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        with self.assertRaises(FileExistsError):
            fixture.write_private(file, "replacement")
        self.assertEqual(file.read_text(), "secret-test-token")

    def test_environment_preserves_home_without_inheriting_credentials_or_provider_paths(self):
        env = {**self.env, "GH_TOKEN": "private", "OPENAI_API_KEY": "private",
               "CODEX_HOME": "/private/provider-data", "AGENTS_SERVER_INSTANCE": "production",
               "HTTP_PROXY": "https://private.invalid", "CLAUDE_CONFIG_DIR": "/private/claude"}
        actual = fixture.server_environment(env, self.root, 32123, "ephemeral-test-token")
        self.assertEqual(actual["HOME"], env["HOME"])
        for key in ("GH_TOKEN", "OPENAI_API_KEY", "CODEX_HOME", "AGENTS_SERVER_INSTANCE", "HTTP_PROXY"):
            self.assertNotIn(key, actual)
        for key in ("CODEX_BIN", "CLAUDE_BIN", "CURSOR_BIN", "OPENCODE_BIN", "AGENTSDOCK_GEMINI_BIN"):
            self.assertEqual(actual[key], str(self.root / "provider-execution-disabled"))
        self.assertEqual(actual["AGENTSDOCK_AGENT_BIND"], "127.0.0.1")
        self.assertEqual(actual["AGENTS_SERVER_CONFIG_DIR"], str(self.root / "config"))

    def test_sandbox_denies_home_reads_and_non_loopback_outbound_without_repointing_home(self):
        home = Path("/Users/disposable-runner")
        profile = fixture.sandbox_profile(home, self.root, self.root / "server", SCRIPT,
                                          self.root / "runtime", self.root / "python")
        self.assertIn('(deny file-read* (subpath "/Users/disposable-runner"))', profile)
        self.assertIn('(deny network-outbound)', profile)
        self.assertIn('(allow network-outbound (remote ip "localhost:*"))', profile)
        with self.assertRaises(ValueError):
            fixture.sandbox_profile(home, self.root, self.root / "server", SCRIPT, home, self.root / "python")

    def test_owner_lease_does_not_require_reading_a_process_command_in_the_sandbox(self):
        for error, alive in [(None, True), (PermissionError(), True), (ProcessLookupError(), False)]:
            def probe(pid, number):
                self.assertEqual((pid, number), (12345, 0))
                if error is not None:
                    raise error
            self.assertEqual(fixture.owner_is_alive(12345, probe), alive)
        with self.assertRaises(ValueError):
            fixture.owner_is_alive(1, lambda *_: self.fail("invalid owner PID"))

    def test_uv_version_symlink_allows_only_traversal_of_its_exact_home_components(self):
        home = self.root / "home"
        runtime = home / "job" / "venv"
        (runtime / "bin").mkdir(parents=True)
        python_base = home / "uv" / "python-3.13.12"
        (python_base / "bin").mkdir(parents=True)
        (python_base / "bin/python3").touch()
        alias = python_base.parent / "python-3.13"
        alias.symlink_to(python_base, target_is_directory=True)
        (runtime / "bin/python").symlink_to(alias / "bin/python3")
        profile = fixture.sandbox_profile(home, self.root / "private", self.root / "server", SCRIPT, runtime, python_base)
        for component in (home, home / "job", alias, alias / "bin", alias / "bin/python3"):
            self.assertIn(f"(allow file-read-metadata (literal {json.dumps(str(component))}))", profile)
            self.assertNotIn(f"(allow file-read* (subpath {json.dumps(str(component))}))", profile)
        self.assertNotIn(str(home / ".ssh"), profile)

    def test_readiness_probe_never_uses_ambient_proxy_for_credential(self):
        from io import BytesIO
        response = BytesIO(b'{"ok": true}')
        response.status = 200
        with patch.object(fixture, "build_opener") as build:
            build.return_value.open.return_value = response
            self.assertEqual(fixture.health_probe("http://127.0.0.1:12345", "ephemeral", "nonce"), (200, {"ok": True}))
            self.assertEqual(build.call_args.args[0].proxies, {})
            request = build.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, "http://127.0.0.1:12345/api/health")

    def scope(self, **changes):
        return {"type": "http", "method": "GET", "path": "/api/health", "query_string": b"",
                "headers": [(b"x-zenithdock-token", b"secret-test-token")], **changes}

    def test_audit_never_records_token_header_query_body_or_unknown_path(self):
        scope = self.scope(path="/secret-test-token", query_string=b"token=secret-test-token",
                           headers=[(b"authorization", b"Bearer secret-test-token"),
                                    (b"origin", b"https://secret-test-token.invalid")])
        row = fixture.safe_request_record(scope, "nonce")
        self.assertNotIn("secret-test-token", json.dumps(row))
        self.assertTrue(row["queryCredentialsPresent"])
        self.assertTrue(row["bearerPresent"])
        self.assertTrue(row["blocked"])
        self.assertEqual(row["path"], "[outside-fixture-scope]")

    def test_auth_and_lifespan_pass_unchanged_but_mutations_never_reach_application(self):
        calls, messages = [], []
        async def app(scope, receive, send):
            calls.append(scope)
            if scope["type"] == "lifespan":
                return
            # Distinct status/body ensures this tests transport transparency,
            # not fixture-defined success behavior for health.
            await send({"type": "http.response.start", "status": 401, "headers": [(b"x-real", b"1")]})
            await send({"type": "http.response.body", "body": b"real auth response"})
        async def receive():
            return {"type": "http.request"}
        async def send(message):
            messages.append(message)
        audit = self.root / "audit.jsonl"
        audited = fixture.audited_application(app, audit, "nonce")
        asyncio.run(audited({"type": "lifespan"}, receive, send))
        scope = self.scope()
        asyncio.run(audited(scope, receive, send))
        self.assertIs(calls[1], scope)
        self.assertEqual(messages[0]["status"], 401)
        self.assertEqual(messages[1]["body"], b"real auth response")
        for path in ("/api/sessions", "/api/jobs", "/api/admin/update"):
            asyncio.run(audited(self.scope(method="POST", path=path), receive, send))
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(row["blocked"] for row in map(json.loads, audit.read_text().splitlines()[1:])))

    def test_native_health_identity_is_compared_without_logging_response(self):
        audit = self.root / "audit.jsonl"
        (self.root / "fixture-receipt.json").write_text('{"serverIdentity":"test-identity"}')
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b'{"extra":"private-data",', "more_body": True})
            await send({"type": "http.response.body", "body": b'"server_identity":"test-identity"}'})
        async def send(_):
            pass
        audited = fixture.audited_application(app, audit, "nonce")
        asyncio.run(audited(self.scope(), None, send))
        self.assertTrue(json.loads(audit.read_text())["responseIdentityMatches"])
        self.assertNotIn("test-identity", audit.read_text())
        self.assertNotIn("private-data", audit.read_text())

    def audit_fixture(self):
        private = self.root / "private"
        (private / "state/admin").mkdir(parents=True)
        records = []
        for status in (200, 401, 200, 200):
            records.append({**fixture.safe_request_record(self.scope(), "nonce"), "status": status})
        records.append({**fixture.safe_request_record(self.scope(path="/api/sessions"), "nonce"), "status": 200})
        (private / "http-audit.jsonl").write_text("\n".join(map(json.dumps, records)))
        return private, {**self.context, "ready": True}, records

    def test_verifier_requires_native_200_401_retry_and_empty_execution_state(self):
        private, receipt, records = self.audit_fixture()
        summary = fixture.verify_audit(private, receipt)
        self.assertTrue(summary["verified"])
        self.assertEqual(summary["nativeHTTPCounts"]["GET /api/health 401"], 1)
        self.assertNotIn("tokenFile", summary)
        self.assertNotIn(str(private), json.dumps(summary))
        for name in ("sessions.json", "jobs.json"):
            file = private / "state" / name
            file.write_text('{"unexpected": {}}')
            with self.subTest(name=name), self.assertRaises(ValueError):
                fixture.verify_audit(private, receipt)
            file.unlink()
        (private / "state/admin/provider-children.json").write_text('{"children": [{"pid":1234}]}')
        with self.assertRaises(ValueError):
            fixture.verify_audit(private, receipt)

    def test_preflight_cannot_substitute_for_native_auth_and_browser_headers_fail(self):
        private, receipt, records = self.audit_fixture()
        for change in ({"preflight": True}, {"blocked": True}, {"originPresent": True},
                       {"secFetchPresent": True}, {"zenithDockTokenPresent": False}, {"queryCredentialsPresent": True}):
            changed = [{**row, **change} for row in records]
            (private / "http-audit.jsonl").write_text("\n".join(map(json.dumps, changed)))
            with self.subTest(change=change), self.assertRaises(ValueError):
                fixture.verify_audit(private, receipt)

    def test_authentication_order_and_audit_field_types_are_required(self):
        private, receipt, records = self.audit_fixture()
        for statuses in ([401, 200, 200, 200], [200, 200, 200, 401], [200, "secret-test-token", 200, 200]):
            changed = [{**row, "status": statuses[index]} for index, row in enumerate(records[:4])]
            (private / "http-audit.jsonl").write_text("\n".join(map(json.dumps, changed)))
            with self.subTest(statuses=statuses), self.assertRaises(ValueError):
                fixture.verify_audit(private, receipt)

    def test_cleanup_is_owned_idempotent_and_fences_reused_pid_before_kill(self):
        receipt = {"pid": 12345, "privateDirectory": str(self.root), "launcherNonce": "c" * 48}
        expected = f"python {SCRIPT} serve --private {self.root} --nonce {receipt['launcherNonce']}"
        signals = []
        kill = lambda pid, sig: signals.append(sig)
        commands = iter([expected, ""])
        self.assertEqual(fixture.stop_process(receipt, kill, lambda _: next(commands), lambda _: None), "stopped")
        self.assertEqual(signals, [0, signal.SIGTERM])
        with self.assertRaises(ValueError):
            fixture.stop_process(receipt, kill, lambda _: "other application", lambda _: None)
        def gone(*_):
            raise ProcessLookupError()
        self.assertEqual(fixture.stop_process(receipt, gone), "already_stopped")
        commands = iter([expected] * 101 + ["reused process"])
        signals.clear()
        with self.assertRaises(ValueError):
            fixture.stop_process(receipt, kill, lambda _: next(commands), lambda _: None)
        self.assertNotIn(signal.SIGKILL, signals)
        def gone_at_kill(pid, sig):
            if sig == signal.SIGKILL:
                raise ProcessLookupError()
        self.assertEqual(fixture.stop_process(receipt, gone_at_kill, lambda _: expected, lambda _: None), "already_stopped")


if __name__ == "__main__":
    unittest.main()
