/**
 * The agent layout (docs/spec.md §10.5, 안 C): two views in the frame, "실시간"
 * and "지난 기록", the chosen one kept in `?view=history`. The live view
 * answers "are the ears alive, did my message come in" at first sight; the
 * history view answers "what happened overnight". The shared widgets that
 * are rarely needed are folded under the history view; those folds stay
 * mounted across switches (hidden under "실시간").
 */
import { useI18n } from '../../../i18n/locale-context';
import { TESTID } from '../../../testing/testids';
import { DetailPanel, EventLog, RunsPanel, useCoreStatus, useLayoutView } from '../../widgets';
import { HealthCard } from './health-card';
import { HistoryView, rememberPeriod, SharedFolds } from './history-view';
import { usePingRecorder } from './hooks';
import { PingGraph } from './ping-graph';
import { RecentMessages } from './recent-messages';

const VIEWS = ['live', 'history'] as const;

/** What the incoming-records list shows (§10.5): the ears, the messages, the catch-up, sleep, health. */
const INCOMING = [
  'agent.socket.',
  'agent.message.',
  'agent.catchup.',
  'agent.clock.',
  'agent.health.',
];

/** Takes the ping-age sample every second; renders nothing, stays mounted. */
function PingRecorder() {
  const summary = useCoreStatus('agent')?.summary;
  const lastPingAt = typeof summary?.lastPingAt === 'string' ? summary.lastPingAt : null;
  usePingRecorder(lastPingAt);
  return null;
}

function LiveView({ onHistory }: { onHistory: () => void }) {
  const { t } = useI18n();
  const summary = useCoreStatus('agent')?.summary;
  const staleSec = typeof summary?.pingStaleSec === 'number' ? summary.pingStaleSec : 30;
  return (
    <div className="agent-live" data-testid={TESTID.agent.live}>
      <div className="agent-live__health">
        <HealthCard onHistory={onHistory} />
      </div>
      <div className="agent-live__messages">
        <RecentMessages />
      </div>
      <div className="agent-live__graph">
        <PingGraph staleSec={staleSec} />
      </div>
      <div className="agent-live__incoming" data-testid={TESTID.agent.incoming}>
        <EventLog
          fixed={{ core: 'agent', kind: INCOMING }}
          state="local"
          title="agent.log.incoming"
        />
      </div>
      <div className="agent-live__detail">
        <DetailPanel />
      </div>
      <div className="agent-live__runs">
        <h2 className="agent-card__title">{t('testbed.tab.runs')}</h2>
        <RunsPanel variant="compact" />
      </div>
    </div>
  );
}

export function AgentDashboard() {
  const { t } = useI18n();
  const [view, setView] = useLayoutView(VIEWS, 'live');
  return (
    <div className="agent-dashboard">
      <PingRecorder />
      <div role="tablist" className="tb-tabs__list agent-views" aria-label={t('agent.views')}>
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
            {t(name === 'live' ? 'agent.view.live' : 'agent.view.history')}
          </button>
        ))}
      </div>
      {view === 'live' ? (
        <LiveView
          onHistory={() => {
            // The card counts the last 24 h: the history opens on the same period.
            rememberPeriod('24h');
            setView('history');
          }}
        />
      ) : (
        <HistoryView />
      )}
      {/* The folded shared areas stay mounted across view switches (an edit
          in the config editor survives), shown only under "지난 기록". */}
      <div hidden={view !== 'history'}>
        <SharedFolds />
      </div>
    </div>
  );
}
