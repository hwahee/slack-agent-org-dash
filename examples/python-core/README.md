# Python 외부 코어 (`py-echo`와 `testbed_core`)

코어를 Python으로 만드는 참조 구현입니다. 프로토콜은
[docs/testbed/external-core-protocol.md](../../docs/testbed/external-core-protocol.md)이고, 여기의 어댑터가 그것을
대신 처리합니다. Python 3.11 이상, 표준 라이브러리만(`asyncio`) 씁니다.

## 파일 구성

| 파일                      | 내용                                                                            |
| ------------------------- | ------------------------------------------------------------------------------- |
| `testbed_core/adapter.py` | 어댑터: stdio NDJSON JSON-RPC, 요청 처리, 알림, 공통 필드, 오류 변환            |
| `testbed_core/rng.py`     | `SeededRng` (Bun과 같은 sfc32, 프로토콜 §9)                                     |
| `testbed_core/faults.py`  | `FaultDecider` (Bun과 같은 판정 순서, 프로토콜 §9)                              |
| `echo_core.py`            | 예제 코어 `py-echo`: TCP echo, 결함 `delay`·`disconnect`·`corrupt`, `broadcast` |
| `index.ts`                | 선언(`defineExternalCore`): glue가 프로세스를 띄울 때 필요한 것만               |
| `smoke/py-echo.smoke.ts`  | MCP 스모크 시나리오                                                             |
| `tests/`                  | Python 단위 시험(`unittest`)                                                    |
| `*.integration.test.ts`   | Bun 시험: 언어 간 재현성, py-echo 통합(Python이 없으면 건너뜀)                  |

## 코어 작성 틀

`Core`를 상속해 아래를 정하고 `run(MyCore())`를 부르면 나머지는 어댑터가 합니다.

```python
from testbed_core import Action, Context, Core, CoreError, run


class Counter(Core):
    kind = "passive"            # 선언의 kind와 같아야 함
    title = "Counter"
    faults = ["error"]          # 적용하는 결함 종류
    config_schema = {           # 자기 필드만. autoStart·eventLevel·faults는 어댑터가 넣음
        "type": "object",
        "properties": {"step": {"type": "integer", "minimum": 1}},
        "required": ["step"],
    }

    def __init__(self) -> None:
        self.value = 0
        self.actions = {
            "bump": Action(
                title="Bump",
                description="value를 step만큼 올리고 새 값을 돌려줌",
                input_schema={"type": "object", "properties": {}},
                output_schema={"type": "object", "properties": {"value": {"type": "integer"}}, "required": ["value"]},
                handler=self.bump,
                mutating=True,
            )
        }

    def default_config(self, env):  # 부팅 기본값. <CORE_ID>_* 환경 변수만 보임
        return {"step": int(env.get("COUNTER_STEP", "1"))}

    async def bump(self, ctx: Context, input, caller):
        decision = ctx.decide({"op": "bump"})   # 적용하면 fault 알림까지 어댑터가 보냄
        if decision and decision.get("error"):
            raise CoreError("BUMP_FAILED", decision["error"])   # glue에서는 CORE_ERROR(502)
        self.value += ctx.config["step"]
        ctx.emit("counter.bumped", f"bumped to {self.value}", {"value": self.value}, actor=caller.get("actor"))
        return {"value": self.value}

    async def start(self): ...
    async def stop(self): ...
    async def reset(self):
        self.value = 0

    async def apply_config(self, config):      # running일 때만 불림
        return "applied"                       # 다음 start에 적용되면 "restart-required"

    def status(self):
        return {"endpoints": [], "counters": {"value": self.value}}


if __name__ == "__main__":
    run(Counter())
```

- `self.ctx`(`Context`): `emit(kind, summary, payload, level=, correlation_id=, latency_ms=, actor=)`(`kind`는
  `<core id>.`로 시작, `summary`는 반드시), `state(state, detail)`, `log(msg, level)`, `decide(selector,
correlation_id)`, `rng`(`SeededRng`, 모든 무작위는 이것으로), `config`, `replica_id`·`replica_index`·`replicas`,
  `run_id`, `env`.
