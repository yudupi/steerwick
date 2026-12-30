from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import sys
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from steerwick import SteerwickClient, SteerwickError, EventCursorExpiredError, schema


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.bodies.append(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        self.server.requests.append((self.path, self.headers))
        status, body, headers = self.server.responses.pop(0)
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    do_POST = do_GET
    do_PATCH = do_GET
    do_DELETE = do_GET


sse = {"Content-Type": "text/event-stream"}


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.requests, self.server.responses, self.server.bodies = [], [], []
        self.client = SteerwickClient("test-only", "http://localhost:%s" % self.server.server_port)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def test_generated_contract(self):
        spec = json.loads((Path(__file__).resolve().parents[2] / "openapi.json").read_text())
        self.assertEqual(schema.VERSION, spec["info"]["version"])
        self.assertEqual(schema.OPERATIONS, {
            op["operationId"]: (verb.upper(), route)
            for route, methods in spec["paths"].items() for verb, op in methods.items()
        })

    def test_unsafe_inputs(self):
        for arg in ("https://example.org", "http://localhost@external.test", "http://localhost/path"):
            with self.assertRaises(ValueError):
                SteerwickClient("test", arg)
        with self.assertRaises(ValueError):
            self.client.start_run({"prompt": "a"}, idempotency_key="key\nBad")
        with self.assertRaises(ValueError):
            self.client.get_run("../another")
        for file in [("bad\nname", b"text"), ("../name", b"x"), ("empty", b"")]:
            with self.assertRaises(ValueError):
                self.client.upload_file(file)

    def test_no_redirect_or_proxy(self):
        self.server.responses.append((302, b"", {"Location": "/other"}))
        with patch.dict(os.environ, HTTP_PROXY="http://127.0.0.1:1"):
            with self.assertRaises(SteerwickError) as ctx:
                self.client.get_monitor()
        self.assertEqual(ctx.exception.status, 302)
        self.assertEqual(len(self.server.requests), 1)
        self.assertEqual(self.server.requests[0][1].get("Authorization"), "Bearer test-only")

    def test_cursor_resume_and_partial_frame(self):
        self.server.responses.extend([
            (200, b': keepalive\r\n\r\ndata: {"seq":1,"runId":"id","type":"run.started"}\r\n\r\ndata: {"seq":2', sse),
            (200, b'{"status":"running"}', {}),
            (200, b'data: {"seq":2,\ndata: "runId":"id","type":"run.timed_out"}\n\n', sse),
        ])
        self.assertEqual([e["seq"] for e in self.client.stream_events("id")], [1, 2])
        self.assertEqual(self.server.requests[-1][0], "/v1/runs/id/stream?after=1")

    def test_expired_cursor(self):
        self.server.responses.append((410, b'{"code":"CURSOR_EXPIRED","error":"lost"}', {}))
        with self.assertRaises(EventCursorExpiredError) as ctx:
            next(self.client.stream_events("id", after=99))
        self.assertEqual(ctx.exception.after, 99)
        self.assertEqual(len(self.server.requests), 1)

    def test_mutations_are_never_retried(self):
        self.server.responses.append((503, b'{"error":"busy"}', {"Retry-After": "3"}))
        with self.assertRaises(SteerwickError) as ctx:
            self.client.start_run({"prompt": "hi"})
        self.assertEqual(ctx.exception.retry_after_seconds, 3)
        self.assertEqual(len(self.server.requests), 1)

    def test_sequential_chat_uses_last_revision_and_unique_retry_keys(self):
        self.server.responses.extend([
            (201, b'{"id":"C1","revision":1}', {}),
            (200, b'{"runId":"R1","run":{"id":"R1","threadId":"T1","finishedAt":"now"}}', {}),
            (200, b'{"id":"C1","latestRunId":"R1","revision":4}', {}),
            (202, b'{"runId":"R2","run":{"id":"R2","threadId":"T1","pendingRequests":1}}', {}),
        ])
        chat = self.client.create_conversation({"persist": True})
        self.assertEqual(chat.send("first")["id"], "R1")
        self.assertEqual(chat.send("second")["pendingRequests"], 1)
        bodies = self.server.bodies
        self.assertEqual(json.loads(bodies[1]), {"prompt": "first", "expectedRevision": 1})
        self.assertEqual(json.loads(bodies[3]), {"prompt": "second", "expectedRevision": 4})
        keys = {self.server.requests[i][1]["Idempotency-Key"] for i in (0, 1, 3)}
        self.assertEqual(len(keys), 3)
        self.assertNotIn(None, keys)

    def test_receipt_and_explicit_key_without_an_unauthorized_read(self):
        self.server.responses.extend([
            (201, b'{"id":"C1","revision":2}', {}),
            (202, b'{"runId":"R1","run":{"id":"R1","status":"running"}}', {}),
        ])
        chat = self.client.create_conversation({"persist": True}, idempotency_key="new")
        result = chat.send("work", idempotency_key="start")
        self.assertEqual(result, {"id": "R1", "status": "running"})
        self.assertEqual([h["Idempotency-Key"] for _, h in self.server.requests], ["new", "start"])
        with self.assertRaises(ValueError):
            chat.send("no starts", timeout=0)
        with self.assertRaises(ValueError):
            chat.send("no starts", idempotency_key="")

    def test_chat_stream_is_pinned_to_requested_run(self):
        self.server.responses.append((200, b'data: {"seq":1,"runId":"other","type":"run.completed"}\n\n', sse))
        with self.assertRaises(SteerwickError) as ctx:
            next(self.client.stream_conversation("C1", "R1"))
        self.assertEqual(ctx.exception.code, "EVENT_RUN_MISMATCH")
        self.assertEqual(self.server.requests[0][0], "/v1/conversations/C1/stream?after=0&runId=R1")

class SteerwickCompatibility(unittest.TestCase):
    def test_previous_class_names(self):
        from steerwick import CodexClient, CodexError
        self.assertIs(CodexClient, SteerwickClient)
        self.assertIs(CodexError, SteerwickError)
