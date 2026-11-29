# 검증

마일스톤은 그 마일스톤의 수용 기준을 모두 확인한 뒤에 끝냅니다.

## 1. 단계

| 단계       | 도구                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| 정적·단위  | `bun run check` (prettier → eslint → tsc → knip → test. CI와 같음)                                                        |
| 통합       | `bun test` — 코어를 in-memory 인스턴스로 띄워 실제 소켓으로 데이터면을 시험                                               |
| MCP 스모크 | `bun run testbed:smoke` — 인스턴스를 띄우고 MCP 클라이언트로 공통 점검, 스펙 수용 기준 시나리오, 액션 커버리지를 실행(§4) |
| UI 자동화  | `bun run test:ui` — Playwright + `TESTID`. 핵심 흐름과 락 상태(조작 비활성)(§5)                                           |
| 자기 사용  | 구현한 에이전트가 자기 `.mcp.json`에 테스트베드를 붙여 수용 기준을 직접 호출해 봄(권장)                                   |

## 2. 마일스톤별 완료 판정

| M   | 판정                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------- |
| M1  | 코어 단위·통합 테스트 통과, `bun run check` 통과                                                               |
| M2  | `bun run testbed:smoke` 통과(커버리지 포함)                                                                    |
| M3a | 배치안 2–3개를 냄(코드 없음), 사람이 한 안을 고르고 스펙 10.5·10.6과 2절에 반영 ([ui-design.md](ui-design.md)) |
| M3b | `bun run test:ui` 통과(계약 시험 + 장면 시험), 캡처(§6)와 별도 에이전트 검토 기록을 PR에 첨부                  |
| M4  | 이미지를 띄운 뒤 `bun run testbed:smoke --url` 통과, `docs/agent-usage.md` 존재                                |

## 3. 통합 테스트 규칙

- 데이터면 시험은 실제 소켓을 씁니다. 포트는 `0`(임의 포트)으로 열고, `status().endpoints`에서 실제 주소를 읽습니다. 고정 포트에 기대지 않습니다.
- 무작위가 끼는 시험은 seed를 고정합니다.
- 시간에 기대는 시험은 이벤트를 기다립니다(`waitFor`). `sleep`으로 기다리지 않습니다.
- 결함 주입은 종류마다 하나 이상의 시험을 둡니다.

### 3.1 Python이 필요한 시험

- 외부 코어의 Python 참조 구현(`examples/python-core/`)은 Python 3.11 이상이 있어야 시험할 수 있습니다.
  - `bun run test:python`: 어댑터와 py-echo의 Python 단위 시험(`examples/python-core/tests/`, `unittest`).
  - `bun test` 중 Python이 필요한 것(언어 간 재현성, py-echo 통합)은 `examples/python-core/python.ts`의 `describePython`으로 묶습니다. `python3`(3.11 이상)이 없으면 이유를 출력하고 건너뜁니다.
  - `TESTBED_REQUIRE_PYTHON=1`이면 건너뛰지 않고 실패합니다. CI는 이 값으로 `bun test`를 돌립니다.
  - 원격 워커: `bun run test:python`이 WebSocket 클라이언트와 워커 실행기(재접속 간격, 닫기 코드)를, `examples/python-core/worker.integration.test.ts`가 서버에 워커 실행기 둘을 붙여 echo·끊김·다시 붙음·서버 종료(4410, 종료 코드 0)와 stdio·워커의 결함 순서가 같은지를 봅니다.

## 4. MCP 스모크 — `bun run testbed:smoke`

구현은 `src/server/testbed/smoke/`(실행기), `scripts/testbed-smoke.ts`(명령)입니다.

### 4.1 실행 방식

