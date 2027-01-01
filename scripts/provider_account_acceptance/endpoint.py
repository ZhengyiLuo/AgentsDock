from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
import json, secrets, time, uuid


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def wire(self, status, model=None):
        self.server.records.append(
            (self.command, self.path, status, model, time.monotonic())
        )

    def respond(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def permitted(self):
        return (
            self.headers.get("Authorization") == "Bearer " + self.server.key
            and not self.server.revoked
        )

    def do_GET(self):
        auth = self.permitted()
        self.wire(200 if auth else 401)
        self.respond(
            200,
            {
                "object": "list",
                "data": [
                    {"id": self.server.model, "object": "model", "owned_by": "fixture"}
                ],
            },
        ) if auth else self.respond(
            401,
            {"error": {"message": "fixture key rejected", "type": "invalid_api_key"}},
        )

    def do_POST(self):
        request = json.loads(
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
        )
        auth = self.permitted()
        model = request.get("model")
        self.wire(200 if auth else 401, model)
        if not auth:
            return self.respond(
                401,
                {
                    "error": {
                        "message": "fixture key rejected",
                        "type": "invalid_api_key",
                    }
                },
            )
        if model != self.server.model:
            return self.respond(400, {"error": {"message": "fixture model mismatch"}})
        if not self.server.release.wait(timeout=60):
            return self.respond(503, {"error": {"message": "second endpoint did not receive a request"}})
        out = [
            {
                "type": "message",
                "id": "msg_" + uuid.uuid4().hex,
                "role": "assistant",
                "phase": "final_answer",
                "status": "completed",
                "content": [
                    {
                        "type": "output_text",
                        "text": self.server.name + " endpoint answered",
                        "annotations": [],
                    }
                ],
            }
        ]
        res = {
            "id": "resp_" + uuid.uuid4().hex,
            "object": "response",
            "created_at": int(time.time()),
            "status": "in_progress",
            "output": [],
        }
        events = [
            {"type": "response.created", "response": res},
            {"type": "response.output_item.added", "output_index": 0, "item": out[0]},
            {"type": "response.output_item.done", "output_index": 0, "item": out[0]},
            {
                "type": "response.completed",
                "response": {
                    **res,
                    "status": "completed",
                    "output": out,
                    "usage": {"input_tokens": 5, "output_tokens": 3, "total_tokens": 8},
                },
            },
        ]
        body = "".join(
            "data: " + json.dumps(event) + "\n\n" for event in events
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        self.server.completed.append(time.monotonic())


def start(name, *, hold_response=False):
    endpoint = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    endpoint.name = name
    endpoint.model = "model-" + name.lower()
    endpoint.key = "fixture-" + secrets.token_hex(16)
    endpoint.revoked = False
    endpoint.records = []
    endpoint.completed = []
    endpoint.release = Event()
    if not hold_response:
        endpoint.release.set()
    Thread(target=endpoint.serve_forever, daemon=True).start()
    return endpoint
