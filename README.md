# slack-agent-org-dash

Slack 에이전트 [`slack-agent-org`](https://github.com/hwahee/slack-agent-org)의 **귀(Socket Mode 수신)가 살아 있는지**,
**놓친 메시지가 있었는지**, 언제 왜 끊겼는지를 보여 주는 테스트베드입니다. 사람은 대시보드로, 제품 레포의 AI
에이전트는 MCP로, CI는 REST로 같은 것을 봅니다.

- **관찰만 합니다.** 제품이 남기는 진단 기록(`data/diag/diag-*.jsonl`)과 상태 스냅샷(`data/diag/status.json`)을
  읽기만 하고, 제품이나 Slack에 아무것도 보내지 않습니다. 데이터 폴더는 읽기 전용으로만 받습니다.
- **찾으려는 실패**: 제품은 연결이 살아 있다고 믿는데 실제로는 아무것도 오지 않는 **반쯤 죽은 소켓**입니다(맥이
  잠들었다 깬 뒤, 네트워크가 바뀐 뒤). 이때 메시지는 10분마다 도는 따라잡기가 건질 때까지 늦게 들어옵니다.
- [`hwahee/testbed-base`](https://github.com/hwahee/testbed-base)를 이어받은 테스트베드 레포입니다. 이 레포가
  더한 것은 관찰 코어 `agent` 하나와 그 대시보드 배치입니다.

## 무엇을 보여 주나

코어 `agent`가 `pollMs`(기본 1초)마다 스냅샷을 읽어 수신 상태를 판정합니다
([docs/spec.md §5.3](docs/spec.md)).

| 상태           | 뜻                                                                          |
| -------------- | --------------------------------------------------------------------------- |
| `ok`           | 정상                                                                        |
| `deaf`         | **반쯤 죽은 소켓**: 연결됐다고 믿지만 ping이 `pingStaleSec`(30초) 넘게 멈춤 |
| `disconnected` | 연결 끊김(제품이 알고 있고, 재연결 중)                                      |
| `stopped`      | 스냅샷이 `snapshotStaleSec`(20초) 넘게 갱신되지 않음(제품 프로세스가 멈춤)  |
| `absent`       | 스냅샷이 없음(진단이 꺼졌거나 제품이 없음, 데이터 폴더가 마운트되지 않음)   |

| 화면                             | 답하는 질문                                                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **실시간** (`/`)                 | 지금 귀가 살아 있나, 언제부터 그런가. 최근 메시지는 어느 길(소켓·따라잡기)로 얼마나 늦게 왔나. ping 나이 그래프 |
| **지난 기록** (`/?view=history`) | 지난 기간(기본 24시간, 최대 7일)의 놓친 메시지, 소켓 끊김, 먹통 시간, 잠자기(시계 공백), 턴 수                  |

제품의 기록은 이벤트 `agent.<기록 kind>`로 옮겨지고(예: `agent.socket.closed`), 상태가 바뀔 때마다
`agent.health.changed`가 남습니다. 먹통 시간과 상태 띠는 이 이벤트로 그리므로 테스트베드가 떠 있던 동안만 있습니다.
요약 카드와 목록은 파일에서 다시 읽으므로 테스트베드가 꺼져 있던 기간도 나옵니다.

## 맥에서 띄우기

에이전트가 도는 맥에서 Docker로 상시 실행하고, 다른 기기에서는 Tailscale로 봅니다. 처음 설정(토큰 env 파일,
Tailscale Serve), 업데이트, 문제 해결은 [docs/agent-usage.md](docs/agent-usage.md)에 있습니다.

```bash
docker run -d --name slack-agent-org-dash --restart unless-stopped \
  -p 127.0.0.1:40010:40010 \
  -v "$HOME/Agent/slack-agent-org/data:/data:ro" -e AGENT_DATA_DIR=/data \
  --env-file ~/.config/slack-agent-org-dash/env \
  ghcr.io/hwahee/slack-agent-org-dash:latest
```

- 대시보드: `http://127.0.0.1:40010` (tailnet에서는 `tailscale serve`가 알려 주는 `https://…ts.net/`)
- 포트는 루프백에만 엽니다. 대시보드는 로그인 없이 보고(`AUTH_DRIVER=none`), MCP와 에이전트·CI용 REST는
  `TESTBED_CONTROL_TOKEN` Bearer가 있어야 받습니다. 인터넷에는 열지 않습니다.
- 이미지는 `main`에 push될 때 CI(`.github/workflows/ci.yml`의 `image` job)가 합성 고정 데이터로 스모크를 통과시킨 뒤
  `ghcr.io/hwahee/slack-agent-org-dash`에 `:<git sha>`와 `:latest`로 올립니다.

TODO: GHCR 패키지 `slack-agent-org-dash`가 공개인지 적습니다. 비공개라면 맥에서 `docker login ghcr.io`가 필요합니다.

## 제품 레포에서 쓰기 (MCP)

제품 레포의 `.mcp.json`에 서버 `tb-slack-agent-org-dash`(`http://127.0.0.1:40010/testbed/mcp`)를 넣고, `CLAUDE.md`에
스니펫을 붙입니다. 둘 다 [docs/agent-usage.md §3](docs/agent-usage.md#3-제품-레포에-붙이기)에 그대로 붙일 수 있게 있습니다.

| 도구                                                         | 쓰임                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `agent_snapshot`                                             | 지금 상태(`health`, 이유, 스냅샷·ping 나이)                                     |
| `agent_scan_history({ hours })` / `({ since, until })`       | 지난 기간 요약: 놓친 메시지(`messages.rescued`), 끊김, 잠자기, 턴. 최대 7일     |
| `start_run` → 재현 → `check` → `end_run` → `release_control` | 변경(예: 자동 재연결)을 판정. 예: `agent.health.changed`에 `→ deaf`가 없어야 함 |

두 `agent_*` 도구는 파일을 읽기만 하고 이벤트를 남기지 않습니다. 결함 주입은 없습니다.

## 개발

| 런타임 | 버전        |
| ------ | ----------- |
| Bun    | **1.4.2**   |
| Node   | **24.19.0** |

```bash
bun install
bun run dev        # http://localhost:40010
```

- `slack-agent-org`는 커밋을 고정한 GitHub 의존성(`package.json`)입니다. 진단 계약(`src/diag/events.ts`)을 그대로
  가져다 쓰고, 이 레포에서 고치지 않습니다. 그래서 `bun install`에는 GitHub에 닿는 네트워크가 필요합니다.
- 제품 레포를 옆에 두면(`~/Agent/slack-agent-org`와 `~/Agent/slack-agent-org-dash`) `.env` 없이 기본값
  `AGENT_DATA_DIR=../slack-agent-org/data`가 맞습니다. 제품 없이 띄워 보려면 합성 고정 데이터(`fixtures/agent-data`, 2026-01-02의 기록)를 가리킵니다. 오래된 기록이라 상태는 `stopped`로 나옵니다.

  ```bash
  AGENT_DATA_DIR=fixtures/agent-data bun run dev
  ```

| 환경 변수                  | 기본                      | 뜻                                                          |
| -------------------------- | ------------------------- | ----------------------------------------------------------- |
| `AGENT_DATA_DIR`           | `../slack-agent-org/data` | 제품의 데이터 폴더(안의 `diag/`를 읽음). 바꾸면 코어 재시작 |
| `AGENT_POLL_MS`            | `1000`                    | 읽기·판정 간격                                              |
| `AGENT_BACKFILL_MINUTES`   | `180`                     | 시작할 때 이벤트로 다시 낼 지난 기록의 길이                 |
| `AGENT_PING_STALE_SEC`     | `30`                      | ping이 이만큼 멈추면 `deaf`(Slack ping 간격 실측 약 10초)   |
| `AGENT_SNAPSHOT_STALE_SEC` | `20`                      | 스냅샷이 이만큼 낡으면 `stopped`(제품은 5초마다 씀)         |
| `AGENT_AUTO_START`         | `true`                    | 서버가 뜨면 코어를 바로 시작                                |

공통 환경 변수(`PORT`, `TESTBED_CONTROL_TOKEN`, `TESTBED_PUBLIC_URL` 등)는 [.env.example](.env.example)과
[docs/testbed/architecture.md §7](docs/testbed/architecture.md#7-공통-환경-변수)에 있습니다. 포트 블록은 40010–40019이고,
데이터면 포트는 열지 않습니다.

| 명령                    | 설명                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `bun run check`         | prettier → eslint → tsc → knip → test (CI와 동일)                                                          |
| `bun run testbed:smoke` | MCP 스모크. 이 레포의 시나리오는 `src/server/testbed/cores/agent/smoke/` (`--url`로 떠 있는 인스턴스 대상) |
| `bun run test:ui`       | 대시보드 UI 시험. 장면 시험은 `e2e/scenes/agent.e2e.ts`(1440·1024·390px)                                   |
| `bun run build`         | 프로덕션 빌드 → `dist/`                                                                                    |

코드는 `src/*/testbed/cores/` 아래에만 더합니다. 서버 코어는 `src/server/testbed/cores/agent/`이고, ESLint가 그 안에서
파일 쓰기·삭제·프로세스 실행을 막습니다. 대시보드 배치는 `src/client/testbed/cores/layout.tsx`입니다. 공통 런타임
(`src/*/testbed/` 중 `cores/` 밖)은 고치지 않고 `testbed-base`에 제안합니다.

## 문서

| 문서                                                  | 내용                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| [docs/spec.md](docs/spec.md)                          | 이 테스트베드의 원본 스펙: 읽는 파일, 상태 판정, 이벤트, 액션, 화면 |
| [docs/agent-usage.md](docs/agent-usage.md)            | 맥에서 띄우기, Tailscale, 제품 레포에 붙이기, 문제 해결             |
| [docs/testbed/](docs/testbed/README.md)               | 공통 규약(`testbed-base`의 것)                                      |
| [docs/upgrade-guides/](docs/upgrade-guides/README.md) | 업스트림을 머지한 뒤 따를 가이드                                    |
| [CLAUDE.md](CLAUDE.md)                                | AI 에이전트용 고정 전제                                             |

## 업스트림 받기

`upstream`은 `https://github.com/hwahee/testbed-base`입니다. 보일러플레이트의 변경도 `testbed-base`를 거쳐 들어옵니다.
**로컬에서** merge합니다. GitHub 웹 머지와 rebase는 쓰지 않습니다.

```bash
git fetch upstream main
git merge upstream/main
```

- 이 README는 이 레포의 것입니다. `.gitattributes`의 `README.md merge=ours`로 merge할 때 이 README가 남습니다.
  이 드라이버는 `bun install`이 클론마다 등록합니다(`git config --get merge.ours.driver`가 `true`).
- merge한 뒤 [docs/upgrade-guides/](docs/upgrade-guides/README.md)에서 아직 적용하지 않은 가이드를 오래된 것부터 따릅니다.
