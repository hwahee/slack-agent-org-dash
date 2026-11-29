# 업스트림 업데이트 적용: 대시보드 배치와 UI 시험 구조 (2026-11, testbed-base)

`testbed-base`의 P6(M15–M20)을 머지한 테스트베드 레포가 할 일입니다. 주 독자는 테스트베드 레포에서 일하는 AI 에이전트입니다.

P6은 대시보드를 **프레임**(공통 런타임)과 **배치**(테스트베드 소유 `src/client/testbed/cores/layout.tsx`)로 나누고,
UI 시험을 **계약 시험**(어떤 배치에서도 도는 공통 시험)과 **장면 시험**(테스트베드 소유)으로 나눕니다. 샘플 코어는
시험 전용 위치로 옮겨 가서, 테스트베드는 `CORES`에서 한 줄만 빼면 됩니다.

## 0. 작업 원칙

- 다운스트림의 `CLAUDE.md`가 업스트림과 다르면 **다운스트림 것이 우선**입니다. 업스트림이 더한 줄(공개 위젯만 쓰기, M3a 절차)은 받습니다.
- **3절의 결정은 에이전트가 정하지 않습니다.** 사람에게 묻고, 답을 받기 전에는 기본값(3절에 적음)으로 둡니다.
- 각 단계 끝의 검증 명령이 통과해야 다음 단계로 갑니다.

## 1. 포함 PR과 머지 순서, 이미 적용됐는지

| 순서 | 마일스톤 | PR                                    | 내용                                                                 |
| ---- | -------- | ------------------------------------- | -------------------------------------------------------------------- |
| 1    | M15      | `hwahee/testbed-base#20`              | 샘플 코어를 `testing/sample-core/`로, `PORT_BLOCK`, `e2e/testbed.ts` |
| 2    | M16      | `hwahee/testbed-base#21`              | 프레임과 배치 분리, `cores/layout.tsx`                               |
| 3    | M17      | `hwahee/testbed-base#22`              | 공개 위젯 `widgets.ts`, 다중 kind 필터, 시험 변형 서버               |
| 4    | M18      | 제목 "M18: 실시간 값…"                | 주기적 status, `summary`, `useCoreStatus`·`useLatestEvent`           |
| 5    | M19      | 제목 "M19: UI 계약 시험과 배치 시험…" | 배치 어댑터, 계약 시험, 시험 위치 정리                               |
| 6    | M20      | 제목 "M20: UI 설계 하네스"            | 장면, `bun run testbed:capture`, `ui-design.md`, 이 가이드           |

한 번에 머지해도 됩니다. 나눠서 머지하면 이 순서대로 합니다.

**이미 적용됐는지**: 다음이 모두 있으면 머지는 끝난 것입니다. 2절의 "머지 뒤 할 일"을 했는지는 따로 봅니다.

- `src/client/testbed/cores/layout.tsx`
- `src/server/testbed/testing/sample-core/`
- `e2e/contract/`, `e2e/layout/adapter.ts`, `docs/testbed/ui-design.md`

## 2. 머지 뒤 할 일

1. **서버 코어 목록** `src/server/testbed/cores/index.ts`
   - 샘플 코어를 등록하고 있었다면 import 경로가 `../testing/sample-core`로 바뀝니다.
   - 등록을 뺐다면 남아 있는 `src/server/testbed/cores/sample/` 폴더를 지웁니다(업스트림에서 이미 옮겨짐).
   - `bun run check`
2. **포트 블록** `src/server/testbed/cores/port-block.ts`를 자기 블록으로 바꿉니다([../testbed/ports.md](../testbed/ports.md) 대장의 값). `Dockerfile`·`.env.example`의 포트와 맞춥니다. 예제 compose와 CI의 포트는 [2026-11 P6 후속](2026-11-p6-followup.md) 2절 2번을 봅니다.
   - `bun run check`
3. **UI 시험 서버의 준비** `e2e/testbed.ts`: UI 시험과 캡처 서버에 env나 사전 준비(합성 데이터 등)가 필요하면 `env`·`prepare`에 넣습니다.
4. **배치**
   - 배치를 바꾸지 않았다면 여기서 끝입니다. `e2e/layout/adapter.ts`는 기본 배치 어댑터 그대로 둡니다.
   - 배치를 바꾸려면 M3a부터 합니다([../testbed/ui-design.md](../testbed/ui-design.md)). 스펙 10절을 새 틀(10.1–10.6)로 옮기고, 10.1–10.2는 사람과 씁니다.
