"""The WebSocket client and the worker runner (docs/spec.md §11 M22), against
a small WebSocket server written here: handshake, masking, fragments,
ping/pong, close codes, reconnect waits, 4410 and 4400."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import struct
import sys
import unittest
from typing import Awaitable, Callable

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from testbed_core import Core  # noqa: E402
from testbed_core.websocket import (  # noqa: E402
    GUID,
    OP_CLOSE,
    OP_CONTINUATION,
    OP_PING,
    OP_PONG,
    OP_TEXT,
    ConnectionClosed,
    HandshakeError,
    accept_key,
    apply_mask,
    connect,
    encode_frame,
)
from testbed_core.worker import Worker, backoff, on_close  # noqa: E402


def server_frame(opcode: int, payload: bytes, fin: bool = True) -> bytes:
    """A frame as a server sends it (not masked)."""
    head = bytearray([(0x80 if fin else 0) | opcode])
    if len(payload) < 126:
        head.append(len(payload))
    else:
        head.append(126)
        head += struct.pack("!H", len(payload))
    return bytes(head) + payload


async def read_client_frame(reader: asyncio.StreamReader) -> tuple[int, bytes, bool]:
    first, second = await reader.readexactly(2)
    assert second & 0x80, "a client frame must be masked"
    length = second & 0x7F
    if length == 126:
        (length,) = struct.unpack("!H", await reader.readexactly(2))
    elif length == 127:
        (length,) = struct.unpack("!Q", await reader.readexactly(8))
    key = await reader.readexactly(4)
    return first & 0x0F, apply_mask(await reader.readexactly(length), key), True


Script = Callable[[asyncio.StreamReader, asyncio.StreamWriter, dict[str, str]], Awaitable[None]]


class FakeGlue:
    """Accepts WebSocket connections and runs one script per connection, in order."""

    def __init__(self, scripts: list[Script], status: int = 101) -> None:
        self.scripts = scripts
        self.status = status
        self.connections = 0
        self.headers: list[dict[str, str]] = []
        self.server: asyncio.AbstractServer | None = None

    async def start(self) -> str:
        self.server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        port = self.server.sockets[0].getsockname()[1]
        return f"ws://127.0.0.1:{port}/testbed/workers"

    async def stop(self) -> None:
        if self.server is not None:
            self.server.close()

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        head = (await reader.readuntil(b"\r\n\r\n")).decode("latin-1")
        headers = {}
        for line in head.split("\r\n")[1:]:
            if ":" in line:
                name, value = line.split(":", 1)
                headers[name.strip().lower()] = value.strip()
        self.headers.append(headers)
        if self.status != 101:
            body = b"Unauthorized"
            writer.write(f"HTTP/1.1 {self.status} No\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
            await writer.drain()
            writer.close()
            return
        accept = base64.b64encode(hashlib.sha1((headers["sec-websocket-key"] + GUID).encode()).digest()).decode()
        writer.write(
            (
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode()
        )
        await writer.drain()
        script = self.scripts[min(self.connections, len(self.scripts) - 1)]
        self.connections += 1
        try:
            await script(reader, writer, headers)
        except (asyncio.IncompleteReadError, ConnectionError):
            pass


def close_with(code: int, reason: str = "") -> Script:
    """Reads the hello, then closes with `code`."""

    async def script(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, headers: dict[str, str]) -> None:
        opcode, payload, _ = await read_client_frame(reader)
        assert opcode == OP_TEXT and json.loads(payload)["method"] == "hello"
        writer.write(server_frame(OP_CLOSE, struct.pack("!H", code) + reason.encode()))
        await writer.drain()
        await asyncio.sleep(0.05)
        writer.close()

    return script


def initialize_then_drop() -> Script:
    """Reads the hello, sends initialize, reads the answer, then drops the TCP connection."""

    async def script(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, headers: dict[str, str]) -> None:
        await read_client_frame(reader)
        params = {
            "protocolVersion": "1",
            "coreId": "w",
            "replicaId": "r1",
            "replicaIndex": 1,
            "replicas": 2,
            "seed": "s",
            "runId": None,
        }
        writer.write(server_frame(OP_TEXT, json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params}).encode()))
        await writer.drain()
        _, answer, _ = await read_client_frame(reader)
        assert json.loads(answer)["id"] == 1
        writer.close()

    return script


class WebSocketTest(unittest.TestCase):
    def test_accept_key_from_rfc_6455(self) -> None:
        self.assertEqual(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")

    def test_client_frames_are_masked_with_the_length_in_7_16_or_64_bits(self) -> None:
        key = b"\x01\x02\x03\x04"
        frame = encode_frame(OP_TEXT, b"Hi", key)
        self.assertEqual(frame[:2], bytes([0x81, 0x82]))
        self.assertEqual(frame[2:6], key)
        self.assertEqual(apply_mask(frame[6:], key), b"Hi")
        self.assertEqual(encode_frame(OP_TEXT, b"x" * 126, key)[1], 0x80 | 126)
        self.assertEqual(encode_frame(OP_TEXT, b"x" * 70000, key)[1], 0x80 | 127)
        self.assertEqual(len(encode_frame(OP_TEXT, b"x" * 70000, key)), 2 + 8 + 4 + 70000)

    def test_fragments_ping_pong_and_the_close_code(self) -> None:
        async def script(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, headers: dict[str, str]) -> None:
            writer.write(server_frame(OP_TEXT, b"hel", fin=False))
            writer.write(server_frame(OP_PING, b"are you there"))
            writer.write(server_frame(OP_CONTINUATION, b"lo", fin=True))
            await writer.drain()
            opcode, payload, _ = await read_client_frame(reader)
            self.assertEqual((opcode, payload), (OP_PONG, b"are you there"))
            opcode, payload, _ = await read_client_frame(reader)
            self.assertEqual((opcode, json.loads(payload)), (OP_TEXT, {"echo": "hello"}))
            writer.write(server_frame(OP_CLOSE, struct.pack("!H", 4410) + "gone".encode()))
            await writer.drain()
            opcode, payload, _ = await read_client_frame(reader)
            self.assertEqual((opcode, payload[:2]), (OP_CLOSE, struct.pack("!H", 4410)))

        async def go() -> None:
            glue = FakeGlue([script])
            url = await glue.start()
            ws = await connect(url, {"Authorization": "Bearer t"})
            self.assertEqual(await ws.recv(), "hello")
            await ws.send_text(json.dumps({"echo": "hello"}))
            with self.assertRaises(ConnectionClosed) as caught:
                await ws.recv()
            self.assertEqual((caught.exception.code, caught.exception.reason), (4410, "gone"))
            self.assertEqual(glue.headers[0]["authorization"], "Bearer t")
            await glue.stop()

        asyncio.run(go())

    def test_a_refused_upgrade_is_a_handshake_error_with_the_status(self) -> None:
        async def go() -> None:
            glue = FakeGlue([], status=401)
            url = await glue.start()
            with self.assertRaises(HandshakeError) as caught:
                await connect(url)
            self.assertEqual(caught.exception.status, 401)
            await glue.stop()

        asyncio.run(go())


class EmptyCore(Core):
    kind = "passive"
    title = "empty"


class WorkerTest(unittest.TestCase):
    def test_backoff_and_close_codes(self) -> None:
        self.assertEqual([backoff(n) for n in range(1, 8)], [1, 2, 4, 8, 16, 30, 30])
        self.assertEqual([on_close(code) for code in (4410, 4400, 4404, 4409, 4408, 1006)], ["exit", "fatal", "fatal", "retry", "retry", "retry"])

    def run_worker(self, scripts: list[Script], status: int = 101, replica: str | None = None) -> tuple[int, list[float], str, FakeGlue]:
        waits: list[float] = []
        stderr = io.StringIO()

        async def sleep(seconds: float) -> None:
            waits.append(seconds)

        async def go() -> tuple[int, FakeGlue]:
            glue = FakeGlue(scripts, status)
            url = await glue.start()
            worker = Worker(EmptyCore(), url=url, core_id="w", replica=replica, name="wk", token="t", env={}, stderr=stderr, sleep=sleep)
            code = await asyncio.wait_for(worker.run(), 10)
            await glue.stop()
            return code, glue

        code, glue = asyncio.run(go())
        return code, waits, stderr.getvalue(), glue

    def test_4410_ends_with_0(self) -> None:
        code, waits, _, glue = self.run_worker([close_with(4410, "the testbed is shutting down")])
        self.assertEqual((code, waits, glue.connections), (0, [], 1))
        self.assertEqual(glue.headers[0]["authorization"], "Bearer t")

    def test_4400_ends_with_2_and_the_reason_on_stderr(self) -> None:
        code, waits, stderr, _ = self.run_worker([close_with(4400, "no hello within 5000ms")])
        self.assertEqual((code, waits), (2, []))
        self.assertIn("no hello within 5000ms", stderr)

    def test_401_ends_with_2(self) -> None:
        code, _, stderr, _ = self.run_worker([], status=401)
        self.assertEqual(code, 2)
        self.assertIn("TESTBED_CONTROL_TOKEN", stderr)

    def test_4409_retries_with_growing_waits(self) -> None:
        code, waits, _, glue = self.run_worker([close_with(4409), close_with(4409), close_with(4410)])
        self.assertEqual((code, waits, glue.connections), (0, [1, 2], 3))

    def test_after_a_session_that_worked_it_comes_back_to_its_slot_after_1_s(self) -> None:
        code, waits, _, glue = self.run_worker([initialize_then_drop(), close_with(4410)])
        self.assertEqual((code, waits), (0, [1]))

    def test_it_comes_back_to_the_slot_it_had(self) -> None:
        hellos: list[dict] = []

        async def capture_hello(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, headers: dict[str, str]) -> None:
            _, payload, _ = await read_client_frame(reader)
            hellos.append(json.loads(payload)["params"])
            writer.write(server_frame(OP_CLOSE, struct.pack("!H", 4410)))
            await writer.drain()

        code, _, _, _ = self.run_worker([initialize_then_drop(), capture_hello])
        self.assertEqual(code, 0)
        self.assertEqual(hellos[0].get("replicaId"), "r1")
        self.assertEqual(hellos[0]["worker"]["name"], "wk")


if __name__ == "__main__":
    unittest.main()
