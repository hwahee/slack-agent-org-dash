/**
 * "지난 기록" (docs/spec.md §10.5): a period, the period's sums
 * (`scan_history`), the time axis, the missed messages and the disconnects,
 * the full event log (opened on demand) and, in `SharedFolds`, the other
 * shared widgets folded (agent timeline, settings and core, connection).
 */
import { useState } from 'react';

import { useI18n } from '../../../i18n/locale-context';
import { TESTID } from '../../../testing/testids';
import {
  ActionList,
  AgentTimeline as SharedAgentTimeline,
  Collapsible,
  ConfigEditor,
  ConnectionPanel,
  CoreOps,
  DetailPanel,
  EventLog,
  useCoreStatus,
  useTestbedEvents,
  useTestbedManifest,
} from '../../widgets';
import { ageText } from './health-card';
import { useNow, useScan, type ScanInput } from './hooks';
import {
  buildTimeline,
  localStamp,
  periodFromSearch,
  PERIODS,
  searchWithPeriod,
  timeIn,
  type HealthState,
  type Period,
} from './model';
import { AgentTimeline } from './timeline';

const HOUR = 3_600_000;

/** What the time axis draws (and the deaf card sums). */
const TIMELINE_KINDS = [
  'agent.tail.started',
  'agent.health.changed',
  'agent.socket.hello',
  'agent.socket.closed',
  'agent.clock.gap',
  'agent.message.observed',
  'agent.catchup.ran',
];

/** Opens "지난 기록" on `period`: the history view reads it from the address. */
export function rememberPeriod(period: Period): void {
  const { pathname, search, hash } = window.location;
  window.history.replaceState(
    window.history.state,
    '',
    `${pathname}${searchWithPeriod(search, period)}${hash}`,
  );
}
const MAX_MS = 168 * HOUR;

