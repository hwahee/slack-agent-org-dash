"""The worker runner: a core file run as a remote worker
(docs/testbed/external-core-protocol.md §7.2, §10).

    python3 -m testbed_core.worker echo_core.py \\
        --url ws://testbed.example:40000/testbed/workers \\
        --core py-echo-remote [--replica r1] [--name worker-a]

The same core file runs over stdio (the glue spawns it) or here; the core's
code does not change. The token comes from `TESTBED_CONTROL_TOKEN` (never an
argument, so it is not in the process list) and goes in `Authorization`.

Reconnects 1 s, 2 s, 4 s … (at most 30 s apart) after the connection ends.
Close 4410 (the testbed shut down, or the slot is gone) → exit 0. 4400/4404
(a bad hello, no such worker core) and HTTP 401/403 → the reason on stderr,
exit 2. 4409 (the slot is taken) → try again later, it may free up.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import runpy
import socket
import sys
from typing import Callable, Optional

from . import adapter as adapter_module
from .adapter import PROTOCOL_VERSION, Adapter, Core
from .websocket import ConnectionClosed, HandshakeError, WebSocket, connect

BACKOFF_FIRST = 1.0
BACKOFF_MAX = 30.0

#: The glue said not to come back.
GONE = 4410
#: Fixing these needs a person (a wrong core name, another protocol version).
FATAL = {4400, 4404}
#: The slot is taken; it may free up.
SLOT_TAKEN = 4409


def backoff(attempt: int) -> float:
    """Seconds to wait before attempt `attempt` (1, 2, …): 1, 2, 4, … up to 30."""
    return min(BACKOFF_FIRST * 2 ** (attempt - 1), BACKOFF_MAX)


def on_close(code: int) -> str:
    """`exit` (0), `fatal` (2) or `retry` for a close code."""
    if code == GONE:
        return "exit"
    if code in FATAL:
        return "fatal"
    return "retry"


def load_core(path: str) -> Core:
    """Runs the core file as `__main__`; its `run(MyCore())` hands the core over."""
    found: list[Core] = []
    adapter_module._run_hook = found.append
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(path)))
        runpy.run_path(path, run_name="__main__")
    finally:
        adapter_module._run_hook = None
    if not found:
        raise SystemExit(f"{path} did not call run(core)")
    return found[0]


class Worker:
    """One core, one connection at a time, reconnecting."""

    def __init__(
        self,
        core: Core,
        *,
        url: str,
        core_id: str,
        replica: Optional[str],
        name: str,
        token: Optional[str],
        env: Optional[dict[str, str]] = None,
        stderr=None,
        sleep: Callable[[float], "asyncio.Future[None]"] = asyncio.sleep,  # type: ignore[assignment]
    ) -> None:
        self.url = url
        self.core_id = core_id
        self.asked = replica
        self.name = name
        self.token = token
        self.stderr = stderr or sys.stderr
        self.sleep = sleep
        self.ws: Optional[WebSocket] = None
        self.adapter = Adapter(core, env=env, write=self._write, stderr=self.stderr)
        self.adapter.ctx.transport = "worker"
        self._outgoing: "asyncio.Queue[str]" = asyncio.Queue()
        #: Close codes seen, in order (for tests and the log).
        self.closes: list[int] = []

    def _write(self, line: str) -> None:
        self._outgoing.put_nowait(line.rstrip("\n"))

    def _log(self, text: str) -> None:
        print(f"testbed_core.worker: {text}", file=self.stderr, flush=True)

    def _hello(self, slot: Optional[str]) -> str:
        params = {
            "protocolVersion": PROTOCOL_VERSION,
            "coreId": self.core_id,
            "worker": {"name": self.name, "host": socket.gethostname()},
        }
        if slot is not None:
            params["replicaId"] = slot
        return json.dumps({"jsonrpc": "2.0", "method": "hello", "params": params})

    async def _pump(self, ws: WebSocket) -> None:
        while True:
            line = await self._outgoing.get()
            await ws.send_text(line)

    async def _session(self, slot: Optional[str]) -> tuple[ConnectionClosed, bool]:
        """One connection: the close, and whether the glue got as far as `initialize`."""
        headers = {} if self.token is None else {"Authorization": f"Bearer {self.token}"}
        ws = await connect(self.url, headers)
        self.ws = ws
        # Anything the core said while it was cut off is stale.
        while not self._outgoing.empty():
            self._outgoing.get_nowait()
        await ws.send_text(self._hello(slot))
        pump = asyncio.create_task(self._pump(ws))
        initialized = False
        try:
            while True:
                text = await ws.recv()
                if not initialized and '"initialize"' in text:
                    initialized = json.loads(text).get("method") == "initialize"
                self.adapter.dispatch(text)
        except ConnectionClosed as closed:
            return closed, initialized
        finally:
            pump.cancel()
            self.adapter.cancel_pending()
            self.ws = None
            await self.adapter.disconnected()

    async def run(self) -> int:
        """Until the glue says gone (0) or something a person must fix (2)."""
        attempt = 0
        slot = self.asked
        while True:
            initialized = False
            try:
                closed, initialized = await self._session(slot)
            except HandshakeError as error:
                if error.status in (401, 403):
                    self._log(f"refused: {error} (TESTBED_CONTROL_TOKEN?)")
                    return 2
                self._log(f"refused: {error}")
                closed = ConnectionClosed(1006, str(error))
            except (OSError, asyncio.TimeoutError) as error:
                closed = ConnectionClosed(1006, f"cannot connect: {error}")
            self.closes.append(closed.code)
            decision = on_close(closed.code)
            if decision == "exit":
                self._log(f"closed {closed.code} {closed.reason}: done")
                return 0
            if decision == "fatal":
                self._log(f"closed {closed.code}: {closed.reason}")
                return 2
            # Back to the slot it had; after 4409 to the one it was told (or any).
            had = self.adapter.ctx.replica_id if self.adapter.ctx.core_id else None
            slot = self.asked if closed.code == SLOT_TAKEN else (had or self.asked)
            # A session that worked starts the waits over; failures in a row double them.
            attempt = 1 if initialized else attempt + 1
            wait = backoff(attempt)
            self._log(f"closed {closed.code} {closed.reason}; again in {wait:.0f}s")
            await self.sleep(wait)


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python3 -m testbed_core.worker", description=__doc__.split("\n\n")[0])
    parser.add_argument("core_file", help="the core's file, e.g. echo_core.py (the same file runs over stdio)")
    parser.add_argument("--url", required=True, help="ws:// or wss:// …/testbed/workers")
    parser.add_argument("--core", required=True, help="the worker core's id, e.g. py-echo-remote")
    parser.add_argument("--replica", help="the slot to take, e.g. r1 (default: the first free one)")
    parser.add_argument("--name", default=socket.gethostname(), help="this worker's name (default: the host name)")
    args = parser.parse_args(argv)
    core = load_core(args.core_file)

    async def go() -> int:
        worker = Worker(
            core,
            url=args.url,
            core_id=args.core,
            replica=args.replica,
            name=args.name,
            token=os.environ.get("TESTBED_CONTROL_TOKEN") or None,
        )
        return await worker.run()

    return asyncio.run(go())


if __name__ == "__main__":
    sys.exit(main())
