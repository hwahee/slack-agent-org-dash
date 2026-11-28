"""A small WebSocket client (RFC 6455) on the standard library, for remote
workers (docs/testbed/external-core-protocol.md §7.2, §10).

What a worker needs and no more: the opening handshake (with extra headers,
`ws://` and `wss://`), masked text frames out, text/binary/continuation
frames in (fragments joined), answering pings with pongs, and the closing
handshake with its code and reason.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import ssl
import struct
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlsplit

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

OP_CONTINUATION = 0x0
OP_TEXT = 0x1
OP_BINARY = 0x2
OP_CLOSE = 0x8
OP_PING = 0x9
OP_PONG = 0xA

#: The largest message accepted (the glue's limit is the same, protocol §7.2).
MAX_MESSAGE_BYTES = 1024 * 1024


class HandshakeError(Exception):
    """The server did not switch protocols (e.g. 401 without the token, 403 from another machine)."""

    def __init__(self, status: int, reason: str) -> None:
        super().__init__(f"HTTP {status}: {reason}")
        self.status = status
        self.reason = reason


class ConnectionClosed(Exception):
    """The connection closed; `code` is 1006 when it ended without a close frame."""

    def __init__(self, code: int, reason: str) -> None:
        super().__init__(f"closed {code} {reason}".strip())
        self.code = code
        self.reason = reason


def accept_key(key: str) -> str:
    """The `Sec-WebSocket-Accept` a server must answer to `key`."""
    return base64.b64encode(hashlib.sha1((key + GUID).encode("ascii")).digest()).decode("ascii")


def encode_frame(opcode: int, payload: bytes, mask_key: Optional[bytes] = None, fin: bool = True) -> bytes:
    """One frame. A client masks every frame (`mask_key`: 4 bytes, random when None)."""
    head = bytearray([(0x80 if fin else 0) | opcode])
    length = len(payload)
    if length < 126:
        head.append(0x80 | length)
    elif length < 1 << 16:
        head.append(0x80 | 126)
        head += struct.pack("!H", length)
    else:
        head.append(0x80 | 127)
        head += struct.pack("!Q", length)
    key = mask_key if mask_key is not None else os.urandom(4)
    head += key
    return bytes(head) + apply_mask(payload, key)


def apply_mask(payload: bytes, key: bytes) -> bytes:
    """XOR with the 4-byte key (masking and unmasking are the same)."""
    if not payload:
        return b""
    repeated = (key * (len(payload) // 4 + 1))[: len(payload)]
    return (int.from_bytes(payload, "big") ^ int.from_bytes(repeated, "big")).to_bytes(len(payload), "big")


@dataclass
class Frame:
    fin: bool
    opcode: int
    payload: bytes


async def read_frame(reader: asyncio.StreamReader) -> Frame:
    """One frame from the server (unmasked; a masked one is unmasked too)."""
    first, second = await reader.readexactly(2)
    length = second & 0x7F
    if length == 126:
        (length,) = struct.unpack("!H", await reader.readexactly(2))
    elif length == 127:
        (length,) = struct.unpack("!Q", await reader.readexactly(8))
    if length > MAX_MESSAGE_BYTES:
        raise ConnectionClosed(1009, f"frame of {length} bytes is over the limit")
    key = await reader.readexactly(4) if second & 0x80 else None
    payload = await reader.readexactly(length)
    if key is not None:
        payload = apply_mask(payload, key)
    return Frame(fin=bool(first & 0x80), opcode=first & 0x0F, payload=payload)


def close_payload(payload: bytes) -> tuple[int, str]:
    """A close frame's code and reason (1005 when it has none)."""
    if len(payload) < 2:
        return 1005, ""
    (code,) = struct.unpack("!H", payload[:2])
    return code, payload[2:].decode("utf-8", errors="replace")


