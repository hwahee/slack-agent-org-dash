# 외부 프로세스 코어 프로토콜

Bun 밖에서 도는 코어(Python, Java 등)와 glue가 주고받는 규약입니다. 로컬 자식 프로세스(stdio)는 `testbed-base` P4, 원격 워커 전송(WS)은 P5입니다.

## 1. 언제 쓰나

다음 경우에만 씁니다. 그 외에는 in-proc 코어([core-contract.md](core-contract.md))를 씁니다.

- 다른 언어 SDK가 필요함(예: Java 전용 클라이언트 라이브러리)
- Python 전용 모듈이 필요함
- 대량 연산
- Bun으로 낼 수 없는 성능

외부 코어를 쓰면 스펙의 "구성" 절에 위 이유 중 무엇인지 적습니다.

## 2. 선언 (glue 쪽)

외부 코어는 `defineExternalCore`로 선언하고, in-proc 코어와 같이 `src/server/testbed/cores/index.ts`의 목록에 넣습니다.

```ts
defineExternalCore({
  id: 'py-echo', // in-proc 코어와 같은 규칙
  kind: 'passive', // initialize 응답과 다르면 그 코어는 error
  title: 'Python TCP echo',
  command: ['python3', '-u', 'examples/python-core/echo_core.py'], // 저장소 루트 기준
  env: { NAME: 'value' }, // (선택) 프로세스에 더 넘길 고정 값
});
```

- 설정 스키마, 기본 설정, 액션, 결함 종류는 선언하지 않습니다. 프로세스가 `initialize` 응답으로 알립니다(§4.1).
- **전송** `transport`: `'stdio'`(기본, glue가 `command`를 띄움, §7.1) 또는 `'worker'`(워커가 스스로 떠서 `/testbed/workers`에 붙음, §7.2). `worker`면 `command`·`env`를 쓰지 않습니다(있으면 선언 오류).

  ```ts
  defineExternalCore({
    id: 'py-echo-remote',
    kind: 'passive',
    title: 'Python TCP echo (워커)',
    transport: 'worker',
  });
  ```

- **프로세스에 넘기는 환경 변수**: `PATH`, `HOME`, `LANG`, `TZ`, 코어 접두사 변수(`<CORE_ID>_*` — id를 대문자로, `-`를 `_`로. 예: `PY_ECHO_PORT`), 선언의 `env`만 넘깁니다. `TESTBED_CONTROL_TOKEN` 같은 제어면 비밀값은 넘기지 않습니다.

### 2.1 glue가 붙이는 설정 필드

외부 코어의 설정에는 코어가 정한 필드 외에 glue가 읽는 필드가 붙습니다. 코어의 설정 스키마가 같은 이름을 쓰면 `initialize`를 거절합니다.

| 이름               | 타입                        | 기본         | 범위        | env                      | 재시작 필요 |
| ------------------ | --------------------------- | ------------ | ----------- | ------------------------ | ----------- |
| `replicas`         | int                         | `1`          | 1–16        | `<CORE_ID>_REPLICAS`     | 예          |
| `restart`          | `'never'` \| `'on-failure'` | `on-failure` | –           | `<CORE_ID>_RESTART`      | 아니오      |
| `maxRestarts`      | int                         | `5`          | 0–100       | `<CORE_ID>_MAX_RESTARTS` | 아니오      |
| `pingIntervalMs`   | int                         | `5000`       | 1000–60000  | –                        | 아니오      |
| `pingTimeoutMs`    | int                         | `3000`       | 100–30000   | –                        | 아니오      |
| `requestTimeoutMs` | int                         | `30000`      | 1000–300000 | –                        | 아니오      |
| `shutdownGraceMs`  | int                         | `5000`       | 0–60000     | –                        | 아니오      |

워커 코어는 `restart`·`maxRestarts`를 쓰지 않습니다(설정에 있어도 무시). `replicas`는 띄울 프로세스 수가 아니라 기다릴 자리 수입니다(§7.2).

