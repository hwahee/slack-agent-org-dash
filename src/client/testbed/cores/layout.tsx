/**
 * This testbed's dashboard layout (docs/testbed/dashboard.md §0): 안 C of
 * docs/spec.md §10.5 — "실시간" / "지난 기록", two views in the frame.
 * Built only from the public widgets (src/client/testbed/widgets.ts).
 */
import type { DashboardLayout } from '../registry';
import { AgentDashboard } from './agent/dashboard';

export const layout: DashboardLayout = { id: 'agent', Dashboard: AgentDashboard };
