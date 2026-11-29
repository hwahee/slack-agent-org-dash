/**
 * How the contract tests find a feature on a layout (docs/testbed/verification.md §5).
 * They do not know the layout's structure: an adapter reveals each area.
 */
import type { Locator, Page } from '@playwright/test';

export type RevealTarget =
  | { area: 'connection' }
  | { area: 'core'; core: string } // 코어 조작(상태, start/stop/reset, 카운터·summary, 복제 표)
  | { area: 'config'; core: string }
  | { area: 'faults'; core: string } // 매니페스트에 결함 종류가 있는 코어만
  | { area: 'action'; core: string; action: string } // UI에 노출된 액션만
  | { area: 'runs' }
  | { area: 'events' } // 고정 조건이 없는 이벤트 로그(현재 Run, 없으면 전체). 배치는 이런 로그를 어딘가에 하나 둬야 함
  | { area: 'detail' } // 고른 이벤트의 상세
  | { area: 'agent-timeline' };

export interface LayoutAdapter {
  /** 배치 모듈의 id와 같아야 함 */
  id: string;
  /** `/`를 열고 첫 화면이 준비될 때까지 기다림 */
  open(page: Page): Promise<void>;
  /** 그 기능을 화면에 보이게 하고(보기 전환, 탭 전환, 접힌 영역 펴기, 오버레이 열기 등) 그 영역을 돌려줌 */
  reveal(page: Page, target: RevealTarget): Promise<Locator>;
}
