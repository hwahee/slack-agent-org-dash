/**
 * The event log tab (docs/testbed/dashboard.md §1): a virtual list with fixed
 * rows (time, level, actor, replica when any row has one, kind, summary)
 * under a row of column names, with a notice when nothing is there to show,
 * filters kept in the address (the text inputs keep what is typed themselves
 * and write it to the address, so fast typing and IME composition are not
 * reset by an address that has not caught up yet),
 * following at the bottom, and the count the server's sampling left out.
 * A past Run is read over REST (`GET /events?runId=…`, page by page).
 *
 * A layout may place several (docs/testbed/dashboard.md §4): `fixed` sets
 * conditions (their inputs are hidden), `state: 'local'` keeps the filter in
 * the component instead of the address, `title` names the region.
 */
import { useQuery } from '@tanstack/react-query';
import { ArrowDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { MessageKey } from '@shared/i18n';
import { useSearchParams } from 'react-router';

import { EVENT_LEVELS, type Actor, type TestbedEvent } from '@shared/testbed/events';

import { testbedApi } from '../../api/endpoints';
import { useI18n } from '../../i18n/locale-context';
import { TESTID } from '../../testing/testids';
import { Button } from '../../ui/button';
import { Select } from '../../ui/select';
import { TextField } from '../../ui/text-field';
import { useTestbed } from '../store/hooks';
import { localTime } from './event-display';
import {
  filterFromParams,
  fixedFields,
  mergeLogFilter,
  nextLogFilter,
  selectLogEvents,
  withoutFixed,
  type FixedLogFilter,
  type LogFilter,
} from './log-filter';
import { useSelection } from './selection';
import { atBottom, visibleRange } from './virtual';

const ROW_HEIGHT = 28;
const PAGE = 500;
/** A past Run is read up to this many events. */
const MAX_PAST_EVENTS = 20_000;
const ACTORS: readonly Actor[] = ['product', 'human', 'agent', 'ci', 'system'];

async function pastRunEvents(
  runId: string,
  kind: string | readonly string[] | undefined,
): Promise<TestbedEvent[]> {
  // Several kinds go to REST as they are (`?kind=a&kind=b`); none possible: no call.
  if (Array.isArray(kind) && kind.length === 0) return [];
  const all: TestbedEvent[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await testbedApi.events({
      runId,
      limit: PAGE,
      ...(kind === undefined ? {} : { kind: [kind].flat() }),
      ...(after ? { after } : {}),
    });
    all.push(...page.events);
    if (page.events.length < PAGE || all.length >= MAX_PAST_EVENTS || page.cursor === null) break;
    after = page.cursor;
  }
  return all;
}

function useRuns() {
  const { status } = useTestbed();
  return useQuery({
    queryKey: ['testbed', 'runs', status?.instanceId, status?.run?.runId ?? null] as const,
    queryFn: () => testbedApi.runs(),
    enabled: status !== null,
  });
}

/**
 * A text filter: the input is the source of what is typed (local state), and
 * each change goes to the address as a patch. Reading the value back from the
 * address would put an older value into the input while the router's update
 * is still pending, dropping characters typed in between.
 */
function FilterText({
  label,
  initial,
  placeholder,
  onChange,
  testId,
}: {
  label: string;
  initial: string;
  placeholder?: string;
  onChange: (value: string | undefined) => void;
  testId: string;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <TextField
      label={label}
      value={draft}
      {...(placeholder === undefined ? {} : { placeholder })}
      onChange={(event) => {
        setDraft(event.target.value);
        onChange(event.target.value === '' ? undefined : event.target.value);
      }}
      testId={testId}
    />
  );
}

function Filters({
  filter,
  set,
  hidden,
}: {
  filter: LogFilter;
  /** Merged into the address's current filter, not this render's `filter`. */
  set: (patch: Partial<LogFilter>) => void;
  /** The fields a fixed condition takes over: no input for them. */
  hidden: ReadonlySet<keyof LogFilter>;
}) {
  const { t } = useI18n();
  const { status } = useTestbed();
  const runs = useRuns();
  const any = { value: '' as const, label: t('testbed.log.any') };
  const replicas = [
    ...new Set((status?.cores ?? []).flatMap((core) => (core.replicas ?? []).map((r) => r.id))),
  ].sort();
  return (
    <div className="tb-log__filters">
      {!hidden.has('run') && (
        <Select
          label={t('testbed.log.run')}
          value={filter.run}
          options={[
            { value: 'current', label: t('testbed.log.runCurrent') },
            { value: 'all', label: t('testbed.log.runAll') },
            ...(runs.data ?? []).map((run) => ({
              value: run.runId,
              label: `${run.label} (${run.runId})`,
            })),
          ]}
          onChange={(run) => set({ run })}
          testId={TESTID.testbed.eventLog.filter('run')}
        />
      )}
      {!hidden.has('core') && (
        <Select
          label={t('testbed.log.core')}
          value={filter.core ?? ''}
          options={[
            any,
            ...(status?.cores ?? []).map((core) => ({ value: core.id, label: core.id })),
            { value: 'testbed', label: 'testbed' },
          ]}
          onChange={(core) => set({ core: core === '' ? undefined : core })}
          testId={TESTID.testbed.eventLog.filter('core')}
        />
      )}
      {!hidden.has('kind') && (
        <FilterText
          label={t('testbed.log.kind')}
          initial={filter.kind ?? ''}
          placeholder="sample.data"
          onChange={(kind) => set({ kind })}
          testId={TESTID.testbed.eventLog.filter('kind')}
        />
      )}
      {!hidden.has('level') && (
        <Select
          label={t('testbed.log.level')}
          value={filter.level ?? ''}
          options={[
            any,
            ...EVENT_LEVELS.map((level) => ({
              value: level,
              label: `≥ ${level}`,
            })),
          ]}
          onChange={(level) => set({ level: level === '' ? undefined : level })}
          testId={TESTID.testbed.eventLog.filter('level')}
        />
      )}
      {!hidden.has('actor') && (
        <Select
          label={t('testbed.log.actor')}
          value={filter.actor ?? ''}
          options={[any, ...ACTORS.map((actor) => ({ value: actor, label: actor }))]}
          onChange={(actor) => set({ actor: actor === '' ? undefined : actor })}
          testId={TESTID.testbed.eventLog.filter('actor')}
        />
      )}
      {!hidden.has('replica') && (replicas.length > 0 || filter.replica !== undefined) && (
        <Select
          label={t('testbed.log.replica')}
          value={filter.replica ?? ''}
          options={[any, ...replicas.map((replica) => ({ value: replica, label: replica }))]}
          onChange={(replica) => set({ replica: replica === '' ? undefined : replica })}
          testId={TESTID.testbed.eventLog.filter('replica')}
        />
      )}
      <FilterText
        label={t('testbed.log.search')}
        initial={filter.text ?? ''}
        onChange={(text) => set({ text })}
        testId={TESTID.testbed.eventLog.filter('text')}
      />
    </div>
  );
}

/** How many `state: 'url'` logs are on screen: more than one share one address. */
let urlLogs = 0;

/** @public (docs/testbed/dashboard.md §4) */
export interface EventLogProps {
  /** 고정 조건. 이 조건의 필터 칸은 숨기고, 화면의 필터와 함께 적용함 */
  fixed?: FixedLogFilter;
  /** 필터를 어디에 둘지. 'url'(기본): 주소에. 'local': 컴포넌트 안에만 */
  state?: 'url' | 'local';
  /** 영역 이름(aria-label). 한 화면에 로그가 둘 이상이면 필수 */
  title?: MessageKey;
}

export function EventLog({ fixed, state = 'url', title }: EventLogProps = {}) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [local, setLocal] = useState<LogFilter>({ run: 'current' });
  const screen = withoutFixed(state === 'url' ? filterFromParams(params) : local, fixed);
  const filter = mergeLogFilter(screen, fixed);
  const hidden = fixedFields(fixed);
  const { events, status, omitted } = useTestbed();
  const { selected, select } = useSelection();
  const openRunId = status?.run?.runId ?? null;
  const past = filter.run !== 'current' && filter.run !== 'all' && filter.run !== openRunId;

  useEffect(() => {
    if (state !== 'url') return;
    urlLogs += 1;
    if (urlLogs > 1 && process.env.NODE_ENV !== 'production') {
      console.warn(
        "EventLog: more than one state: 'url' log is on screen; they share one address. Give the others state: 'local'.",
      );
    }
    return () => {
      urlLogs -= 1;
    };
  }, [state]);

  const pastKind = filter.kind;
  const pastEvents = useQuery({
    queryKey: ['testbed', 'run-events', filter.run, pastKind ?? null] as const,
    queryFn: () => pastRunEvents(filter.run, pastKind),
    enabled: past,
    staleTime: Infinity,
  });
  const source = past ? (pastEvents.data ?? []) : events;
  const rows = selectLogEvents(source, past ? { ...filter, run: 'all' } : filter, openRunId);
  const withReplica = rows.some((event) => event.replica !== undefined);

  const viewport = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(480);
  const [following, setFollowing] = useState(true);
  const [seen, setSeen] = useState(0);
  // Whether the log is laid out at all: a log drawn hidden (a folded region,
  // another view: `display: none`) has no height and cannot scroll.
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setHeight(element.clientHeight);
      setShown(element.clientHeight > 0);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Following: stay at the bottom as rows come in, and when the log comes into
  // sight (hidden, it could not scroll; hidden again, the browser put it back
  // at the top). If the person scrolled up since the last automatic scroll
  // (and the scroll event has not landed yet), stop following instead of
  // pulling them back down.
  const autoTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!following || !element) return;
    if (element.clientHeight === 0) {
      // Hidden: nothing to scroll now; coming back is not the person scrolling up.
      autoTop.current = null;
      return;
    }
    if (autoTop.current !== null && element.scrollTop < autoTop.current - ROW_HEIGHT / 2) {
      setFollowing(false);
      setSeen(rows.length);
      return;
    }
    element.scrollTop = element.scrollHeight;
    autoTop.current = element.scrollTop;
  }, [following, rows.length, shown]);

  // Not following and back in sight: put the viewport back where the person
  // left it (the browser moved it to the top while it was hidden).
  const leftAt = useRef(0);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!shown || following || !element) return;
    if (element.scrollTop !== leftAt.current) element.scrollTop = leftAt.current;
  }, [shown, following]);

  const range = visibleRange({
    scrollTop,
    viewportHeight: height,
    rowHeight: ROW_HEIGHT,
    count: rows.length,
  });
  const unseen = following ? 0 : Math.max(0, rows.length - seen);
  const loading = past && pastEvents.isFetching;

  return (
    <div
      className={withReplica ? 'tb-log tb-log--replica' : 'tb-log'}
      data-testid={TESTID.testbed.eventLog.root}
      {...(title === undefined ? {} : { role: 'region', 'aria-label': t(title) })}
    >
      <Filters
        filter={screen}
        hidden={hidden}
        set={(patch) => {
          if (state === 'local') {
            setLocal((current) => nextLogFilter('local', current, patch, '').filter);
            return;
          }
          // From the address as it is now (window.location, not the router's
          // copy), so keys the router did not write (a layout's `?view=`) stay.
          setParams(
            () => {
              const now = window.location.search;
              const next = nextLogFilter(
                'url',
                filterFromParams(new URLSearchParams(now)),
                patch,
                now,
              );
              return new URLSearchParams(next.search ?? '');
            },
            { replace: true },
          );
        }}
      />
      <div className="tb-log__meta muted" role="status">
        <span data-testid={TESTID.testbed.eventLog.count}>
          {t('testbed.log.count', { n: rows.length })}
        </span>
        {omitted > 0 && (
          <span data-testid={TESTID.testbed.eventLog.omitted}>
            {t('testbed.log.omitted', { n: omitted })}
          </span>
        )}
        {loading && <span>{t('common.loading')}</span>}
      </div>
      <div className="tb-log__frame">
        <div className="tb-log__head">
          <span>{t('testbed.log.column.time')}</span>
          <span>{t('testbed.log.column.level')}</span>
          <span>{t('testbed.log.column.actor')}</span>
          {withReplica && <span>{t('testbed.log.column.replica')}</span>}
          <span>{t('testbed.log.column.kind')}</span>
          <span>{t('testbed.log.column.summary')}</span>
        </div>
        <div
          ref={viewport}
          className="tb-log__viewport"
          role="list"
          aria-label={t(title ?? 'testbed.tab.events')}
          onScroll={(event) => {
            const element = event.currentTarget;
            setScrollTop(element.scrollTop);
            if (element.clientHeight > 0) leftAt.current = element.scrollTop;
            const bottom = atBottom({
              scrollTop: element.scrollTop,
              viewportHeight: element.clientHeight,
              scrollHeight: element.scrollHeight,
              rowHeight: ROW_HEIGHT,
            });
            if (bottom) autoTop.current = element.scrollTop;
            if (bottom !== following) {
              setFollowing(bottom);
              setSeen(rows.length);
            }
          }}
        >
          <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
            {rows.slice(range.start, range.end).map((event, offset) => (
              <button
                key={event.id}
                type="button"
                role="listitem"
                className="tb-log__row"
                data-level={event.level}
                aria-current={selected?.id === event.id || undefined}
                style={{ top: (range.start + offset) * ROW_HEIGHT, height: ROW_HEIGHT }}
                onClick={() => select(event)}
                data-testid={TESTID.testbed.eventLog.row(event.id)}
              >
                <span className="tb-log__time">{localTime(event.ts)}</span>
                <span className="tb-log__level">{event.level}</span>
                <span className="tb-log__actor">{event.actor}</span>
                {withReplica && <span className="tb-log__replica">{event.replica ?? ''}</span>}
                <span className="tb-log__kind">{event.kind}</span>
                <span className="tb-log__summary">{event.summary}</span>
              </button>
            ))}
          </div>
        </div>
        {rows.length === 0 && !loading && (
          <p className="tb-log__empty muted" data-testid={TESTID.testbed.eventLog.empty}>
            {t(source.length === 0 ? 'testbed.log.noEvents' : 'testbed.log.noMatch')}
          </p>
        )}
      </div>
      {!following && (
        <Button
          variant="secondary"
          onClick={() => {
            autoTop.current = null;
            setFollowing(true);
          }}
          testId={TESTID.testbed.eventLog.jumpLatest}
        >
          <ArrowDown aria-hidden size="1em" />
          {t('testbed.log.jumpLatest', { n: unseen })}
        </Button>
      )}
    </div>
  );
}