`autoStart`, `eventLevel`, `faults`는 in-proc 코어와 같은 공통 필드이고, 코어의 스키마에 들어 있어야 합니다(참조 어댑터가 넣어 줌).

## 3. 메시지 형식

- JSON-RPC 2.0. 프레이밍은 줄 단위(NDJSON)이며, 메시지 하나가 한 줄입니다(UTF-8, 줄 안에 개행 없음). 한 줄은 최대 1 MiB입니다.
- 요청은 glue → 코어 방향뿐입니다. 코어 → glue는 알림(`id` 없음)만 보냅니다.
- `protocolVersion`은 `"1"`입니다.

## 4. glue → 코어 (요청)

| 메서드        | params                                                                                | result                                                                           |
| ------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `initialize`  | `{ protocolVersion, coreId, replicaId, replicaIndex, replicas, seed, runId \| null }` | `{ protocolVersion, kind, title, configSchema, defaultConfig, actions, faults }` |
| `applyConfig` | `{ config }`                                                                          | `{ result: 'applied' \| 'restart-required' }`                                    |
| `start`       | `{}`                                                                                  | `{}`                                                                             |
| `stop`        | `{}`                                                                                  | `{}`                                                                             |
| `reset`       | `{}`                                                                                  | `{}`                                                                             |
| `status`      | `{}`                                                                                  | `{ state, detail?, endpoints, counters, summary? }`                              |
| `action`      | `{ name, input, caller }`                                                             | 액션의 출력                                                                      |
| `runChanged`  | `{ runId \| null, seed }`                                                             | `{}`                                                                             |
| `shutdown`    | `{}`                                                                                  | `{}`. 응답한 뒤 코어가 스스로 종료                                               |

### 4.1 initialize

- `configSchema`, 액션의 `inputSchema`·`outputSchema`는 JSON Schema(draft 2020-12)입니다. glue는 이것을 검증기로 바꿔 설정과 액션 입력을 검증하고 매니페스트에 노출합니다.
- `defaultConfig`는 코어가 자기 환경 변수(`<CORE_ID>_*`)로 만든 부팅 기본값입니다. glue가 §2.1 필드를 합치고 검증합니다.
- `actions`: `{ [name]: { title, description, inputSchema, outputSchema, mutating, surfaces? } }`. 액션 입력 스키마의 최상위 속성 이름 `replica`는 예약되어 있어 쓸 수 없습니다(§6).
- `faults`: 지원하는 결함 종류 목록(`delay`, `error`, `disconnect`, `corrupt` 중).
- 다음 경우 glue는 그 복제를 `error`(`detail`에 이유)로 두고 시작하지 않습니다: `protocolVersion`이 다름 / `kind`가 선언과 다름 / §2.1 필드 이름을 씀 / 액션 입력이 `replica`를 씀 / 스키마가 JSON Schema가 아님 / 응답이 `requestTimeoutMs` 안에 오지 않음.
- 복제가 여럿이면 모든 복제의 `initialize` 응답이 같아야 합니다(`r0` 기준). 다르면 다른 복제를 `error`로 둡니다.

### 4.2 순서

```
spawn → initialize → applyConfig(검증된 설정) → [autoStart면] start
          … status(주기) · action · runChanged · applyConfig …
stop → (프로세스는 살아 있음) → start …
서버 종료 / 복제 수 변경 / 감시의 재시작 → shutdown → 종료
```

- `stop`은 데이터면을 닫을 뿐이고 프로세스는 유지합니다.
- 코어가 `running`이 아닐 때 받은 `applyConfig`는 저장만 하고 `applied`를 돌려줍니다.

### 4.3 seed

- `initialize`와 `runChanged`의 `seed`는 복제마다 다릅니다: `<Run 또는 부팅 seed>:<replicaId>`. 같은 Run seed면 같은 복제는 같은 결과를 냅니다.
- 코어는 seed를 받을 때마다 자기 PRNG를 다시 만들고 결함 규칙의 적용 횟수를 0으로 합니다.