| 명령                                 | 대상                                                                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run testbed:smoke`              | 빈 포트로 이 저장소의 서버를 자식 프로세스로 띄웁니다(`TESTBED_RUN_STORE=memory`, 코어 포트 `<CORE_ID>_PORT`는 모두 `0`). `/api/health/ready`가 200이 되면 시작하고, 끝나면 종료합니다. |
| `bun run testbed:smoke --url <base>` | 이미 떠 있는 인스턴스(로컬 `bun run dev` 또는 Docker 컨테이너). 시나리오는 이 체크아웃의 파일을 씁니다.                                                                                 |
| `--only <이름>`                      | 시나리오 하나만. 공통 점검은 그대로 돌고, 액션 커버리지는 `SKIP`입니다.                                                                                                                 |
| `--json <경로>`                      | 결과(공통 점검, 시나리오별 결과, 커버리지, `exitCode`)를 JSON으로 저장                                                                                                                  |

- `TESTBED_CONTROL_TOKEN` 환경 변수가 있으면 MCP와 에이전트·CI REST 호출에 Bearer로 보냅니다.
- 종료 코드: 모두 통과(건너뜀 포함) `0`, 하나라도 실패(커버리지 포함) `1`, 서버를 띄우지 못하거나 연결하지 못함 `2`.
- Docker 컨테이너를 대상으로 할 때는 데이터면 포트까지 열어야 합니다. 포트 블록 전체를 엽니다(예: `-p 40000-40009:40000-40009`, [ports.md](ports.md)).

### 4.2 순서

1. **공통 점검**(`common`, 모든 테스트베드에서 같음): 공통 도구 16개를 모두 한 번 이상 부르고, 두 세션 사이의 락 배타성(`LEASE_HELD`), 락 보유 중 사람 REST 조작의 423, `release_control` 뒤 해제를 확인합니다. 코어를 stop → start → reset 하므로 포트 `0`으로 연 데이터면은 새 포트가 됩니다.
2. **시나리오**: `src/server/testbed/cores/*/smoke/*.smoke.ts`와 예제 코어의 `examples/*/smoke/*.smoke.ts`를 시나리오 이름순으로 실행합니다. 예제 코어 시나리오는 `TESTBED_EXAMPLE_CORES`로 그 코어를 켜지 않으면 `requires`로 `SKIP`입니다. 시나리오마다 매니페스트를 새로 읽고(데이터면 주소가 바뀌었을 수 있음) 새 MCP 세션을 씁니다.
3. **액션 커버리지**: 매니페스트에서 MCP에 노출된 액션(`<core>_<action>`)이 건너뛰지 않은 시나리오에서 한 번 이상 불렸는지(`t.call`·`t.callError`) 확인합니다. 안 불린 액션이 있으면 실패입니다.

- 각 시나리오(공통 점검 포함)가 끝나면 통과·실패와 관계없이 정리합니다: 열린 Run이 있으면 그 시나리오의 세션으로 `end_run`, 모든 세션 `release_control` 후 세션 종료(`DELETE`), 연 TCP 연결 닫기.
- 시나리오 하나의 제한 시간은 기본 60초(`timeoutMs`로 바꿈)입니다. 넘으면 그때의 단계로 `FAIL`을 보고하고 정리 단계로 갑니다.

### 4.3 시나리오 형식

```ts
import { defineSmoke } from '@server/testbed/smoke';

export default defineSmoke({
  name: 'sample-echo', // 모든 시나리오에서 유일. 보고와 --only에 씀
  title: '보낸 바이트가 그대로 돌아오고 이벤트가 남음',
  spec: 'docs/spec.md §11 M3', // 근거가 된 수용 기준
  requires: { cores: ['sample'] }, // 매니페스트에 없으면 SKIP
  async run(t) {
    await t.call('start_run', { label: 'smoke:sample-echo' });
    const echo = await t.tcp(t.endpoint('sample', 'echo'));
    echo.send('hello');
    t.equal(await echo.receive(5), 'hello');
    await t.expectCheck({ kind: 'sample.data.echoed' }, { count: '==1' });
    await t.call('end_run', {});
  },
});
```

| `t`의 것                                          | 하는 일                                                                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `t.call(tool, input)`                             | MCP 도구 호출. `structuredContent`를 돌려줌. `isError`면 실패                                                           |
| `t.callError(tool, input, code)`                  | 오류가 나야 하는 호출. 오류 `{ code, message, details }`를 돌려줌. `code`가 다르거나 성공하면 실패                      |
| `await t.newSession(name?)`                       | 다른 MCP 세션(다른 에이전트 흉내). 같은 `call`·`callError`를 가짐                                                       |
| `t.rest(method, path, { body?, actor?, lease? })` | `/testbed/api` 아래 REST 호출. `actor`가 없으면 사람, `agent`·`ci`면 그 actor(토큰이 있으면 Bearer). `{ status, body }` |
| `t.manifest`, `t.endpoint(core, name)`            | 매니페스트와 데이터면 주소                                                                                              |
| `await t.tcp(url)`                                | TCP 클라이언트: `send(data)`, `receive(bytes, timeoutMs?)`(UTF-8), `receiveBytes(...)`, `closed(timeoutMs?)`, `close()` |
| `t.expectCheck(filter, expect)`                   | `check` 후 `pass`가 아니면 실패(일치한 이벤트 줄을 실패 메시지에 담음)                                                  |
| `t.waitFor(filter, count?, timeoutMs?)`           | `wait_for` 후 `timedOut`이면 실패. `after` 없이 부르면 부른 뒤의 이벤트만 셈                                            |
| `t.equal(a, b, message?)`, `t.ok(cond, message?)` | 단언(`equal`은 깊은 비교)                                                                                               |
| `t.note(text)`                                    | 결과 줄에 붙는 메모. 시험하는 쪽에서 할 수 없어 건너뛴 단계와 그 이유(예: 데이터면이 compose 네트워크 안에만 있음)      |

- 시나리오 파일은 `bun test` 대상이 아니고(`*.smoke.ts`), `knip.json`의 `entry`에 들어 있습니다(동적으로 불러오므로).
- 데이터면 동작이 이벤트를 남긴 뒤 응답하는 경우(예: 샘플 코어의 echo·close)에는 응답을 받은 뒤 바로 `t.expectCheck`로 셀 수 있습니다. 그렇지 않으면 커서(`after`)를 잡아 두고 `t.waitFor`로 기다립니다.

### 4.4 보고

시나리오마다 한 줄, 마지막에 커버리지와 합계를 씁니다.

```
PASS common (216ms)
PASS sample-broadcast (154ms)
FAIL sample-echo (12ms) at equal (echoed bytes): expected "HELLO", got "hello"
SKIP needs-nope (0ms) — requires core nope
PASS coverage (sample_broadcast)
total: 3 pass, 1 fail, 1 skip; coverage PASS
```

### 4.5 CI

- `ci.yml`의 `ci` job: `actions/setup-python`(3.11) → `bun run test:python` → `TESTBED_REQUIRE_PYTHON=1 bun test` → `bun run testbed:smoke` → 예제 코어를 켠 스모크(`TESTBED_EXAMPLE_CORES=py-echo PY_ECHO_REPLICAS=2 bun run testbed:smoke`).
- `compose` job(매 push): `examples/python-core/compose.yaml`로 테스트베드와 Python 워커 둘을 띄우고(임의 토큰을 `.env`에), 밖에서 `bun run testbed:smoke --url http://localhost:40000`을 돌린 뒤 `down`합니다. 이미지 push job과 따로입니다.
- 이미지 job(`main` push만): 이미지를 빌드하고(`load`), 컨테이너를 띄워(`-p 40000-40009:40000-40009`) `bun run testbed:smoke --url http://localhost:40000`이 통과해야 GHCR에 push합니다. 테스트베드 레포는 `IMAGE`와 포트 블록만 바꿉니다.

## 5. UI 자동화 — `bun run test:ui`

### 5.1 실행

- 설정은 `playwright.config.ts`, 실행 스크립트는 `scripts/test-ui.ts`. 시험 파일 이름은 `.e2e.ts`라 `bun test` 대상이 아닙니다. `@playwright/test`는 개발 의존성이고 Chromium만 씁니다.
- `bun run test:ui`는 아래 인스턴스를 빈 포트에 띄우고(`TESTBED_RUN_STORE=memory`, 코어 포트 `0`), 주소를 환경 변수로 넘겨 `playwright test`를 돌린 뒤 종료합니다. 뒤에 붙인 인자는 Playwright로 넘어갑니다(예: `bun run test:ui -- --project contract`, `bun run test:ui -g "lease"`). 서버를 띄우지 못하면 종료 코드 2입니다.

  | 인스턴스      | 서버                                                                                               | 코어                                        | 배치         | 주소 변수                     | 프로젝트                                         |
  | ------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------ | ----------------------------- | ------------------------------------------------ |
  | `main`        | `src/server/testbed/smoke/server.ts` + `e2e/testbed.ts`                                            | 이 레포의 `CORES`                           | 이 레포의 것 | `TESTBED_UI_URL`              | `contract`, `default-layout`, `sample`, `scenes` |
  | `observer`    | `e2e/fixtures/server.ts`(`FIXTURE_CORES=observer`)                                                 | 관찰 코어(`OBSERVER_TICK_MS=300`)           | 기본 배치    | `TESTBED_UI_OBSERVER_URL`     | `contract-observer`                              |
  | `observerAlt` | `e2e/fixtures/server.ts`(`observer`, `FIXTURE_LAYOUT=alt`)                                         | 관찰 코어                                   | 시험용 배치  | `TESTBED_UI_OBSERVER_ALT_URL` | `contract-observer-alt`                          |
  | `alt`         | `e2e/fixtures/server.ts`(`FIXTURE_LAYOUT=alt`)                                                     | 샘플 코어                                   | 시험용 배치  | `TESTBED_UI_ALT_URL`          | `contract-alt`, `alt-layout`                     |
  | `worker`      | `e2e/fixtures/server.ts`(`FIXTURE_CORES=worker`, `FAKE_REMOTE_REPLICAS=2`)                         | 샘플 코어 + 워커 코어 `fake-remote`(자리 2) | 기본 배치    | `TESTBED_UI_WORKER_URL`       | `external`(`worker.e2e.ts`)                      |
  | `workerIdle`  | `worker`와 같음(워커가 붙지 않음)                                                                  | 샘플 코어 + `fake-remote`(빈 자리 2)        | 기본 배치    | `TESTBED_UI_WORKER_IDLE_URL`  | `contract-worker`                                |
  | (`py`)        | `e2e/fixtures/server.ts`(`FIXTURE_CORES=none`, `TESTBED_EXAMPLE_CORES=py-echo PY_ECHO_REPLICAS=2`) | `py-echo` 복제 2                            | 기본 배치    | `TESTBED_UI_PY_URL`           | `external`                                       |

  테스트베드 레포에서는 `main`이 그 테스트베드의 코어·배치·어댑터라 계약 시험이 그 테스트베드에서 그대로 돕니다. 나머지는 공통 런타임의 자기 확인이라 다운스트림에서도 돌지만 테스트베드 코어·배치와 무관합니다.
  "기본 배치"(`FIXTURE_LAYOUT=default`)는 테스트베드의 `cores/layout.tsx`가 아니라 고정 진입점 `e2e/fixtures/default-layout/`(`<App layout={defaultLayout} />`, `cores/layout.css` 없이)입니다. 그래서 배치를 바꾼 테스트베드에서도 `default` 어댑터를 쓰는 프로젝트가 그대로 돕니다.

- `main`에는 테스트베드 소유 파일 `e2e/testbed.ts`의 준비(`setup.env`와, 서버를 띄우기 전에 한 번 부르는 `setup.prepare({ rootDir, tmpDir })`가 돌려준 env)를 더합니다. 상대 경로는 저장소 루트(서버의 작업 디렉터리) 기준이고, `tmpDir`은 서버를 멈출 때 지웁니다. 다른 인스턴스에는 더하지 않습니다. 타입과 합치는 함수는 `e2e/support/testbed-setup.ts`(공통 런타임)입니다.
- `py`는 `python3`(3.11 이상)이 있을 때만 뜹니다. 없으면 `external`의 시험은 건너뛰고(이유는 `TESTBED_UI_PYTHON_MISSING`), `TESTBED_REQUIRE_PYTHON=1`이면 실패합니다.
- 시험들은 인스턴스를 같이 쓰므로 하나씩(`workers: 1`) 돕니다. 시험마다 `e2e/support/fixtures.ts`의 `test`가 그 프로젝트의 인스턴스로 헬퍼를 맞추고(`onInstance(baseURL)`) 처음 상태로 되돌립니다(`e2e/helpers.ts`의 `resetTestbed`: 로컬 전용 경로로 락 강제 해제, 열린 Run 닫기, 코어마다 이벤트 레벨 `info`·결함 규칙 비우기·시작). 시험은 `@playwright/test`가 아니라 이 `test`를 씁니다.
- 제품과 에이전트 흉내는 브라우저 밖에서 합니다. 데이터면은 TCP(`tcp()`), 락과 설정은 REST(`api()`, `takeLease()`, actor `agent`)입니다.
- 선택자는 ARIA 우선(`getByRole`, `getByLabel`), 그다음 `TESTID`([../ui-automation.md](../ui-automation.md))입니다. 화면 언어는 `en-US`로 고정합니다.
- 페이지가 아직 모르는 변화를 만들어야 할 때(예: 저장 직전에 락이 걸림)는 `gateLiveUpdates(page)`로 `/testbed/ws` 메시지를 잠시 붙잡아 둡니다(`page.routeWebSocket`).
- CI(`ci.yml`의 `ci` job): 스모크 뒤에 `bunx playwright install --with-deps chromium`과 `TESTBED_REQUIRE_PYTHON=1 bun run test:ui`(모든 프로젝트). 실패하면 `playwright-report/`와 `test-results/`(실패 화면 캡처)를 아티팩트로 올립니다.

### 5.2 시험의 위치와 소유

| 위치                               | 소유        | 프로젝트                                                                                    | 내용                                                                                                                                                                                                                   |
| ---------------------------------- | ----------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e/contract/*.e2e.ts`            | 공통 런타임 | `contract`, `contract-observer`, `contract-observer-alt`, `contract-alt`, `contract-worker` | 계약 시험 0–10(§5.3). 배치를 모르고 어댑터로 찾아감                                                                                                                                                                    |
| `e2e/sample/*.e2e.ts`              | 공통 런타임 | `sample`                                                                                    | 샘플 코어의 동작(TCP echo → 로그, `broadcast` 수신, `disconnect`와 `testbed.fault.injected`, 검증 문장)                                                                                                                |
| `e2e/external/*.e2e.ts`            | 공통 런타임 | `external`                                                                                  | 외부 코어(복제 표, 재시작, 복제 로그, 액션 대상 선택. `py` 인스턴스)와 원격 워커(`worker.e2e.ts`, `worker` 인스턴스, 가짜 워커라 Python 없이 돎: 복제 표의 워커, 끊김과 다시 붙음, 워커 주소 복사, 통계의 복제별 보기) |
| `e2e/default-layout/*.e2e.ts`      | 공통 런타임 | `default-layout`(그리고 `contract-alt`에서 건너뜀을 보임)                                   | 기본 배치: 탭과 `?tab=`, 필터가 주소에 남음, 1024px 이상 세 열, 1024px 미만 사이드바와 상세 바텀시트                                                                                                                   |
| `e2e/fixtures/alt-layout/*.e2e.ts` | 공통 런타임 | `alt-layout`                                                                                | 시험용 배치(공통 위젯), `collectLockViolations`의 위반 보고, 장면 헬퍼                                                                                                                                                 |
| `e2e/scenes/*.e2e.ts`              | 테스트베드  | `scenes`                                                                                    | 장면 시험(§5.5). 이 저장소는 `README.md`만 둠. 비어 있어도 실패하지 않음(`--pass-with-no-tests`)                                                                                                                       |
| `e2e/layout/adapter.ts`            | 테스트베드  | —                                                                                           | `main`에 쓰는 어댑터. 기본은 `export { defaultAdapter as adapter } from './default-adapter';` 한 줄                                                                                                                    |

- 배치를 바꾼 테스트베드도 `e2e/default-layout/`을 지우지 않습니다. `adapter.id !== 'default'`면 파일 전체를 건너뛰므로 업스트림이 고쳐도 충돌하지 않습니다.
- 테스트베드 고유 화면의 시험은 `e2e/scenes/` 또는 그 밖의 테스트베드 소유 폴더에 둡니다. 공통 런타임 폴더(위 표의 공통 런타임 줄)는 고치지 않습니다.

### 5.3 배치 어댑터와 계약 시험

- 어댑터(`e2e/layout/types.ts`의 `LayoutAdapter`)는 배치마다 하나입니다. `id`(배치 모듈의 id), `open(page)`(`/`를 열고 첫 화면이 준비될 때까지), `reveal(page, target)`(그 기능을 화면에 보이게 하고 그 영역을 돌려줌)입니다. `RevealTarget`은 [../ui-automation.md](../ui-automation.md)의 표입니다. 기본 배치용은 `e2e/layout/default-adapter.ts`, 시험용 배치용은 `e2e/fixtures/alt-layout/adapter.ts`입니다.
- 프로젝트 옵션 `adapterName`(`testbed`·`default`·`alt`)이 시험의 `adapter` 픽스처를 고릅니다. `testbed`는 `e2e/layout/adapter.ts`입니다.
- 계약 시험은 코어와 무관한 공통 수단만으로 데이터를 만듭니다: Run 시작·종료, 락 획득·해제(REST, `X-Testbed-Actor: agent`), `POST /check`, 설정 패치. 코어별 확인은 매니페스트를 읽어 그 코어에 있는 것만 합니다(데이터면, UI 액션, 결함 종류).

  | #   | 계약                                                                                                                                          |
  | --- | --------------------------------------------------------------------------------------------------------------------------------------------- |
  | 0   | `<html data-layout>`이 `adapter.id`와 같음                                                                                                    |
  | 1   | 상태 바에 모든 코어. `connection` 영역에 MCP URL, 데이터면이 있는 코어면 그 주소                                                              |
  | 2   | REST로 Run 시작 → `POST /check` → `events` 영역에 두 행 → 고르면 `detail`에 payload. 필터 입력칸에 빠르게 쳐도 글자가 남음                    |
  | 3   | `runs` 영역에서 Run 시작 → 상태 바 → 종료 → 지난 Run 요약(`compact`만 있는 배치는 `events` 영역의 `testbed.run.ended`로 대신)                 |
  | 4   | 락 중 모든 영역의 보이는 `[data-operate]`가 모두 `aria-disabled="true"`. 편집 중 입력 보존 → 해제 후 "서버 값이 바뀜" → "내 입력 유지" → 저장 |
  | 4b  | 락 중 모든 영역을 열고 보이는 버튼을 모두 눌러도 조작 요청 0건, 페이지 오류 0건                                                               |
  | 5   | 잠김 중 저장 → 423 안내, 입력 보존                                                                                                            |
  | 6   | UI 액션마다: `mutating: false`는 락 중에도 실행·결과, `mutating: true`는 락 없을 때 실행·결과(또는 검증 오류 문장)                            |
  | 7   | 결함 종류가 있는 코어마다: `faults` 영역에서 규칙 추가·저장 → 설정의 `faults`에 그 규칙 → 지움                                                |
  | 8   | `agent-timeline`에 에이전트의 락 획득·해제, 사람의 조작은 없음                                                                                |
  | 9   | 코어 조작 버튼의 활성 조건(도는 코어만), 검증 오류 문장, 화면 언어·로컬 시각의 오류 문장, 워커가 아직 없는 워커 코어의 설정 영역 문장(9d)     |
  | 10  | `core` 영역의 카운터·`summary`가 이벤트 없이 바뀌는 값을 1.5초 안에 따라감                                                                    |

- **4b 판정**: `e2e/contract/lock-violations.ts`의 `collectLockViolations(page, adapter)`가 위반 목록을 돌려줍니다. 위반은 그동안 페이지가 보낸 `/testbed/api` 요청 중 GET도 `mutating: false` 액션의 POST도 아닌 것, 그리고 누르다 난 페이지 오류(`pageerror`)입니다. 같은 위반은 한 번만 셉니다. 계약 시험은 목록이 비었는지 봅니다. 시험용 배치의 `?variant=unsafe-button`(일반 `Button`으로 설정을 PATCH하는 버튼, `e2e/fixtures/` 안에만 있음)에서는 위반 1건을 보고해야 합니다.
- **건너뛰기**: 매니페스트에 그 기능이 없으면 그 계약은 `test.skip`으로 `(skipped: 이유)`를 보고하고 실패로 세지 않습니다(액션이 없음 → 6, 결함 종류가 없음 → 7, 도는 코어가 없음 → 9a, 워커를 기다리는 워커 코어가 없음 → 9d, JSON 설정 편집기가 없음 → 4의 편집 부분·5·9b, 이벤트 없이 바뀌는 값이 없음 → 10). 샘플 코어 시험은 매니페스트에 `sample`이 없으면, 기본 배치 시험은 어댑터가 `default`가 아니면 파일 전체를 건너뜁니다.

### 5.4 다운스트림 흉내

`bun run test:downstream`(`src/server/testbed/downstream.integration.test.ts`)은 이 작업 트리를 임시 사본으로 복사해 `package.json`의 `name`을 `testbed-demo`로, `PORT_BLOCK`을 `40990`으로, `CORES`를 관찰 코어 하나로, 배치를 시험용 배치 `alt`로(`cores/layout.tsx`·`cores/layout.css`·`e2e/layout/adapter.ts`) 바꾼 뒤 `bun test`(Python 시험 제외: `TESTBED_SKIP_PYTHON=1`), `bun run testbed:smoke`, `bun run test:ui`, `bun run test:capture`가 통과하는지 봅니다. UI에서는 샘플 코어 시험이 건너뛰고, 계약 시험이 관찰 코어와 그 배치로 통과하고, 공통 런타임의 인스턴스(`contract-observer`, `contract-worker`)도 기본 배치로 통과해야 합니다. 몇 분 걸리므로 `TESTBED_DOWNSTREAM=1`일 때만 돌고(UI는 `TESTBED_DOWNSTREAM_UI=1`), CI가 돌립니다.

### 5.5 장면 시험과 헬퍼

장면 시험(`e2e/scenes/`, 테스트베드 소유)은 장면마다 "폭 W에서 `/`를 열면 스크롤·클릭 없이 X가 보임"을 확인합니다. 형식과 예는 [`e2e/scenes/README.md`](../../e2e/scenes/README.md)입니다. 헬퍼는 `e2e/support/scene.ts`(공통 런타임)입니다.

| 이름                                             | 하는 일                                                                                                                                  |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `atWidth(page, width, height?)`                  | 화면 크기를 정하고(`height` 기본: 1440→900, 1024→768, 390→844, 그 밖에는 너비×0.625) `/`를 다시 엶                                       |
| `expectInFirstView(locator, { minVisible = 1 })` | 문서와 그 요소의 모든 스크롤 조상이 스크롤되지 않은 채로, 요소가 화면 안에 `minVisible` 비율 이상 보이고 숨겨지지 않았고 가리지 않았는지 |
| `runScene(name)`                                 | 장면 정의(`defineScene`, `@server/testbed/scenes`)의 `setup`으로 데이터를 만듦. 시험이 끝나면 정리                                       |
| `withLease(fn)`                                  | 에이전트 락을 잡은 채 `fn`을 실행하고 해제                                                                                               |

- 장면 정의는 `src/server/testbed/cores/<core>/scenes/*.scene.ts`(테스트베드)와 `src/server/testbed/testing/<core>/scenes/*.scene.ts`(공통 시험 코어)에 둡니다.
- 장면의 `setup`이 MCP 세션으로 조작하면 그 세션이 락을 잡습니다. `setup`이 끝나면 실행기가 락을 돌려주므로 장면은 락이 없는 상태입니다(만든 Run·연결은 남음). 락이 걸린 화면은 `withLease`나 캡처의 `--lease`로 봅니다.
- `runScene`은 장면을 Bun 하위 프로세스(`e2e/support/run-scene.ts`)에서 실행합니다. Playwright는 Node에서 돌아 Bun API를 쓰는 서버 모듈을 직접 불러올 수 없기 때문입니다. 장면이 만든 것(Run, 락 등)은 시험이 끝날 때 그 프로세스가 정리합니다.

## 6. 화면 캡처와 검토 — `bun run testbed:capture`

배치를 사람과 다른 에이전트가 검토할 수 있게 장면마다 대시보드를 캡처합니다(절차는 [ui-design.md](ui-design.md) §7).

### 6.1 장면

- 장면은 캡처하거나 장면 시험에서 볼 상태를 만드는 정의입니다. 파일은 `src/server/testbed/cores/<core>/scenes/*.scene.ts`(테스트베드)와 `src/server/testbed/testing/<core>/scenes/*.scene.ts`(공통 런타임의 샘플·관찰 코어)이고, `defineScene({...})`을 기본으로 내보냅니다.

  ```ts
  import { defineScene } from '@server/testbed/scenes';

  export default defineScene({
    name: 'sample-busy', // 모든 장면에서 유일(겹치면 불러올 때 오류)
    title: '열린 Run에서 연결 3개가 데이터를 주고받고, disconnect 결함이 한 번 적용됨',
    spec: 'docs/spec.md §10.1 장면 1', // 근거
    requires: { cores: ['sample'] }, // 매니페스트에 없으면 건너뜀
    async setup(t) {
      // 스모크 시나리오의 t와 같음(§4.3). 정리(Run 닫기, 락 해제, 연결 닫기)는 실행기가 함
    },
  });
  ```

- 서버 시작 전에 필요한 데이터(파일 기반 관찰 코어 등)는 `e2e/testbed.ts`의 `prepare`에서 만들고, 장면의 `setup`은 그 뒤의 상태를 만듭니다.
- `setup`이 잡은 락은 `setup`이 끝나면 돌려줍니다(§5.5). 이 저장소에는 샘플 코어의 장면 `sample-busy`(열린 Run, TCP 연결 3개, 이벤트 수십 건, `disconnect` 결함 1회)가 있습니다.

### 6.2 실행

`bun run testbed:capture`(`scripts/testbed-capture.ts`, 본체는 `e2e/support/capture.ts`)는 서버를 `bun run test:ui`의 `main` 인스턴스와 같은 방식(`e2e/testbed.ts`의 준비 포함)으로 띄우고, 장면마다 `setup` → `/` 캡처 → 정리합니다.

| 옵션               | 기본                        | 내용                                             |
| ------------------ | --------------------------- | ------------------------------------------------ |
| `--scene <이름>`   | 모든 장면                   | 장면 하나만                                      |
| `--widths <목록>`  | `1440x900,1024x768,390x844` | 화면 크기                                        |
| `--lease`          | 끔                          | 같은 캡처를 에이전트가 락을 잡은 상태로 한 벌 더 |
| `--views <목록>`   | 배치의 기본 보기            | `?view=` 값마다 한 벌씩(배치가 보기를 둘 때)     |
| `--full`           | 끔                          | 첫 화면 대신 페이지 전체                         |
| `--url <base>`     | –                           | 떠 있는 인스턴스 대상(`prepare`는 건너뜀)        |
| `--out <디렉터리>` | `captures/`                 | 저장 위치(`.gitignore`에 있음)                   |

- 테마는 라이트·다크 둘 다(`localStorage`의 `app.theme`), 화면 언어는 `ko`, 시간대는 `Asia/Seoul`입니다.
- 파일 이름은 `<out>/<scene>/<너비>-<theme>[-<view>][-lease].png`입니다. 장면마다 `<out>/<scene>/index.md`(장면 제목, 근거, 파일 목록)를 함께 남기므로 PR에 그대로 붙입니다. 같은 장면을 다시 캡처하면 그 폴더를 비우고 씁니다.
- 종료 코드: 성공 `0`, 없는 장면 이름이면 `1`(있는 장면 목록 출력), 서버를 띄우지 못하면 `2`.
- 시험: 옵션·파일 이름·`index.md`는 `src/server/testbed/scenes/capture.test.ts`, 실제 캡처(`sample-busy` 6장과 `--lease` 12장, 없는 장면, `prepare`의 env가 캡처 서버에 닿음)는 `bun run test:capture`(`e2e/support/capture.integration.test.ts`, Chromium이 필요해 `TESTBED_CAPTURE=1`일 때만 돎)이고 CI가 돌립니다. 이 시험의 캡처 서버는 샘플 코어와 기본 배치의 변형 서버(`e2e/fixtures/server.ts`, `FIXTURE_CORES=sample`)라 샘플 코어를 뺀 테스트베드에서도 돕니다.

### 6.3 검토

1. 장면마다 캡처합니다. 락 상태가 장면에 있으면 `--lease`, 보기가 여럿이면 `--views`를 더합니다.
2. 구현하지 않은 에이전트(새 세션)에게 스펙 10.1–10.2와 캡처만 주고, 핵심 질문마다 답과 화면의 위치를 적게 합니다.
3. 답하지 못한 질문이 있으면 배치를 고칩니다.
4. 그 기록과 `index.md`, 캡처를 M3b PR에 붙이고 사람이 승인합니다.