class WebSocket:
    """An open client connection."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._reader = reader
        self._writer = writer
        self._lock = asyncio.Lock()
        self.closed: Optional[ConnectionClosed] = None

    async def send_text(self, text: str) -> None:
        await self._send(OP_TEXT, text.encode("utf-8"))

    async def _send(self, opcode: int, payload: bytes) -> None:
        if self.closed is not None:
            raise self.closed
        async with self._lock:
            self._writer.write(encode_frame(opcode, payload))
            await self._writer.drain()

    async def recv(self) -> str:
        """The next message as text (binary decoded as UTF-8). Raises `ConnectionClosed`."""
        parts: list[bytes] = []
        size = 0
        while True:
            try:
                frame = await read_frame(self._reader)
            except (asyncio.IncompleteReadError, ConnectionError) as error:
                self.closed = ConnectionClosed(1006, f"connection lost: {error}")
                self._writer.close()
                raise self.closed from None
            except ConnectionClosed as error:
                await self.close(error.code, error.reason)
                raise
            if frame.opcode == OP_PING:
                await self._send(OP_PONG, frame.payload)
                continue
            if frame.opcode == OP_PONG:
                continue
            if frame.opcode == OP_CLOSE:
                code, reason = close_payload(frame.payload)
                if self.closed is None:
                    # Echo the close, then end the connection.
                    try:
                        async with self._lock:
                            self._writer.write(encode_frame(OP_CLOSE, frame.payload[:2]))
                            await self._writer.drain()
                    except ConnectionError:
                        pass
                    self.closed = ConnectionClosed(code, reason)
                self._writer.close()
                raise self.closed
            if frame.opcode in (OP_TEXT, OP_BINARY, OP_CONTINUATION):
                size += len(frame.payload)
                if size > MAX_MESSAGE_BYTES:
                    await self.close(1009, "message over the limit")
                    raise ConnectionClosed(1009, "message over the limit")
                parts.append(frame.payload)
                if frame.fin:
                    return b"".join(parts).decode("utf-8", errors="replace")

    async def close(self, code: int = 1000, reason: str = "") -> None:
        """Sends the close frame (once) and ends the connection."""
        if self.closed is not None:
            return
        self.closed = ConnectionClosed(code, reason)
        try:
            async with self._lock:
                self._writer.write(encode_frame(OP_CLOSE, struct.pack("!H", code) + reason.encode("utf-8")[:123]))
                await self._writer.drain()
        except ConnectionError:
            pass
        self._writer.close()


async def connect(url: str, headers: Optional[dict[str, str]] = None, timeout: float = 10) -> WebSocket:
    """Opens `ws://` or `wss://` `url`; raises `HandshakeError` when the server refuses."""
    parts = urlsplit(url)
    if parts.scheme not in ("ws", "wss"):
        raise ValueError(f"not a ws:// or wss:// URL: {url}")
    secure = parts.scheme == "wss"
    host = parts.hostname or "localhost"
    port = parts.port or (443 if secure else 80)
    path = parts.path or "/"
    if parts.query:
        path += f"?{parts.query}"
    context = ssl.create_default_context() if secure else None
    reader, writer = await asyncio.wait_for(
        asyncio.open_connection(host, port, ssl=context, limit=MAX_MESSAGE_BYTES + 16), timeout
    )
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    default_port = 443 if secure else 80
    lines = [
        f"GET {path} HTTP/1.1",
        f"Host: {host}" + ("" if port == default_port else f":{port}"),
        "Upgrade: websocket",
        "Connection: Upgrade",
        f"Sec-WebSocket-Key: {key}",
        "Sec-WebSocket-Version: 13",
        *(f"{name}: {value}" for name, value in (headers or {}).items()),
    ]
    writer.write(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1"))
    await writer.drain()
    head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout)
    status_line, *header_lines = head.decode("latin-1").split("\r\n")
    status = int(status_line.split(" ")[1]) if len(status_line.split(" ")) > 1 else 0
    received = {}
    for line in header_lines:
        if ":" in line:
            name, value = line.split(":", 1)
            received[name.strip().lower()] = value.strip()
    if status != 101:
        length = int(received.get("content-length", "0") or 0)
        body = (await reader.readexactly(length)).decode("utf-8", errors="replace") if length else ""
        writer.close()
        raise HandshakeError(status, body or status_line)
    if received.get("sec-websocket-accept") != accept_key(key):
        writer.close()
        raise HandshakeError(status, "bad Sec-WebSocket-Accept")
    return WebSocket(reader, writer)