### 4.4 오류

- JSON-RPC `error`로 돌려주고, `error.data.code`에 코드를 넣습니다.
  - 제어면 코드(`VALIDATION_ERROR`, `CORE_NOT_RUNNING` 등)면 glue는 그 코드와 HTTP 상태를 그대로 씁니다.
  - 그 밖의 코드는 `CORE_ERROR`(HTTP 502)로 바꾸고 `details.coreCode`에 원래 코드를 담습니다.
- 요청에 `requestTimeoutMs` 안에 응답이 없으면 glue는 그 호출을 `CORE_TIMEOUT`(HTTP 504)으로 실패시킵니다. 프로세스는 그대로 둡니다(감시가 판단).

## 5. 코어 → glue (알림)

| 메서드  | params                                                                  | 뜻                                                                            |
| ------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `event` | `{ kind, level, summary, payload, correlationId?, latencyMs?, actor? }` | 이벤트. `kind`는 `<core id>.`로 시작. 봉투의 나머지와 `replica`는 glue가 채움 |
| `fault` | `{ ruleId, effects, selector, correlationId? }`                         | 결함을 적용함. glue가 `testbed.fault.injected` 이벤트로 바꿈                  |
| `state` | `{ state, detail? }`                                                    | 상태 변화. glue가 `testbed.core.state`(`replica` 포함)로 바꿈                 |
| `log`   | `{ level, msg }`                                                        | 로그. 이벤트로 남지 않음                                                      |

- glue는 `event`를 받을 때 비밀값 가림과 payload 크기 상한을 한 번 더 적용합니다. `kind` 접두사가 틀린 이벤트는 버리고 `warn` 로그를 남깁니다.
- `eventLevel`이 `info`면 glue가 `debug` 이벤트를 버립니다. 코어가 먼저 걸러도 됩니다.

## 6. 복제

- 설정 `replicas: N`이면 프로세스를 N개 띄웁니다. `replicaId`는 `r0`, `r1`, …, `replicaIndex`는 0부터입니다.
- 데이터면 포트는 코어가 `replicaIndex`로 정합니다(예: 기본 포트 + index. 기본 포트가 `0`이면 모두 임의 포트).
- 이벤트와 `testbed.core.state`에는 `replica`가 붙습니다.
- **전체 상태**: 복제들의 상태 중 다음 순서로 가장 앞에 오는 것입니다: `error` → `starting` → `stopping` → `stopped` → `idle` → `running`. 그래서 모두 `running`일 때만 `running`입니다. 전체 상태가 바뀌면 `replica` 없는 `testbed.core.state`가 나갑니다.
- **카운터**: 전체 카운터는 복제 카운터의 합입니다. 엔드포인트는 복제마다 따로 나열하고 `replica`를 붙입니다.
- `start`·`stop`·`reset`·`applyConfig`·`runChanged`는 모든 복제에 보냅니다.
- **액션**: 입력에 `replica`(예: `"r1"`)를 주면 그 복제에만, 없으면 모두에 보냅니다. 모두에 보낼 때 `replicas`가 1이면 출력을 그대로, 2 이상이면 `{ r0: 출력, r1: 출력, … }`으로 돌려줍니다. 한 복제라도 실패하면 그 복제의 자리에 `{ error: { code, message } }`를 담고, 전체 호출은 성공으로 봅니다. 없는 복제를 지정하면 `VALIDATION_ERROR`입니다.
- `replicas`를 바꾸면 `restart-required`이고, 다음 `stop` → `start`에서 프로세스를 늘리거나(새로 띄워 `initialize`) 줄입니다(뒤 번호부터 `shutdown`). 워커 코어는 자리를 늘리거나(새 자리는 `idle`로 워커를 기다림) 줄입니다(뒤 번호 자리의 워커에 `shutdown`, `shutdownGraceMs` 뒤 4410으로 닫기).