- stdout은 프로토콜 전용입니다. `print`는 stderr로(`print(..., file=sys.stderr)`) 하거나 `ctx.log`를 씁니다.
  어댑터는 `initialize` 때 stderr에 한 줄(`testbed_core: <core> <replica> initialized (Python …, protocol 1)`)을 씁니다.
  stderr 최근 50줄은 `get_core_log`와 대시보드 복제 표에서 볼 수 있고, 마지막 줄들은 프로세스가 비정상 종료하면 `testbed.core.process.exited` 이벤트에 남습니다(비밀값은 가림).
- 처리하지 못한 예외는 JSON-RPC 오류(`data.code: 'INTERNAL'`)가 되고 traceback은 stderr로 갑니다. 프로세스는
  끝나지 않습니다. 제어면 코드(`VALIDATION_ERROR`, `CORE_NOT_RUNNING` 등)로 `CoreError`를 던지면 그 코드와 HTTP
  상태가 그대로 쓰입니다.
- seed는 `initialize`와 `runChanged`마다 새로 받고(복제마다 `<seed>:<replicaId>`), 그때마다 어댑터가 `rng`를 새로
  만들고 결함 횟수를 0으로 합니다. 같은 Run seed면 같은 결과입니다.
- 액션 입력의 최상위 속성 `replica`는 예약되어 있어 쓸 수 없습니다.

## 선언

```ts
// src/server/testbed/cores/counter/index.ts (테스트베드 레포의 cores/ 아래)
import { defineExternalCore } from '../../external/define';

export const counterCore = defineExternalCore({
  id: 'counter',
  kind: 'passive',
  title: 'Counter',
  command: ['python3', '-u', 'src/server/testbed/cores/counter/counter.py'],
  // 어댑터를 공통 런타임의 예제에서 가져다 씀
  env: { PYTHONPATH: 'examples/python-core' },
});
```

그리고 `src/server/testbed/cores/index.ts`의 `CORES`에 넣습니다. 명령은 서버의 작업 디렉터리(저장소 루트, 이미지에서는
`/app/dist`)에서 실행됩니다. 프로세스에는 `PATH`, `HOME`, `LANG`, `TZ`, `<CORE_ID>_*`, 선언의 `env`만 전달됩니다.
glue가 붙이는 설정 필드(`replicas`, `restart`, `maxRestarts` 등)와 환경 변수(`<CORE_ID>_REPLICAS` 등)는 프로토콜
§2.1입니다.

## py-echo 켜기

```bash
TESTBED_EXAMPLE_CORES=py-echo PY_ECHO_REPLICAS=2 bun run dev
```

| 변수                      | 기본        | 설명                                                       |
| ------------------------- | ----------- | ---------------------------------------------------------- |
| `TESTBED_EXAMPLE_CORES`   | (비움)      | `py-echo`를 넣으면 등록. 비우면 매니페스트에 없음          |
| `PY_ECHO_PORT`            | `40002`     | 복제 `rN`은 `PY_ECHO_PORT + N`. `0`이면 복제마다 임의 포트 |
| `PY_ECHO_REPLICAS`        | `1`         | 복제 수(1–7, 포트 40002–40008)                             |
| `PY_ECHO_MAX_CHUNK_BYTES` | `65536`     | 이 크기를 넘는 조각을 받으면 연결을 닫음                   |
| `PY_ECHO_BIND_HOST`       | `127.0.0.1` | 데이터면 바인딩. 컨테이너에서는 `0.0.0.0`                  |
| `PY_ECHO_PUBLIC_HOST`     | `localhost` | 엔드포인트 주소(`tcp://<host>:<port>`)에 쓰는 호스트       |

