"""Run only from the local Node fixture with synthetic workers and a temporary database."""
import os
import sys
from contextlib import closing
from steerwick import SteerwickClient, SteerwickError, schema

client = SteerwickClient("local-test-token", sys.argv[1], timeout=5)
assert client.health()["status"] == "ok"
assert client.get_monitor()["serverVersion"] == schema.VERSION
assert client.get_capabilities()["providers"]["ollama"]["ready"]
access = client.get_access()
assert access["owner"] and "runs:create" in access["scopes"]
assert access["workspaceRoots"] == [access["workspace"]]
assert access["sandbox"] == "read-only"
assert client.get_session()["auth"] == "chatgpt"
try:
    client.start_run({"prompt": "deny", "sandbox": "workspace-write"})
    raise AssertionError("Expected sandbox rejection")
except SteerwickError as exc:
    assert (exc.status, exc.code) == (403, "SANDBOX_DENIED")
assert len(client.list_providers()) == 2
assert client.list_models("ollama")[0]["selectable"]
assert client.list_models("openai", include_hidden=True)
assert client.list_skills() and client.list_integrations()
assert client.get_quota(refresh=True)["fiveHour"]["usedPercent"] == 17
assert client.get_quota_history(limit=1)["samples"]
with closing(client.stream_quota()) as stream:
    assert next(stream)["type"] == "quota.snapshot"

file = client.upload_file(("note.txt", b"hello"))
body = {"prompt": "hello", "workspace": ".", "sandbox": "read-only", "interaction": "manual", "attachments": [{"uploadId": file["id"]}]}
run = client.start_run(body, idempotency_key="first")
assert run["workspace"] == access["workspace"] and run["sandbox"] == "read-only"
rid = run["id"]
assert client.start_run(body, idempotency_key="first")["id"] == rid
assert client.get_run(rid)["pendingRequests"] == 1
assert client.get_run_activity(rid)["calls"] == []
assert client.wait(rid, timeout=2)["pendingRequests"]
pending = client.list_requests(rid)[0]
assert client.respond_to_request(rid, pending["id"], {"decision": "decline"})["pendingRequests"] == 0
assert client.steer_run(rid, "focus on the main point")["id"] == rid
assert client.cancel_run(rid)["status"] == "cancelled"
assert client.list_events(rid, limit=1)["hasMore"]
assert list(client.stream_events(rid))[-1]["type"] == "run.cancelled"
assert client.delete_upload(file["id"])["deleted"]
assert client.delete_run(rid, delete_log=True)["deleted"]

options = {"prompt": "read", "provider": "ollama", "contextWindow": 32768, "workspace": ".", "sandbox": "read-only"}
files = [("a.md", b"one"), ("b.txt", b"two")]
local = client.start_run_with_files(options, files, idempotency_key="second")
assert local["workspace"] == access["workspace"] and local["sandbox"] == "read-only"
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

chat = client.create_conversation({"provider": "ollama", "persist": True, "title": "Garden"})
assert chat.info["state"] == "empty"
assert client.list_conversations(provider="ollama")["conversations"][0]["id"] == chat.id
assert chat.update({"title": "Planting"})["title"] == "Planting"
started = chat.start_message("review notes", files=files, idempotency_key="planting-turn")
run_id = started["runId"]
assert chat.start_message("review notes", files=files, idempotency_key="planting-turn")["runId"] == run_id
assert chat.steer(run_id, "Only herbs")["runId"] == run_id
assert client.cancel_run(run_id)["status"] == "cancelled"
assert list(chat.stream(run_id))[-1]["type"] == "run.cancelled"
assert chat.refresh()["latestRunId"] == run_id
reopened = client.get_conversation(chat.id)
history = reopened.messages(limit=1)
assert history["messages"][0]["kind"] == "steer"
assert reopened.messages(older=history["olderCursor"])["messages"][0]["kind"] == "prompt"
assert not history["messages"][0]["contentAvailable"]
assert reopened.delete(delete_logs=True)["runsDeleted"] == 1


submitter = SteerwickClient(os.environ["STEERWICK_TEST_SUBMIT"], sys.argv[1], timeout=5)
receipt = submitter.start_run({"prompt": "submit only"}, idempotency_key="receipt")
assert set(receipt) == {"id", "status", "startedAt", "provider"}
cancelled = submitter.cancel_run(receipt["id"])
assert set(cancelled) == set(receipt) | {"finishedAt"}
assert submitter.start_run({"prompt": "submit only"}, wait_seconds=1, idempotency_key="receipt") == cancelled
try:
    submitter.get_run(receipt["id"])
    raise AssertionError("Expected result access to be denied")
except SteerwickError as exc:
    assert exc.status == 403