## 7. 전송

메시지(요청·알림·오류·seed·결함 판정)는 두 전송에서 같습니다. 제어 서비스·REST·MCP·대시보드는 전송을 따로 다루지 않고, 매니페스트의 `transport`(`'stdio'` | `'worker'`)로만 구별합니다.

### 7.1 로컬 자식 프로세스 (stdio, P4)

- glue가 `command`를 저장소 루트에서 띄웁니다.
- stdout은 프로토콜 전용입니다. JSON-RPC가 아닌 줄이나 1 MiB를 넘는 줄은 버리고 `warn` 로그를 남깁니다.
- stderr는 줄마다 `info` 로그로 흘려보내고, 복제마다 최근 50줄을 메모리에 둡니다(가림 적용). 대시보드, `get_core_log`, 종료 이벤트가 이것을 보여 줍니다.

### 7.2 원격 워커 (WebSocket, P5)

워커(다른 머신, 컨테이너 포함)가 스스로 떠서 glue에 붙습니다. 재접속은 워커 쪽 책임입니다.

- **엔드포인트**: `GET /testbed/workers`(WebSocket 업그레이드). 제어면 REST·MCP와 같은 HTTP 서버입니다.
- **인증**: `TESTBED_CONTROL_TOKEN`이 있으면 업그레이드 요청에 `Authorization: Bearer <token>`이 필요합니다(없거나 틀리면 HTTP 401, 업그레이드하지 않음). 토큰이 없으면 **루프백 주소(127.0.0.0/8, ::1)에서 프록시를 거치지 않고(`X-Forwarded-For` 없음) 온 연결만** 받고 나머지는 HTTP 403입니다. 같은 머신 밖(로컬 docker compose 포함)에서 붙어야 하면 토큰을 설정합니다. HTTP 거절도 `testbed.core.worker.rejected`(코드 401·403)로 남깁니다.
- **프레이밍**: WebSocket 텍스트 프레임 하나에 JSON-RPC 메시지 하나. 최대 1 MiB(넘으면 닫기 코드 1009). JSON-RPC가 아닌 메시지는 버리고 `warn` 로그를 남깁니다.
- **연결 순서**

  ```
  워커 → glue  hello { protocolVersion, coreId, replicaId?, worker: { name, host } }   (알림, 연결 후 5초 안)
  glue        자리 배정: replicaId를 주면 그 자리, 없으면 살아 있는 워커가 없는 가장 앞 자리
  glue → 워커  initialize { …, replicaId, replicaIndex, replicas, seed, runId }        (이후는 stdio와 같음)
               applyConfig → [그 코어가 running이어야 하면] start
  ```

- **닫기 코드**: 거절은 WebSocket 닫기 코드와 사유 문장(123바이트까지)으로 합니다. 거절마다 `testbed.core.worker.rejected`(warn, `remoteAddress`, 코드, 사유)를 남깁니다.

  | 코드 | 언제                                                                                                                                    | 워커가 할 일        |
  | ---- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
  | 4400 | 첫 메시지가 `hello`가 아님, 5초 안에 `hello`가 없음, `protocolVersion`이 다름, `hello`의 필드가 틀림, `initialize` 응답을 glue가 거절함 | 고친 뒤 다시        |
  | 4404 | 그런 코어가 없거나 `transport: 'worker'`가 아님                                                                                         | 고친 뒤 다시        |
  | 4408 | 응답 확인을 연속 3번 놓침(거절이 아님, 그 자리는 `disconnected`)                                                                        | 다시 붙어도 됨      |
  | 4409 | 지정한 자리에 이미 살아 있는 워커가 있음 / 그런 자리가 없음 / 빈 자리가 없음                                                            | 기다렸다 다시       |
  | 4410 | 서버 종료 또는 `replicas`를 줄여 그 자리가 없어짐                                                                                       | **재접속하지 않음** |

