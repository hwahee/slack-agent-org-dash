/** A layout's fixed conditions on an event log (docs/spec.md §11 M17). */
import { describe, expect, test } from 'bun:test';

import type { TestbedEvent } from '@shared/testbed/events';

import {
  filterFromParams,
  fixedFields,
  mergeLogFilter,
  nextLogFilter,
  selectLogEvents,
  withoutFixed,
} from './log-filter';

const event = (kind: string, level: TestbedEvent['level'] = 'info') =>
  ({
    id: kind,
    kind,
    level,
    core: 'sample',
    actor: 'product',
    summary: '',
    runId: null,
  }) as TestbedEvent;

describe('fixed conditions and the screen filter', () => {
  test('the same field: the fixed one wins', () => {
    expect(
      mergeLogFilter({ run: 'current', level: 'debug', core: 'x' }, { level: 'warn' }),
    ).toEqual({ run: 'current', level: 'warn', core: 'x' });
  });

  test('fixed kinds and the screen kind: their intersection', () => {
    const fixed = { kind: ['sample.data', 'sample.connection'] };
    expect(mergeLogFilter({ run: 'current' }, fixed).kind).toEqual(fixed.kind);
    expect(mergeLogFilter({ run: 'current', kind: 'sample.data.echoed' }, fixed).kind).toBe(
      'sample.data.echoed',
    );
    expect(mergeLogFilter({ run: 'current', kind: 'sample' }, fixed).kind).toEqual(fixed.kind);
    expect(mergeLogFilter({ run: 'current', kind: 'testbed' }, fixed).kind).toEqual([]);
    expect(selectLogEvents([event('sample.data.echoed')], { run: 'all', kind: [] }, null)).toEqual(
      [],
    );
  });

  test('a fixed field is not read from the address and its input is hidden; several kinds keep the kind input', () => {
    const fromAddress = filterFromParams(new URLSearchParams('?level=debug&kind=sample&core=x'));
    expect(withoutFixed(fromAddress, { level: 'warn' })).toEqual({
      run: 'current',
      kind: 'sample',
      core: 'x',
    });
    expect([...fixedFields({ level: 'warn', kind: 'a' })].sort()).toEqual(['kind', 'level']);
    expect([...fixedFields({ kind: ['a', 'b'] })]).toEqual([]);
  });

  test('several fixed kinds pick the events under any of them, a fixed level this level or above', () => {
    const events = [
      event('sample.data.echoed'),
      event('sample.connection.opened'),
      event('sample.broadcast.sent'),
      event('testbed.fault.injected', 'warn'),
    ];
    const kinds = mergeLogFilter({ run: 'all' }, { kind: ['sample.data', 'sample.connection'] });
    expect(selectLogEvents(events, kinds, null).map((e) => e.kind)).toEqual([
      'sample.data.echoed',
      'sample.connection.opened',
    ]);
    const warn = mergeLogFilter({ run: 'all' }, { level: 'warn' });
    expect(selectLogEvents(events, warn, null).map((e) => e.kind)).toEqual([
      'testbed.fault.injected',
    ]);
  });
});

describe("state: 'local'", () => {
  test('never touches the address; url writes the filter into it and keeps other keys', () => {
    expect(nextLogFilter('local', { run: 'current' }, { kind: 'a' }, '?view=live')).toEqual({
      filter: { run: 'current', kind: 'a' },
    });
    expect(nextLogFilter('url', { run: 'current' }, { kind: 'a' }, '?view=history')).toEqual({
      filter: { run: 'current', kind: 'a' },
      search: '?view=history&kind=a',
    });
  });
});
