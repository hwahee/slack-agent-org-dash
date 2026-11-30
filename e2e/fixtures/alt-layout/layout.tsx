/**
 * The test layout `alt` (docs/spec.md §11 M17): built only from the public
 * widgets, with a structure unlike the default layout's — two views
 * (`?view=live|history`), one column, no tabs, no footer. The contract tests
 * use it to prove they do not lean on the default layout. Not a model for a
 * real testbed's layout.
 */
import type { DashboardLayout } from '../../../src/client/testbed/registry';
import {
  AgentTimeline,
  Collapsible,
  ConfigEditor,
  ConnectionPanel,
  CoreAction,
  CoreCard,
  CoreOps,
  DetailPanel,
  EventLog,
  FaultEditor,
  RunsPanel,
  StatsPanel,
  useLayoutView,
  useTestbedManifest,
} from '../../../src/client/testbed/widgets';
import { useI18n } from '../../../src/client/i18n/locale-context';
import { TESTID } from '../../../src/client/testing/testids';
import { UnsafeButton } from './unsafe-button';

const VIEWS = ['live', 'history'] as const;

// The region names reuse catalog keys on purpose: the test layout adds nothing
// to the shared catalog, so none of it ships in dist/ (docs/spec.md §11 M17).
// "By kind": the data and connection log; "Level": warnings and above;
// "Event log": every event (the history view).

function Live() {
  const manifest = useTestbedManifest();
  return (
    <div className="alt-live">
      {(manifest.data?.cores ?? []).map((core) => (
        <div key={core.id} className="alt-row" data-alt-core={core.id}>
          <CoreOps core={core.id} />
          {core.actions
            .filter((action) => action.surfaces.includes('ui'))
            .map((action) => (
              <CoreAction key={action.name} core={core.id} name={action.name} />
            ))}
        </div>
      ))}
      <RunsPanel variant="compact" />
      <div className="alt-logs">
        <EventLog
          fixed={{ kind: ['sample.data', 'sample.connection'] }}
          state="local"
          title="testbed.stats.byKind"
        />
        <EventLog fixed={{ level: 'warn' }} state="local" title="testbed.log.level" />
      </div>
      <DetailPanel />
    </div>
  );
}

function History() {
  return (
    <div className="alt-history">
      <RunsPanel />
      <StatsPanel />
      <EventLog state="local" title="testbed.tab.events" />
      <DetailPanel />
    </div>
  );
}

function AltDashboard() {
  const { t } = useI18n();
  const [view, setView] = useLayoutView(VIEWS, 'live');
  const manifest = useTestbedManifest();
  const cores = manifest.data?.cores ?? [];
  return (
    <div className="alt-dashboard">
      <div role="tablist" className="tb-tabs__list" aria-label="Views">
        {VIEWS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={view === name}
            className="tb-tabs__tab"
            data-testid={TESTID.testbed.layout.view(name)}
            onClick={() => setView(name)}
          >
            {name === 'live' ? 'Live' : 'History'}
          </button>
        ))}
      </div>
      {view === 'live' ? <Live /> : <History />}
      <UnsafeButton />

      <Collapsible id="connection" title={t('testbed.connection.title')}>
        <ConnectionPanel />
      </Collapsible>
      <Collapsible id="settings" title={t('testbed.config.title')}>
        {cores.map((core) => (
          <section key={core.id} aria-label={core.id}>
            <ConfigEditor core={core.id} />
            {core.faults.length > 0 && <FaultEditor core={core.id} />}
          </section>
        ))}
      </Collapsible>
      <Collapsible id="agent" title={t('testbed.tab.agent')}>
        <AgentTimeline />
      </Collapsible>
      <Collapsible id="cores" title={t('testbed.cores.title')}>
        {cores.map((core) => (
          <CoreCard key={core.id} core={core.id} />
        ))}
      </Collapsible>
      {/* Drawn folded (hidden): unfolded, it must show the latest rows (issue #30). */}
      <Collapsible id="log" title={t('testbed.log.runAll')}>
        <EventLog state="local" />
      </Collapsible>
    </div>
  );
}

export const altLayout: DashboardLayout = { id: 'alt', Dashboard: AltDashboard, footer: false };