- **자리와 상태**
  - 부팅 때 자리 `replicas`개를 만들고 모두 `idle`(`detail: 'waiting for worker'`)로 둡니다. 전체 상태 규칙(§6)은 그대로이므로, 자리가 모두 차서 `running`이 되어야 전체가 `running`입니다.
  - 첫 워커의 `initialize` 응답이 그 코어의 스키마·기본 설정·액션·결함 종류가 됩니다. 그 뒤 워커의 응답이 다르면 그 워커를 4400으로 닫습니다(stdio의 "복제 응답이 다름"과 같은 규칙).
  - 워커가 붙기 전에는 설정 스키마를 모르므로, 매니페스트의 `configSchema`는 빈 객체, `actions`는 빈 목록, `state`는 `idle`입니다. 코어 필드의 설정 패치는 `CORE_NOT_RUNNING`("워커가 아직 붙지 않음")입니다. glue 필드(§2.1)는 바꿀 수 있습니다.
  - `start`·`stop`·`reset`은 붙어 있는 워커에 보냅니다. 비어 있는 자리는 마지막 `start`/`stop`을 기억했다가 워커가 붙으면 맞춥니다(아직 둘 다 없으면 설정의 `autoStart`).
- **끊김과 재접속**
  - 연결이 끊기거나 응답 확인을 연속 3번 놓치면(`unresponsive`, 4408로 닫음) 그 자리를 `error`(`detail: 'disconnected'`)로 두고 `testbed.core.worker.disconnected`를 남깁니다. 걸려 있던 요청은 `CORE_ERROR`(`details.coreCode: 'DISCONNECTED'`)로 실패합니다. 프로세스 재시작은 하지 않습니다.
  - 같은 자리로 다시 붙으면 `initialize` → `applyConfig` → 그 코어가 `running`이어야 하면 `start`까지 합니다.
  - 자리가 끊긴 채 `TESTBED_WORKER_GRACE_SEC`(기본 30초)를 넘기면 `testbed.core.worker.missing`(warn)을 한 번 남깁니다. 자리는 그대로 기다립니다.
- **로그**: 워커의 `log` 알림을 자리마다 최근 50건 보관합니다(가림 적용, `<level>: <msg>`). `get_core_log`가 이것을 돌려줍니다.
- **이벤트 시각**: 워커가 보낸 이벤트의 `ts`는 glue가 받은 시각입니다(워커 시계에 기대지 않음). `latencyMs`는 워커가 잰 값 그대로입니다.
- **데이터면 주소**: 워커가 `status`의 `endpoints`로 자기 주소를 알립니다. glue는 고치지 않습니다.

## 8. 감시 (supervisor)

복제마다 따로 감시합니다.

- `status` 응답의 `summary`(선택, 빈 객체 허용)는 숫자가 아닌 지금 값(상태 이름, UTC ISO 시각 등, 값은 문자열·숫자·불리언·null)입니다([core-contract.md](core-contract.md) §3). glue는 마지막 응답 확인의 값을 갖고 있으므로, 외부 코어의 status(`summary` 포함)는 `pingIntervalMs`(기본 5초)마다만 바뀝니다(그 코어의 이벤트가 오면 곧 다시 읽음). Python 어댑터의 `Core.status()` 기본값은 `summary: {}`이고, `py-echo`는 `lastConnectionAt`을 냅니다.
- **응답 확인**: `pingIntervalMs`마다 `status`를 보냅니다. `pingTimeoutMs` 안에 응답이 없으면 놓친 것으로 셉니다. 연속 3번 놓치면 `testbed.core.process.unresponsive`를 남기고 프로세스를 강제 종료(SIGKILL)한 뒤 비정상 종료로 처리합니다. 워커는 연결을 4408로 닫고 그 자리를 `disconnected`로 둡니다(§7.2).
- **비정상 종료**: 서버가 요청하지 않았는데 프로세스가 끝나면 `testbed.core.process.exited`(종료 코드, 시그널, stderr 마지막 20줄)를 남기고 복제를 `error`로 둡니다. 그 복제에 걸려 있던 요청은 `CORE_ERROR`(`details.coreCode: 'EXITED'`)로 실패합니다.
- **재시작**: `restart: 'on-failure'`면 1초부터 2배씩, 최대 30초 간격으로 다시 띄웁니다(`testbed.core.process.restarting`에 시도 횟수와 대기 시간). 다시 띄우면 `initialize` → `applyConfig` → 종료 전 상태가 `running`이었으면 `start`까지 합니다.
  - 재시작 횟수는 복제가 60초 동안 문제없이 `running`이면 0으로 돌아갑니다.
  - `maxRestarts`를 넘으면 더 띄우지 않고 `error`(`detail: 'restart limit reached'`)로 둡니다. 사람이나 에이전트가 `start`를 부르면 횟수를 0으로 하고 다시 띄웁니다.
  - `restart: 'never'`면 `error`로 두고, `start`를 부르면 다시 띄웁니다.
