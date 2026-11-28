# 장면 시험 (`e2e/scenes/`)

이 폴더는 **테스트베드 소유**입니다. 공통 런타임은 이 README만 두고 다시 고치지 않습니다. 비어 있어도 `bun run test:ui`는
실패하지 않습니다(Playwright 프로젝트 `scenes`, `main` 인스턴스).

장면 시험은 스펙 10.1–10.2의 장면마다 "폭 W에서 `/`를 열면 스크롤·클릭 없이 X가 보임"을 확인합니다
([docs/testbed/verification.md](../../docs/testbed/verification.md) §5).

## 헬퍼 (`e2e/support/scene.ts`)

| 이름                                             | 하는 일                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `atWidth(page, width, height?)`                  | 화면 크기를 정하고(`height` 기본: 1440→900, 1024→768, 390→844, 그 밖에는 너비×0.625) `/`를 다시 엶                             |
| `expectInFirstView(locator, { minVisible = 1 })` | 문서와 모든 스크롤 조상이 스크롤되지 않은 채로, 요소가 화면 안에 `minVisible` 비율 이상 보이고 숨겨지지 않았고 가리지 않았는지 |
| `runScene(name)`                                 | 장면 정의(`defineScene`)의 `setup`으로 데이터를 만듦. 시험이 끝나면 정리                                                       |
| `withLease(fn)`                                  | 에이전트 락을 잡은 채 `fn`을 실행하고 해제                                                                                     |

## 예

```ts
// e2e/scenes/agent.e2e.ts
import { TESTID } from '../../src/client/testing/testids';
import { test } from '../support/fixtures';
import { atWidth, expectInFirstView, runScene } from '../support/scene';

test('장면 1: 1440에서 수신 상태가 첫 화면에', async ({ page }) => {
  await runScene('agent-ok');
  await atWidth(page, 1440);
  await expectInFirstView(page.getByTestId(TESTID.agent.healthCard));
});
```

장면 정의는 `src/server/testbed/cores/<core>/scenes/*.scene.ts`에 둡니다(`defineScene`, `@server/testbed/scenes`).
