"""Opt-in Expo alert delivery, independent of connected mobile clients.

Only chat titles and opaque navigation identifiers leave the server. Provider
output, server addresses and server credentials are never sent to Expo.
"""
from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
import time
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

EXPO_API = "https://exp.host/--/api/v2/push/"
TOKEN = re.compile(r"(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{10,200}\]\Z")
LEASE_SECONDS = 60 * 86400
MAX_PENDING = 2048
log = logging.getLogger(__name__)


class Subscription(BaseModel):
    token: str = Field(max_length=240)
    profile_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    server_identity: str = Field(min_length=1, max_length=200)
    locale: Literal["en", "zh-CN"] = "en"


def completion_key(event: dict) -> str | None:
    if (event.get("type") != "turn_finished" or event.get("exit_code") != 0
            or event.get("stopped") or event.get("is_error") or event.get("error")
            or event.get("imported") or str(event.get("run_id", "")).startswith("import_")
            or event.get("purpose") not in (None, "", "chat")):
        return None
    return "turn-complete:" + str(event.get("run_id") or event["seq"])


class MobilePush:
    def __init__(self, path: Path, *, clock=time.time):
        self.path = path
        self.clock = clock
        self.wake = asyncio.Event()
        self.task: asyncio.Task | None = None

    @contextmanager
    def database(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        db = sqlite3.connect(self.path, timeout=3)
        self.path.chmod(0o600)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS devices (
                    id TEXT PRIMARY KEY, token TEXT NOT NULL, identity TEXT NOT NULL,
                    locale TEXT NOT NULL, expires REAL NOT NULL, error TEXT);
                CREATE TABLE IF NOT EXISTS outbox (
                    device TEXT REFERENCES devices(id) ON DELETE CASCADE,
                    key TEXT, session TEXT NOT NULL, title TEXT NOT NULL,
                    created REAL NOT NULL, due REAL NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
                    ticket TEXT, done INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(device, key));
            """)
            with db:
                yield db
        finally:
            db.close()

    def register(self, value: Subscription) -> dict:
        if not TOKEN.fullmatch(value.token):
            raise ValueError("Invalid Expo push token")
        expires = self.clock() + LEASE_SECONDS
        with self.database() as db:
            db.execute("DELETE FROM devices WHERE expires < ?", (self.clock(),))
            if db.execute("SELECT COUNT(*) FROM devices").fetchone()[0] >= 100 and not db.execute(
                    "SELECT 1 FROM devices WHERE id=?", (value.profile_id,)).fetchone():
                raise ValueError("Mobile device limit reached")
            old = db.execute("SELECT token, identity FROM devices WHERE id=?", (value.profile_id,)).fetchone()
            if old and (old["token"] != value.token or old["identity"] != value.server_identity):
                db.execute("DELETE FROM outbox WHERE device=?", (value.profile_id,))
            db.execute("""INSERT INTO devices VALUES (?,?,?,?,?,NULL)
                ON CONFLICT(id) DO UPDATE SET token=excluded.token, identity=excluded.identity,
                locale=excluded.locale, expires=excluded.expires, error=NULL""",
                (value.profile_id, value.token, value.server_identity, value.locale, expires))
        return {"ok": True, "expires_at": expires}

    def unregister(self, profile_id: str):
        with self.database() as db:
            db.execute("DELETE FROM devices WHERE id=?", (profile_id,))

    def enqueue_sync(self, event: dict, title: str):
        key = completion_key(event)
        if key is None:
            return
        now = self.clock()
        with self.database() as db:
            db.execute("DELETE FROM devices WHERE expires < ?", (now,))
            db.execute("DELETE FROM outbox WHERE created < ?", (now - 86400,))
            count = db.execute("SELECT COUNT(*) FROM outbox WHERE done=0").fetchone()[0]
            devices = db.execute("SELECT id FROM devices WHERE error IS NULL").fetchall()
            if count + len(devices) > MAX_PENDING:
                log.warning("Mobile push queue capacity reached; notification omitted")
                return
            for device in devices:
                db.execute("INSERT OR IGNORE INTO outbox(device,key,session,title,created,due) VALUES(?,?,?,?,?,?)",
                           (device["id"], f"{event['session_id']}:{key}", event["session_id"], title[:120], now, now))

    async def enqueue(self, event: dict, title: str):
        if completion_key(event) is not None:
            await asyncio.to_thread(self.enqueue_sync, event, title)
            self.wake.set()

    def next_item(self):
        with self.database() as db:
            db.execute("DELETE FROM outbox WHERE created < ?", (self.clock() - 86400,))
            return db.execute("""SELECT o.*, d.token, d.identity, d.locale FROM outbox o
                JOIN devices d ON d.id=o.device WHERE o.done=0 AND o.due<=? AND d.expires>?
                AND d.error IS NULL ORDER BY o.due LIMIT 1""", (self.clock(), self.clock())).fetchone()

    def record(self, item, *, ticket=None, error=None, done=False):
        with self.database() as db:
            if error == "DeviceNotRegistered":
                db.execute("DELETE FROM devices WHERE id=? AND token=?", (item["device"], item["token"]))
                return
            if error in {"InvalidCredentials", "MismatchSenderId", "UNAUTHORIZED"}:
                db.execute("UPDATE devices SET error=? WHERE id=? AND token=?", (error, item["device"], item["token"]))
            delay = 900 if ticket else min(3600, 5 * 2 ** min(item["attempts"], 10))
            # Token rotation can replace a queued row during an HTTP request.
            db.execute("""UPDATE outbox SET attempts=attempts+1,due=?,ticket=COALESCE(?,ticket),done=?
                WHERE device=? AND key=? AND created=? AND EXISTS
                (SELECT 1 FROM devices WHERE id=? AND token=?)""",
                (self.clock() + delay, ticket, int(done or item["attempts"] >= 12), item["device"],
                 item["key"], item["created"], item["device"], item["token"]))
        if error:
            # Never log provider responses, titles or destination tokens.
            log.warning("Mobile push delivery status: %s", error)

    async def deliver_one(self, client: httpx.AsyncClient) -> bool:
        item = await asyncio.to_thread(self.next_item)
        if item is None:
            return False
        try:
            if item["ticket"]:
                response = await client.post(EXPO_API + "getReceipts", json={"ids": [item["ticket"]]})
            else:
                chinese = item["locale"] == "zh-CN"
                title = "\u4efb\u52a1\u5b8c\u6210" if chinese else "Task complete"
                body = "Agent \u5df2\u5b8c\u6210\u672c\u6b21\u4efb\u52a1\u3002" if chinese else "The agent finished this task."
                response = await client.post(EXPO_API + "send", json={
                    "to": item["token"], "title": f"{item['title']} \u00b7 {title}", "body": body,
                    "sound": "default", "priority": "high", "channelId": "task-completion", "ttl": 86400,
                    "data": {"profileId": item["device"], "serverIdentity": item["identity"],
                             "sessionId": item["session"], "level": "normal",
                             "notificationKey": f"{item['device']}:{item['identity']}:{item['key']}"},
                })
            if response.status_code == 429 or response.status_code >= 500:
                await asyncio.to_thread(self.record, item)
                return True
            response.raise_for_status()
            result = response.json().get("data", {})
            if item["ticket"]:
                result = result.get(item["ticket"], {})
            if result.get("status") == "ok":
                ticket = None if item["ticket"] else result.get("id")
                await asyncio.to_thread(self.record, item, ticket=ticket, done=bool(item["ticket"]))
            elif result.get("status") == "error":
                code = result.get("details", {}).get("error", "UnknownPushError")
                known = {"DeviceNotRegistered", "InvalidCredentials", "MismatchSenderId", "MessageTooBig", "MessageRateExceeded"}
                code = code if code in known else "UnknownPushError"
                await asyncio.to_thread(self.record, item, error=code, done=code != "MessageRateExceeded")
            else:
                await asyncio.to_thread(self.record, item)
        except httpx.HTTPStatusError as exc:
            await asyncio.to_thread(self.record, item, error="UNAUTHORIZED" if exc.response.status_code in (401, 403) else "PushRejected", done=True)
        except (httpx.RequestError, ValueError, TypeError, AttributeError):
            await asyncio.to_thread(self.record, item)
        return True

    async def run(self):
        async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
            while True:
                self.wake.clear()
                try:
                    if await self.deliver_one(client):
                        continue
                except Exception:
                    log.warning("Mobile push worker unavailable; retry deferred")
                with suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self.wake.wait(), timeout=15)

    def start(self):
        self.task = asyncio.create_task(self.run())

    async def close(self):
        if self.task:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task


def router(service: MobilePush, authenticated, server_identity) -> APIRouter:
    routes = APIRouter()

    @routes.put("/api/mobile-push/subscriptions")
    async def subscribe(value: Subscription):
        if not authenticated():
            raise HTTPException(503, "Mobile push requires server authentication")
        if value.server_identity != server_identity():
            raise HTTPException(409, "Server identity changed")
        try:
            return await asyncio.to_thread(service.register, value)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @routes.delete("/api/mobile-push/subscriptions/{profile_id}")
    async def unsubscribe(profile_id: str):
        if not authenticated():
            raise HTTPException(503, "Mobile push requires server authentication")
        await asyncio.to_thread(service.unregister, profile_id)
        return {"ok": True}

    return routes