- **종료**: 서버 종료 때는 보일러플레이트의 graceful shutdown 흐름 안에서, 모든 코어를 `stop`한 뒤 복제마다 `shutdown`을 보냅니다. `shutdownGraceMs` 뒤에도 살아 있으면 SIGTERM, 다시 `shutdownGraceMs` 뒤 SIGKILL입니다. 서버가 끝난 뒤 남는 자식 프로세스는 없어야 합니다.
- **워커 코어의 차이**: 비정상 종료·재시작·`restart`·`maxRestarts`가 없습니다. 끊기면 자리를 비우고 워커가 다시 붙기를 기다립니다(§7.2). 종료는 `shutdown` → `shutdownGraceMs` 뒤 4410으로 닫기입니다. `hello`를 보내지 않은 연결도 서버 종료 때 4410으로 닫습니다.

### 8.1 예약된 이벤트

| kind                                | level | 언제                                                                                     |
| ----------------------------------- | ----- | ---------------------------------------------------------------------------------------- |
| `testbed.core.process.spawned`      | info  | 프로세스를 띄움(pid, 명령)                                                               |
| `testbed.core.process.exited`       | warn  | 서버가 요청하지 않은 종료                                                                |
| `testbed.core.process.restarting`   | warn  | 재시작 대기 시작                                                                         |
| `testbed.core.process.unresponsive` | warn  | 응답 확인을 연속 3번 놓침(워커: 연결을 닫음)                                             |
| `testbed.core.worker.connected`     | info  | 자리에 워커가 붙음(`worker.name`, `host`, `remoteAddress`)                               |
| `testbed.core.worker.disconnected`  | warn  | 워커 연결이 끊김(닫기 코드, 이유)                                                        |
| `testbed.core.worker.rejected`      | warn  | 워커 연결을 거절함(`remoteAddress`, 코드, 사유; `core`는 `testbed`, 코어 id는 payload에) |
| `testbed.core.worker.missing`       | warn  | 끊긴 자리가 `TESTBED_WORKER_GRACE_SEC`를 넘김(자리마다 한 번)                            |

`rejected`를 빼면 모두 `core`는 외부 코어의 id, `replica`는 해당 복제, `actor`는 `system`입니다.

## 9. 재현성

- 외부 코어의 무작위는 공통 런타임의 `SeededRng`과 **같은 알고리즘**으로 합니다. seed 문자열(UTF-8)의 sha256 앞 16바이트를 little-endian uint32 4개(a, b, c, d)로 읽어 sfc32를 초기화합니다. `next()`는 [0, 1) 실수(`t / 2^32`), `int(min, max)`는 `min + floor(next() * (max - min + 1))`입니다.
- 결함 판정도 공통 런타임의 `FaultDecider`와 같은 순서로 합니다: 규칙을 차례로 봄 → `times`를 채웠으면 건너뜀 → `match`가 안 맞으면 건너뜀 → `probability < 1`일 때만 `next()` 한 번(`>= probability`면 건너뜀) → 적용이면 `delayMs`가 범위일 때만 `int()` 한 번.
- 참조 어댑터는 이 둘을 구현하고, 같은 seed에서 Bun과 같은 값을 내는지 시험합니다.