외부 코어에는 `TESTBED_BIND_HOST`가 전달되지 않으므로(프로토콜 §2) 바인딩 주소는 `PY_ECHO_BIND_HOST`로 따로 줍니다.

## 원격 워커로 돌리기 (`py-echo-remote`)

같은 `echo_core.py`를 원격 워커로 돌립니다(프로토콜 §7.2). 코어 코드는 바꾸지 않습니다. 테스트베드는 프로세스를
띄우지 않고, 워커가 스스로 떠서 `/testbed/workers`에 붙습니다.

```bash
TESTBED_EXAMPLE_CORES=py-echo-remote PY_ECHO_REMOTE_REPLICAS=2 bun run dev
```

```bash
cd examples/python-core && python3 -m testbed_core.worker echo_core.py --url ws://localhost:40000/testbed/workers --core py-echo-remote --name worker-a
```

| 인자·변수                    | 기본                   | 설명                                                                                |
| ---------------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `--url`                      | (필수)                 | `ws://` 또는 `wss://` `…/testbed/workers`                                           |
| `--core`                     | (필수)                 | 워커 코어의 id(`transport: 'worker'`로 선언한 것)                                   |
| `--replica`                  | 비어 있는 가장 앞 자리 | 붙을 자리(`r0`, `r1`, …)                                                            |
| `--name`                     | 호스트 이름            | 대시보드·이벤트에 나오는 워커 이름                                                  |
| `TESTBED_CONTROL_TOKEN`      | –                      | 있으면 `Authorization: Bearer`로 보냄(인자로 받지 않음: 프로세스 목록에 남지 않게)  |
| `PY_ECHO_REMOTE_PORT`        | `40002`                | 데이터면 포트. 워커마다 머신이 달라 `replicaIndex`를 더하지 않음. `0`이면 임의 포트 |
| `PY_ECHO_REMOTE_BIND_HOST`   | `0.0.0.0`              | 데이터면 바인딩                                                                     |
| `PY_ECHO_REMOTE_PUBLIC_HOST` | 호스트 이름            | 워커가 알리는 엔드포인트 주소의 호스트                                              |
| `PY_ECHO_REMOTE_REPLICAS`    | `1`                    | **테스트베드 쪽** env: 기다릴 자리 수                                               |

- 워커는 자기 프로세스의 env를 씁니다(glue가 띄우지 않으므로 프로토콜 §2의 전달 규칙이 없음). 코어 설정의 env 접두사는
  코어 id에서 나옵니다(`py-echo-remote` → `PY_ECHO_REMOTE_*`). 이벤트 kind도 코어 id로 시작합니다(`py-echo-remote.data.echoed`).
- **재접속**: 연결이 끊기면 1초부터 2배씩 최대 30초 간격으로 다시 붙고, 붙어 있던 자리로 돌아갑니다. 끊긴 동안은 코어를
  멈춥니다(다시 붙으면 glue가 `start`를 보냄).
- **끝내기**: 닫기 코드 4410(테스트베드 종료, 자리 없어짐) → 종료 코드 0. 4400·4404(잘못된 `hello`, 그런 워커 코어 없음)와
  HTTP 401·403(토큰) → 사유를 stderr에 쓰고 종료 코드 2. 4409(자리가 참) → 재접속 간격으로 다시 시도.

### docker compose

`compose.yaml`은 테스트베드(이 저장소의 이미지, `TESTBED_EXAMPLE_CORES=py-echo-remote`, `PY_ECHO_REMOTE_REPLICAS=2`)와
워커 둘(`Dockerfile.worker`, `python:3.12-slim`)을 띄웁니다. 저장소 루트에서:

```bash
cp examples/python-core/.env.example examples/python-core/.env
```

```bash
docker compose -f examples/python-core/compose.yaml up -d --build
```

```bash
set -a; . examples/python-core/.env; set +a; bun run testbed:smoke --url http://localhost:40010
```

