/** The event filter's kind: one prefix or several (any of them), docs/spec.md §11 M17. */
import { describe, expect, test } from 'bun:test';

import { eventFilterValidator, kindMatches, matchesFilter, type TestbedEvent } from './events';

const event = (kind: string) => ({ kind, level: 'info', summary: '', core: 'x' }) as TestbedEvent;

describe('kind filter', () => {
  test('a prefix matches the kind itself and everything under it, a trailing dot changes nothing', () => {
    expect(kindMatches('sample.data.echoed', 'sample.data')).toBe(true);
    expect(kindMatches('sample.data', 'sample.data')).toBe(true);
    expect(kindMatches('sample.data.echoed', 'sample.data.')).toBe(true);
    expect(kindMatches('sample.database', 'sample.data')).toBe(false);
  });

  test('several prefixes match an event under any of them', () => {
    const kinds = ['sample.data', 'sample.connection.'];
    expect(matchesFilter(event('sample.data.echoed'), { kind: kinds })).toBe(true);
    expect(matchesFilter(event('sample.connection.opened'), { kind: kinds })).toBe(true);
    expect(matchesFilter(event('sample.broadcast.sent'), { kind: kinds })).toBe(false);
  });

  test('a string or a non-empty array validates; an empty array does not', () => {
    expect(eventFilterValidator.parse({ kind: 'a' })).toEqual({ kind: 'a' });
    expect(eventFilterValidator.parse({ kind: ['a', 'b'] })).toEqual({ kind: ['a', 'b'] });
    expect(eventFilterValidator.safeParse({ kind: [] }).ok).toBe(false);
  });
});
