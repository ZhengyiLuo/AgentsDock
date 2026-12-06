import json
import tempfile
import unittest
from pathlib import Path

import httpx
from fastapi import FastAPI

from mobile_push import MobilePush, Subscription, completion_key, router


class MobilePushTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.now = 1000
        self.push = MobilePush(Path(self.directory.name) / "push.sqlite3", clock=lambda: self.now)
        self.subscription = Subscription(token="ExpoPushToken[test-token-1234567890]", profile_id="profile-1", server_identity="server-1")
        self.push.register(self.subscription)
        self.event = dict(type="turn_finished", exit_code=0, session_id="chat-1", run_id="run-1", seq=5)

    async def test_completion_filters(self):
        self.assertEqual(completion_key(self.event), "turn-complete:run-1")
        for patch in ({"imported": True}, {"run_id": "import_1"}, {"stopped": True}, {"error": "failed"},
                      {"exit_code": 1}, {"exit_code": None}, {"purpose": "internal_status"}, {"type": "assistant_text"}):
            self.assertIsNone(completion_key({**self.event, **patch}))

    async def test_durable_dedup_and_minimal_payload(self):
        await self.push.enqueue(self.event, "My test chat")
        await self.push.enqueue({**self.event, "seq": 6}, "My test chat")
        restarted = MobilePush(self.push.path, clock=lambda: self.now)
        calls = []
        def transport(request):
            body = json.loads(request.content)
            calls.append(body)
            return httpx.Response(200, json={"data": {"status": "ok", "id": "ticket-1"}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            self.assertTrue(await restarted.deliver_one(client))
            self.assertFalse(await restarted.deliver_one(client))
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["title"], "My test chat \u00b7 Task complete")
        self.assertEqual(calls[0]["data"]["notificationKey"], "profile-1:server-1:chat-1:turn-complete:run-1")
        self.assertNotIn("token", calls[0]["data"])
        self.assertNotIn("url", calls[0]["data"])

    async def test_receipt_invalidates_uninstalled_device(self):
        await self.push.enqueue(self.event, "Chat")
        async def transport(request):
            if str(request.url).endswith("send"):
                return httpx.Response(200, json={"data": {"status": "ok", "id": "ticket"}})
            return httpx.Response(200, json={"data": {"ticket": {"status": "error", "details": {"error": "DeviceNotRegistered"}}}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            await self.push.deliver_one(client)
            self.now += 901
            await self.push.deliver_one(client)
        with self.push.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM devices").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM outbox").fetchone()[0], 0)

    async def test_successful_receipt_is_not_sent_again(self):
        await self.push.enqueue(self.event, "Chat")
        def transport(request):
            if str(request.url).endswith("send"):
                return httpx.Response(200, json={"data": {"status": "ok", "id": "ticket"}})
            return httpx.Response(200, json={"data": {"ticket": {"status": "ok"}}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            await self.push.deliver_one(client)
            self.now += 901
            await self.push.deliver_one(client)
            await self.push.enqueue(self.event, "Chat")
            self.assertFalse(await self.push.deliver_one(client))

    async def test_backoff_and_expiry(self):
        await self.push.enqueue(self.event, "Chat")
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(503))) as client:
            self.assertTrue(await self.push.deliver_one(client))
            self.assertFalse(await self.push.deliver_one(client))
            self.now += 6
            self.assertTrue(await self.push.deliver_one(client))
            self.now += 86401
            self.assertFalse(await self.push.deliver_one(client))

    async def test_rotation_and_removal_cancel_pending_push(self):
        await self.push.enqueue(self.event, "Chat")
        old_item = self.push.next_item()
        self.push.register(self.subscription.model_copy(update={"token": "ExpoPushToken[rotated-token-12345]"}))
        self.push.record(old_item, error="DeviceNotRegistered")
        with self.push.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM devices").fetchone()[0], 1)
        self.assertIsNone(self.push.next_item())
        await self.push.enqueue({**self.event, "run_id": "run-2"}, "Chat")
        self.push.unregister("profile-1")
        self.assertIsNone(self.push.next_item())

    async def test_expired_subscription_does_not_receive_new_tasks(self):
        self.now += 61 * 86400
        await self.push.enqueue(self.event, "Chat")
        self.assertIsNone(self.push.next_item())

    async def test_credentials_failure_is_not_a_success(self):
        await self.push.enqueue(self.event, "Chat")
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"data": {
            "status": "error", "details": {"error": "InvalidCredentials"}}}))) as client:
            await self.push.deliver_one(client)
        with self.push.database() as db:
            self.assertEqual(db.execute("SELECT error FROM devices").fetchone()[0], "InvalidCredentials")
        await self.push.enqueue({**self.event, "run_id": "run-2"}, "Chat")
        self.assertIsNone(self.push.next_item())

    async def test_chinese_title(self):
        self.push.register(self.subscription.model_copy(update={"locale": "zh-CN"}))
        await self.push.enqueue(self.event, "\u4e2d\u6587\u4f1a\u8bdd")
        def transport(request):
            self.assertEqual(json.loads(request.content)["title"], "\u4e2d\u6587\u4f1a\u8bdd \u00b7 \u4efb\u52a1\u5b8c\u6210")
            return httpx.Response(200, json={"data": {"status": "ok", "id": "ticket"}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            await self.push.deliver_one(client)

    async def test_chat_names_stay_bound_to_their_navigation_targets(self):
        names = {"chat-1": "mobile", "chat-2": "Another project " * 12}
        for session_id, title in names.items():
            await self.push.enqueue({**self.event, "session_id": session_id}, title)
        payloads = []
        def transport(request):
            payloads.append(json.loads(request.content))
            return httpx.Response(200, json={"data": {"status": "ok", "id": f"ticket-{len(payloads)}"}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            self.assertTrue(await self.push.deliver_one(client))
            self.assertTrue(await self.push.deliver_one(client))
            self.assertFalse(await self.push.deliver_one(client))
        self.assertEqual({value["data"]["sessionId"] for value in payloads}, set(names))
        for payload in payloads:
            data = payload["data"]
            self.assertEqual(payload["title"], names[data["sessionId"]][:120] + " \u00b7 Task complete")
            self.assertEqual(data["profileId"], "profile-1")
            self.assertEqual(data["serverIdentity"], "server-1")

    async def test_pending_notification_uses_latest_registered_language(self):
        self.push.register(self.subscription.model_copy(update={"locale": "zh-CN"}))
        await self.push.enqueue(self.event, "mobile")
        self.push.register(self.subscription.model_copy(update={"locale": "en"}))
        def transport(request):
            payload = json.loads(request.content)
            self.assertEqual(payload["title"], "mobile \u00b7 Task complete")
            self.assertEqual(payload["body"], "The agent finished this task.")
            return httpx.Response(200, json={"data": {"status": "ok", "id": "ticket"}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            self.assertTrue(await self.push.deliver_one(client))

    async def test_registration_validation(self):
        app = FastAPI()
        app.include_router(router(self.push, lambda: True, lambda: "server-1"))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            body = self.subscription.model_dump()
            self.assertEqual((await client.put("/api/mobile-push/subscriptions", json=body)).status_code, 200)
            self.assertEqual((await client.put("/api/mobile-push/subscriptions", json={**body, "token": "https://unsafe"})).status_code, 422)
            self.assertEqual((await client.put("/api/mobile-push/subscriptions", json={**body, "server_identity": "other"})).status_code, 409)
            self.assertEqual((await client.delete("/api/mobile-push/subscriptions/profile-1")).status_code, 200)


if __name__ == "__main__":
    unittest.main()
