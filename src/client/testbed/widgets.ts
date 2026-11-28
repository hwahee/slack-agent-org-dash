/**
 * The public shared widgets (docs/testbed/dashboard.md §4): the one entry a
 * layout and a testbed's own screens import the common dashboard from.
 * ESLint keeps `src/client/testbed/cores/**` (and the test layouts) to this
 * file and `registry.ts`. Everything here is `@public` for knip.
 */

/** @public */
export { defaultLayout } from './dashboard/default-layout';
/** @public */
export { useLayoutView } from './dashboard/layout-view';
/** @public */
export { ConnectionPanel } from './dashboard/connection-panel';
/** @public */
export { CoreCard } from './dashboard/core-card';
/** @public */
export { CoreOps } from './dashboard/core-controls';
/** @public */
export { Collapsible } from './dashboard/collapsible';
/** @public */
export { ConfigEditor } from './editing/config-editor';
/** @public */
export { FaultEditor } from './editing/fault-editor';
/** @public */
export { ActionList, CoreAction } from './editing/action-form';
/** @public */
export { OperateButton } from './editing/operate-button';
/** @public */
export { LockAwareEditor } from './editing/lock-aware-editor';
/** @public */
export { useLockAwareEditor } from './editing/use-lock-aware-editor';
/** @public */
export { EventLog, type EventLogProps } from './views/event-log';
/** @public */
export type { FixedLogFilter } from './views/log-filter';
/** @public */
export { DetailPanel } from './views/detail-panel';
/** @public */
export { StatsPanel } from './views/stats-panel';
/** @public */
export { RunsPanel } from './views/runs-panel';
/** @public */
export { AgentTimeline } from './views/agent-timeline';
/** @public */
export { JsonViewer } from './views/json-viewer';
/** @public */
export { Sparkline } from './views/sparkline';
/** @public */
export { useSelection, useSelectListener } from './views/selection';
/** @public */
export {
  useTestbed,
  useTestbedStatus,
  useTestbedManifest,
  useLease,
  useCanOperate,
  useTestbedEvents,
  useCoreStatus,
  useLatestEvent,
} from './store/hooks';
/** @public */
export { testbedApi } from '../api/endpoints';
/** @public */
export { formatLocalTime, formatRelative, formatDuration } from './format-time';
