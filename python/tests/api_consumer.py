"""Run only from the local Node fixture with synthetic workers and a temporary database."""
import sys
from contextlib import closing
from steerwick import SteerwickClient, SteerwickError, schema

client = SteerwickClient("local-test-token", sys.argv[1], timeout=5)
assert client.health()["status"] == "ok"
assert client.get_monitor()["serverVersion"] == schema.VERSION
assert client.get_capabilities()["providers"]["ollama"]["ready"]
assert client.get_session()["auth"] == "chatgpt"
assert len(client.list_providers()) == 2
assert client.list_models("ollama")[0]["selectable"]
assert client.list_models("openai", include_hidden=True)
assert client.list_skills() and client.list_integrations()
assert client.get_quota(refresh=True)["fiveHour"]["usedPercent"] == 17
assert client.get_quota_history(limit=1)["samples"]
with closing(client.stream_quota()) as stream:
    assert next(stream)["type"] == "quota.snapshot"

file = client.upload_file(("note.txt", b"hello"))
body = {"prompt": "hello", "interaction": "manual", "attachments": [{"uploadId": file["id"]}]}
run = client.start_run(body, idempotency_key="first")
rid = run["id"]
assert client.start_run(body, idempotency_key="first")["id"] == rid
assert client.get_run(rid)["pendingRequests"] == 1
assert client.wait(rid, timeout=2)["pendingRequests"]
pending = client.list_requests(rid)[0]
assert client.respond_to_request(rid, pending["id"], {"decision": "decline"})["pendingRequests"] == 0
assert client.steer_run(rid, "focus on the main point")["id"] == rid
assert client.cancel_run(rid)["status"] == "cancelled"
assert client.list_events(rid, limit=1)["hasMore"]
assert list(client.stream_events(rid))[-1]["type"] == "run.cancelled"
assert client.delete_upload(file["id"])["deleted"]
assert client.delete_run(rid, delete_log=True)["deleted"]

options = {"prompt": "read", "provider": "ollama", "contextWindow": 32768}
files = [("a.md", b"one"), ("b.txt", b"two")]
local = client.start_run_with_files(options, files, idempotency_key="second")
assert local["contextWindow"] == 32768
assert client.start_run_with_files(options, files, idempotency_key="second")["id"] == local["id"]
try:
    client.start_run_with_files(options, [("a.md", b"changed")], idempotency_key="second")
    raise AssertionError("Expected a conflict")
except SteerwickError as exc:
    assert (exc.status, exc.code) == (409, "IDEMPOTENCY_CONFLICT")
assert len(client.list_runs()) == 1
assert client.cancel_run(local["id"])["status"] == "cancelled"
assert client.delete_quota_history()["deleted"]
