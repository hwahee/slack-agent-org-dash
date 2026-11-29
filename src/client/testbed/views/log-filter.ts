/**
 * The event log's filter and the address (docs/testbed/dashboard.md §1):
 * every field lives in the query string, so a link opens the same view. A
 * layout can fix some fields (`EventLog fixed`, §4): those win over the screen.
 */
import {
  kindMatches,
  matchesFilter,
  type Actor,
  type EventLevel,
  type TestbedEvent,
} from '@shared/testbed/events';

export interface LogFilter {
  core?: string;
  /** Kind prefix. */
  kind?: string;
  /** This level or above. */
  level?: EventLevel;
  actor?: Actor;
  /** An external core's replica (`r0`, `r1`, …). */
  replica?: string;
  /** `current` (default: the open Run, else everything), `all`, or a Run id. */
  run: string;
  /** Substring of `summary`. */
  text?: string;
}

const LEVELS: readonly EventLevel[] = ['debug', 'info', 'warn', 'error'];
const ACTORS: readonly Actor[] = ['product', 'human', 'agent', 'ci', 'system'];

/** Query-string names. `tab` and other keys are left alone. */
const KEYS = {
  core: 'core',
  kind: 'kind',
  level: 'level',
  actor: 'actor',
  replica: 'replica',
  run: 'run',
  text: 'q',
} as const;

export function filterFromParams(params: URLSearchParams): LogFilter {
  const value = (key: string) => {
    const raw = params.get(key);
    return raw === null || raw === '' ? undefined : raw;
  };
  const level = value(KEYS.level);
  const actor = value(KEYS.actor);
  const core = value(KEYS.core);
  const kind = value(KEYS.kind);
  const text = value(KEYS.text);
  const replica = value(KEYS.replica);
  return {
    run: value(KEYS.run) ?? 'current',
    ...(core === undefined ? {} : { core }),
    ...(kind === undefined ? {} : { kind }),
    ...(level !== undefined && (LEVELS as readonly string[]).includes(level)
      ? { level: level as EventLevel }
      : {}),
    ...(actor !== undefined && (ACTORS as readonly string[]).includes(actor)
      ? { actor: actor as Actor }
      : {}),
    ...(replica === undefined ? {} : { replica }),
    ...(text === undefined ? {} : { text }),
  };
}

/** `params` with the filter written into it (empty fields and `run=current` removed). */
export function filterToParams(filter: LogFilter, params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [field, key] of Object.entries(KEYS) as [keyof LogFilter, string][]) {
    const value = filter[field];
    if (value === undefined || value === '' || (field === 'run' && value === 'current')) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
  }
  return next;
}

/**
 * Conditions a layout fixes on one event log (`<EventLog fixed={…} />`). Each
 * field's filter input is hidden; `kind` may be several prefixes, and then the
 * screen's kind input can only narrow within them.
 */
export interface FixedLogFilter {
  core?: string;
  kind?: string | readonly string[];
  level?: EventLevel;
  actor?: Actor;
  replica?: string;
  /** `current`, `all` or a Run id (as `LogFilter.run`). */
  run?: string;
}

/** What the log filters by: the screen's filter with the fixed conditions applied. */
export type EffectiveLogFilter = Omit<LogFilter, 'kind'> & {
  /** One prefix, several (any of them), or `[]`: nothing can match. */
  kind?: string | readonly string[];
};

/** The screen fields a fixed condition takes over (their inputs are hidden, the address is not read). */
export function fixedFields(fixed: FixedLogFilter = {}): Set<keyof LogFilter> {
  const fields = new Set<keyof LogFilter>();
  for (const [field, value] of Object.entries(fixed) as [keyof FixedLogFilter, unknown][]) {
    if (value === undefined) continue;
    // Several fixed kinds leave the kind input to narrow within them.
    if (field === 'kind' && Array.isArray(value)) continue;
    fields.add(field);
  }
  return fields;
}

/** The screen's filter without the fields a fixed condition takes over. */
export function withoutFixed(filter: LogFilter, fixed: FixedLogFilter = {}): LogFilter {
  const next: LogFilter = { ...filter };
  for (const field of fixedFields(fixed)) {
    if (field === 'run') next.run = 'current';
    else delete next[field];
  }
  return next;
}

/**
 * The screen's filter and the fixed conditions together. The same field: the
 * fixed one wins. Fixed kinds and a screen kind: their intersection — the
 * screen kind if it is under one of the fixed prefixes, else the fixed
 * prefixes under it (`[]` when none: nothing matches).
 */
export function mergeLogFilter(screen: LogFilter, fixed: FixedLogFilter = {}): EffectiveLogFilter {
  const { kind: fixedKind, ...rest } = fixed;
  const merged: EffectiveLogFilter = { ...withoutFixed(screen, fixed) };
  for (const [field, value] of Object.entries(rest)) {
    if (value !== undefined) Object.assign(merged, { [field]: value });
  }
  if (fixedKind === undefined) return merged;
  if (typeof fixedKind === 'string') return { ...merged, kind: fixedKind };
  const typed = screen.kind;
  if (typed === undefined) return { ...merged, kind: fixedKind };
  if (kindMatches(typed, fixedKind)) return { ...merged, kind: typed };
  return { ...merged, kind: fixedKind.filter((prefix) => kindMatches(prefix, typed)) };
}

/**
 * The next filter of a log, and the next address when the log keeps its
 * filter there (`state: 'url'`). A `'local'` log never touches the address.
 */
export function nextLogFilter(
  state: 'url' | 'local',
  current: LogFilter,
  patch: Partial<LogFilter>,
  search: string,
): { filter: LogFilter; search?: string } {
  const filter = { ...current, ...patch };
  if (state === 'local') return { filter };
  const params = filterToParams(filter, new URLSearchParams(search)).toString();
  return { filter, search: params === '' ? '' : `?${params}` };
}

/**
 * The live events the log shows for `filter`: `run=current` is the open Run
 * (everything when none is open), `all` is everything, a Run id that Run.
 */
export function selectLogEvents(
  events: readonly TestbedEvent[],
  filter: EffectiveLogFilter,
  openRunId: string | null,
): TestbedEvent[] {
  const runId =
    filter.run === 'all'
      ? undefined
      : filter.run === 'current'
        ? (openRunId ?? undefined)
        : filter.run;
  const fields = {
    ...(filter.core === undefined ? {} : { core: filter.core }),
    ...(filter.kind === undefined
      ? {}
      : { kind: typeof filter.kind === 'string' ? filter.kind : [...filter.kind] }),
    ...(filter.level === undefined ? {} : { level: filter.level }),
    ...(filter.actor === undefined ? {} : { actor: filter.actor }),
    ...(filter.replica === undefined ? {} : { replica: filter.replica }),
    ...(filter.text === undefined ? {} : { text: filter.text }),
  };
  return events.filter(
    (event) => (runId === undefined || event.runId === runId) && matchesFilter(event, fields),
  );
}
