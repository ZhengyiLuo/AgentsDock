import asyncio, json, os, sys
from pathlib import Path
import uvicorn

sys.path.insert(0, os.environ["QA_SERVER"])
import agent_server as server

root = Path(os.environ["QA_ROOT"])
assert server.STATE_DIR.resolve() == root / "state"
assert server.SERVER_ADMIN_ROOT.resolve().is_relative_to(root)


@server.app.middleware("http")
async def audit(req, nxt):
    path = req.url.path
    capture = (
        path.startswith("/api/admin/codex/provider")
        or path.startswith("/api/admin/provider-models")
        or path.startswith("/api/admin/provider-accounts")
        or path.startswith("/api/provider-accounts/")
        or path.startswith("/api/sessions")
        and req.method in ("POST", "PATCH")
    )
    data = await req.json() if capture and req.method in ("POST", "PATCH") else {}
    response = await nxt(req)
    if os.environ.get("QA_LEGACY") and req.url.path in (
        "/api/health",
        "/api/runtime/catalog",
    ):
        from starlette.responses import JSONResponse

        body = json.loads(b"".join([chunk async for chunk in response.body_iterator]))
        body.get("capabilities", {}).pop("provider_accounts_v1", None)
        body.pop("provider_accounts", None)
        return JSONResponse(body, status_code=response.status_code)
    if capture:
        with (root / "ops.jsonl").open("a") as f:
            print(
                json.dumps(
                    {
                        "method": req.method,
                        "path": path,
                        "status": response.status_code,
                        "id": data.get("provider_account_id")
                        or req.query_params.get("provider_account_id"),
                        "native": not req.headers.get("origin")
                        and not req.headers.get("sec-fetch-mode"),
                    }
                ),
                file=f,
            )
    return response


async def run():
    await server.STORE.load()
    await server.STORE.create(
        server.CreateSessionRequest(
            title="Old default", backend="codex", cwd=str(root / "workspace")
        )
    )
    await uvicorn.Server(
        uvicorn.Config(
            server.app, host="127.0.0.1", port=int(sys.argv[1]), log_level="warning"
        )
    ).serve()


asyncio.run(run())