5. **확인**
   - `bun run check`
   - `bun run testbed:smoke`
   - `bun run test:ui` (샘플 코어를 뺐다면 `sample` 프로젝트는 건너뜀으로 나옴. 실패가 아님)

## 3. 충돌 해결 원칙

- **공통 시험 파일은 업스트림 것을 받습니다.** 이슈 #19의 파일(`smoke.integration.test.ts`, `control-plane.integration.test.ts`, `mcp.integration.test.ts`, `core-host.test.ts`, `ws.test.ts`, `external/*.integration.test.ts`, `lint-rules.test.ts`, `config.test.ts` 등)과 `e2e/dashboard.e2e.ts`·`e2e/external-core.e2e.ts`가 해당합니다.
  - 옛 e2e 파일 둘은 업스트림에서 지워지거나 옮겨졌습니다(`e2e/contract/`, `e2e/sample/`, `e2e/external/`, `e2e/default-layout/`). **삭제를 유지합니다.**
- **다운스트림이 공통 시험을 임시로 고쳐 두었던 곳**(매니페스트 이름, 출하 스모크 목록, 포트, 샘플 코어가 없을 때 건너뛰기)은 업스트림이 같은 목적으로 고쳤으므로 업스트림 것을 받습니다.
- **`dashboard-page.tsx`·`core-card.tsx`는 업스트림 것을 받습니다**(`dashboard-page.tsx`는 지워짐).
  - 다운스트림이 그 화면 파일들에 넣었던 변경은 자기 `cores/layout.tsx`의 배치로 옮깁니다. 기본 배치를 감싸거나 새로 만듭니다.
  - 배치는 `src/client/testbed/widgets.ts`의 공개 위젯만 가져다 씁니다(ESLint가 막음).
- **패널 슬롯으로 더한 탭**(`cores/index.ts`의 클라이언트 등록)은 기본 배치에서 그대로 동작합니다. 손대지 않습니다.
- **다운스트림이 `e2e/`에 더한 시험**은 어댑터를 쓰는 장면 시험(`e2e/scenes/`, [../../e2e/scenes/README.md](../../e2e/scenes/README.md))으로 옮깁니다. `e2e/support/fixtures.ts`의 `test`와 `adapter`를 씁니다.
- **`e2e/default-layout/`은 배치를 바꿨어도 지우지 않습니다.** 어댑터가 `default`가 아니면 스스로 건너뜁니다.

## 4. 사람에게 확인할 결정

- **이미 고유 패널이 있는 테스트베드가 M3a를 다시 할지.** 기본값: 하지 않음(지금 배치를 3절대로 옮기기만 함). 이 가이드 때문에 새로 정할 것은 이것뿐이고, 나머지는 위 절차대로 합니다.

## 5. 검증 명령

```bash
bun run check
```

```bash
bun run testbed:smoke
```

```bash
bun run test:ui
```

```bash
bun run testbed:capture
```

`testbed:capture`는 장면이 없으면 종료 코드 1(장면 목록 출력)입니다. 장면은 M3b에서 만듭니다. 샘플 코어를 등록한 레포에서는 `sample-busy`가 캡처됩니다.

## 6. 완료 조건

- 1절의 확인이 모두 "있음".
- 2절 1–3을 했고, 5절의 `check`·`testbed:smoke`·`test:ui`가 통과(건너뜀은 실패가 아님).
- 4절의 결정이 사람에게서 왔거나 기본값으로 남아 있고, 그 사실을 보고함.

## 7. 되돌리기

- 코드: P6 머지를 되돌리면 옛 대시보드(`dashboard-page.tsx`)와 옛 e2e 시험이 돌아옵니다. 2절에서 옮긴 `cores/index.ts`의 import 경로와 `port-block.ts`도 함께 되돌립니다.
- 데이터: 저장 형식이 바뀌지 않았으므로 데이터 조치는 없습니다.