## 10. 참조 구현

- `examples/python-core/`: Python 어댑터(`testbed_core`)와 예제 코어 `py-echo`. Python 3.11 이상, 표준 라이브러리만(`asyncio`) 씁니다. 자세한 사용법은 [examples/python-core/README.md](../../examples/python-core/README.md).
  - 코어는 `testbed_core.Core`를 상속해 `kind`, `title`, `faults`, `config_schema`(자기 필드만), `actions`(`Action(title, description, input_schema, output_schema, handler, mutating=True)`), `default_config(env)`, `start`/`stop`/`reset`/`apply_config`/`status`를 정하고 `run(MyCore())`를 부릅니다.
  - 어댑터가 맡는 것: NDJSON JSON-RPC 처리(요청마다 작업 하나, 느린 액션이 `status`를 막지 않음), 공통 필드(`autoStart`, `eventLevel`, `faults`)를 스키마와 기본값에 넣기, `running`이 아닐 때의 `applyConfig` 저장, seed를 받을 때마다 `SeededRng` 새로 만들기와 결함 횟수 초기화, `shutdown`.
  - 코어가 쓰는 것(`self.ctx`): `emit(kind, summary, payload, level=, correlation_id=, latency_ms=, actor=)`, `state()`, `log()`, `decide(selector, correlation_id)`(적용하면 `fault` 알림까지), `rng`, `config`, `replica_id`·`replica_index`, `env`.
  - 오류: `CoreError(code, message, details)`는 그 코드로, 그 밖의 예외는 `data.code: 'INTERNAL'`로 돌려주고 stderr에 traceback을 씁니다. 프로세스는 끝나지 않습니다.
  - 선언은 `examples/python-core/index.ts`(`defineExternalCore`, 명령 `python3 -u examples/python-core/echo_core.py`)이고, `TESTBED_EXAMPLE_CORES=py-echo`로 켭니다([architecture.md](architecture.md) §7).
- **워커 실행기** `python3 -m testbed_core.worker <코어 파일> --url <ws[s]://…/testbed/workers> --core <id> [--replica rN] [--name 이름]`(표준 라이브러리만, WebSocket 클라이언트는 `testbed_core/websocket.py`). 같은 코어 파일을 stdio와 워커 어느 쪽으로도 실행하고, 코어는 `self.ctx.transport`(`stdio` | `worker`)와 `self.ctx.env_prefix`로만 차이를 압니다.
  - 토큰은 `TESTBED_CONTROL_TOKEN` env에서 읽어 `Authorization`으로 보냅니다(인자로 받지 않음).
  - 재접속: 끊기면 1초부터 2배씩 최대 30초 간격으로 다시 붙고, 붙어 있던 자리로 돌아갑니다. 끊긴 동안은 코어를 멈춥니다. 4410 → 종료 코드 0, 4400·4404·HTTP 401·403 → 사유를 stderr에 쓰고 종료 코드 2, 4409 → 다시 시도.
  - 워커 코어의 env 접두사와 이벤트 kind는 코어 id에서 나옵니다(`py-echo-remote` → `PY_ECHO_REMOTE_*`, `py-echo-remote.data.echoed`). 워커는 자기 프로세스의 env를 씁니다(§2의 전달 규칙은 stdio만).
  - 예제 `py-echo-remote`(`TESTBED_EXAMPLE_CORES=py-echo-remote`)와 docker compose 예제는 [examples/python-core/README.md](../../examples/python-core/README.md)의 "원격 워커로 돌리기"입니다(`compose.yaml`, `Dockerfile.worker`).
- 다른 언어는 필요해질 때 추가합니다.