```bash
docker compose -f examples/python-core/compose.yaml down
```

- `.env`의 `TESTBED_CONTROL_TOKEN`을 바꿔 씁니다. 워커는 같은 머신이 아니므로(compose 네트워크) 토큰이 있어야 붙습니다.
- 대시보드는 `http://localhost:40010`입니다. 워커의 데이터면(`tcp://worker:40002`)은 compose 네트워크 안에서만 닿으므로,
  밖에서 돌린 스모크의 `py-echo-remote` 시나리오는 데이터면 단계를 건너뛰고 그 이유를 보고합니다.
- 워커는 `restart: unless-stopped`라서 테스트베드가 다시 뜨면(4410으로 끝났다가) 다시 붙습니다.
- 스모크는 워커 둘이 붙어 대시보드의 `py-echo-remote`가 `running`이 된 뒤에 돌립니다. 워커는 테스트베드가 뜬 뒤 몇 초 안에 스스로 붙습니다. 그 전에 돌리면 공통 점검("every core runs again after stop → start → reset")이 실패합니다. CI는 `GET /testbed/api/status`로 기다립니다(`.github/workflows/ci.yml`의 `compose` job).

### 다른 머신의 워커

- 테스트베드에 `TESTBED_CONTROL_TOKEN`을 설정하고, 워커에도 같은 값을 env로 줍니다. 토큰이 없으면 테스트베드는 같은 머신에서 온
  워커만 받습니다(다른 곳은 403).
- 토큰이 네트워크를 지나가므로 `wss://`(TLS 종단을 둔 프록시 뒤의 테스트베드)를 권장합니다. 워커 실행기는 `wss://`를 표준
  `ssl`로 검증합니다.
- `<접두사>_PUBLIC_HOST`를 제품이 닿는 그 머신의 주소로 줍니다. 대시보드와 매니페스트의 엔드포인트가 이 주소입니다.

## 시험

```bash
bun run test:python
```

```bash
bun test examples
```

```bash
TESTBED_EXAMPLE_CORES=py-echo PY_ECHO_REPLICAS=2 bun run testbed:smoke
```

- `bun run test:python`: 어댑터의 메시지 처리, 예외 → `INTERNAL`, 결함 판정, py-echo 단위 동작, WebSocket 클라이언트
  (핸드셰이크, 마스킹, 조각 프레임, ping/pong, 닫기 코드)와 워커 실행기(재접속 간격, 4410·4400·4409·401).
- `bun test`의 Python 시험(언어 간 재현성, py-echo 통합, `worker.integration.test.ts`의 워커 실행기 둘과 stdio·워커의
  결함 순서 비교)은 `python3`(3.11 이상)이 없으면 건너뜁니다. `TESTBED_REQUIRE_PYTHON=1`이면 실패합니다(CI).

## 테스트베드 이미지에 Python 넣기

기본 이미지에는 Python이 없습니다. 외부 코어를 쓰는 테스트베드는 자기 `Dockerfile`의 런타임 단계에 `python3`를
설치하고 `examples/`(와 자기 코어의 Python 파일)를 서버 작업 디렉터리 아래로 복사합니다.

```dockerfile
FROM oven/bun:1.4.2-slim AS runtime
WORKDIR /app
ENV APP_ENV=production
ENV PORT=40000
ENV TESTBED_BIND_HOST=0.0.0.0

# Python 외부 코어: python3(Debian bookworm은 3.11)과 코어 파일
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/dist ./dist
COPY --from=build /app/migrations ./migrations
# 명령은 작업 디렉터리(/app/dist) 기준이므로 그 아래에 둠
COPY --from=build /app/examples ./dist/examples

# py-echo를 켜는 경우
ENV TESTBED_EXAMPLE_CORES=py-echo
ENV PY_ECHO_BIND_HOST=0.0.0.0

EXPOSE 40000 40001 40002
WORKDIR /app/dist
CMD ["bun", "index.js"]
```