/** `datetime-local` value (local time, minutes) for a time. */
function localInput(ms: number): string {
  const date = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

export function HistoryView() {
  const { t } = useI18n();
  const now = useNow(60_000);
  const [period, setPeriodState] = useState<Period | 'custom'>(
    () => periodFromSearch(window.location.search) ?? '6h',
  );
  const setPeriod = (next: Period | 'custom') => {
    setPeriodState(next);
    if (next !== 'custom') rememberPeriod(next);
  };
  const [custom, setCustom] = useState(() => ({
    from: localInput(Date.now() - 24 * HOUR),
    to: localInput(Date.now()),
  }));
  const [applied, setApplied] = useState<{ from: number; to: number } | null>(null);

  const customFrom = Date.parse(custom.from);
  const customTo = Date.parse(custom.to);
  const customOk =
    Number.isFinite(customFrom) &&
    Number.isFinite(customTo) &&
    customFrom < customTo &&
    customTo - customFrom <= MAX_MS;

  const range = period === 'custom' ? applied : { from: now - PERIODS[period] * HOUR, to: now };
  const input: ScanInput | null =
    period === 'custom'
      ? applied && {
          since: new Date(applied.from).toISOString(),
          until: new Date(applied.to).toISOString(),
        }
      : { hours: PERIODS[period] };
  const scan = useScan(input, { everyMs: period === 'custom' ? 0 : 60_000 });
  const data = scan.data;

  const events = useTestbedEvents({ core: 'agent', kind: TIMELINE_KINDS });
  const summary = useCoreStatus('agent')?.summary;
  const current =
    typeof summary?.health === 'string' && typeof summary.sinceAt === 'string'
      ? { state: summary.health as HealthState, sinceAt: Date.parse(summary.sinceAt) }
      : null;
  const line = range && buildTimeline(events, range.from, range.to, data, current);
  const deaf = line ? timeIn(line, 'deaf') : null;
  const deafNow = current?.state === 'deaf' && period !== 'custom';

  return (
    <div className="agent-history" data-testid={TESTID.agent.history.root}>
      <div className="agent-history__period" role="group" aria-label={t('agent.history.period')}>
        <span className="agent-history__label">{t('agent.history.period')}</span>
        {([...Object.keys(PERIODS), 'custom'] as (Period | 'custom')[]).map((name) => (
          <button
            key={name}
            type="button"
            className="agent-chip"
            aria-pressed={period === name}
            data-testid={TESTID.agent.history.period(name)}
            onClick={() => setPeriod(name)}
          >
            {name === 'custom' ? t('agent.history.custom') : name}
          </button>
        ))}
        {period === 'custom' && (
          <span className="agent-history__custom">
            <label>
              {t('agent.history.from')}{' '}
              <input
                type="datetime-local"
                value={custom.from}
                onChange={(event) => setCustom({ ...custom, from: event.target.value })}
              />
            </label>
            <label>
              {t('agent.history.to')}{' '}
              <input
                type="datetime-local"
                value={custom.to}
                onChange={(event) => setCustom({ ...custom, to: event.target.value })}
              />
            </label>
            <button
              type="button"
              className="agent-chip"
              disabled={!customOk}
              onClick={() => setApplied({ from: customFrom, to: customTo })}
            >
              {t('agent.history.apply')}
            </button>
          </span>
        )}
      </div>

      {scan.error && (
        <p className="agent-history__error" role="alert">
          {t('agent.history.error', { message: scan.error.message })}
        </p>
      )}

      {data && (
        <div className="agent-summary">
          <SummaryCard
            name="rescued"
            title={t('agent.summary.rescued')}
            value={data.messages.rescued.length}
            bad={data.messages.rescued.length > 0}
            detail={t('agent.summary.received', {
              total: data.messages.socket + data.messages.catchup,
              socket: data.messages.socket,
              catchup: data.messages.catchup,
            })}
          />
          {deaf && (
            <SummaryCard
              name="deaf"
              title={t('agent.summary.deaf')}
              value={deaf.ms > 0 ? ageText(t, deaf.ms) : 0}
              bad={deaf.ms > 0}
              detail={t(deafNow ? 'agent.summary.deafNow' : 'agent.summary.deafDetail', {
                n: deaf.stretches,
              })}
            />
          )}
          <SummaryCard
            name="closes"
            title={t('agent.summary.closes')}
            value={data.socket.closes.length}
            bad={data.socket.closes.length > 0}
            detail={t('agent.summary.closesDetail', {
              connections: data.socket.connections,
              requests: data.socket.disconnectRequests,
            })}
          />
          <SummaryCard
            name="gaps"
            title={t('agent.summary.gaps')}
            value={data.clockGaps.count}
            detail={t('agent.summary.gapsDetail', {
              n: data.clockGaps.count,
              total: ageText(t, data.clockGaps.totalMs),
            })}
          />
          <SummaryCard
            name="turns"
            title={t('agent.summary.turns')}
            value={data.turns.count}
            bad={data.turns.failed > 0}
            detail={t('agent.summary.turnsDetail', { failed: data.turns.failed })}
          />
        </div>
      )}

      {line && <AgentTimeline line={line} events={events} />}

      {data && (
        <div className="agent-lists">
          <section aria-label={t('agent.list.rescued')} data-testid={TESTID.agent.history.rescued}>
            <h2 className="agent-card__title">{t('agent.list.rescued')}</h2>
            {data.messages.rescued.length === 0 ? (
              <p className="agent-muted">{t('agent.list.none')}</p>
            ) : (
              <ol className="agent-list">
                {data.messages.rescued.map((message) => (
                  <li key={message.id}>
                    <span className="agent-list__when">
                      {t('agent.list.sent', {
                        at: localStamp(Date.parse(message.t) - message.delayMs),
                      })}
                    </span>{' '}
                    <span className="agent-list__strong">
                      {t('agent.list.delay', { age: ageText(t, message.delayMs) })}
                    </span>{' '}
                    <code>{message.id}</code>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <section aria-label={t('agent.list.closes')} data-testid={TESTID.agent.history.closes}>
            <h2 className="agent-card__title">{t('agent.list.closes')}</h2>
            {data.socket.closes.length === 0 ? (
              <p className="agent-muted">{t('agent.list.none')}</p>
            ) : (
              <ol className="agent-list">
                {[...data.socket.closes].reverse().map((close) => (
                  <li key={`${close.t}-${close.conn}`}>
                    <span className="agent-list__when">{localStamp(close.t)}</span> #{close.conn}{' '}
                    code {close.code} · {t('agent.list.lived', { age: ageText(t, close.livedMs) })}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}

      <EventsFold />
    </div>
  );
}

/**
 * The full event log and its detail. Mounted when opened (the log follows the
 * latest rows only when it mounts visible); its filters live in the address,
 * so closing and opening again keeps them.
 */
function EventsFold() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <section className="agent-fold" data-testid={TESTID.agent.history.events}>
      <button
        type="button"
        className="agent-fold__toggle"
        aria-expanded={open}
        data-testid={TESTID.agent.history.eventsToggle}
        onClick={() => setOpen(!open)}
      >
        {open ? '▾' : '▸'} {t('agent.fold.events')}
      </button>
      {open && (
        <div className="agent-folds__events">
          <EventLog title="testbed.tab.events" />
          <DetailPanel />
        </div>
      )}
    </section>
  );
}

/** The rarely used shared widgets, folded (docs/spec.md §10.5 요청 시 표시). */
export function SharedFolds() {
  const { t } = useI18n();
  const manifest = useTestbedManifest();
  const agent = manifest.data?.cores.find((core) => core.id === 'agent');
  return (
    <div className="agent-folds">
      <Collapsible id="agent-timeline" title={t('testbed.tab.agent')}>
        <SharedAgentTimeline />
      </Collapsible>
      <Collapsible id="agent-settings" title={t('agent.fold.settings')}>
        {agent && (
          <div className="agent-folds__settings">
            <section aria-label="core" data-agent-area="core">
              <CoreOps core="agent" />
            </section>
            <section aria-label="config" data-agent-area="config">
              <ConfigEditor core="agent" />
            </section>
            <section aria-label="actions" data-agent-area="actions">
              <ActionList
                core="agent"
                actions={agent.actions.filter((action) => action.surfaces.includes('ui'))}
              />
            </section>
          </div>
        )}
      </Collapsible>
      <Collapsible id="agent-connection" title={t('testbed.connection.title')}>
        <ConnectionPanel />
      </Collapsible>
    </div>
  );
}

function SummaryCard({
  name,
  title,
  value,
  detail,
  bad = false,
}: {
  name: string;
  title: string;
  value: number | string;
  detail: string;
  bad?: boolean;
}) {
  return (
    <section
      className={`agent-stat${bad ? ' agent-stat--bad' : ''}`}
      aria-label={title}
      data-testid={TESTID.agent.history.summary(name)}
    >
      <h2 className="agent-stat__title">{title}</h2>
      <p className="agent-stat__value">{value}</p>
      <p className="agent-stat__detail">{detail}</p>
    </section>
  );
}
