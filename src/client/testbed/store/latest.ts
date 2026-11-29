/**
 * The most recent stored event that matches a filter (`useLatestEvent`). The
 * store keeps the latest 5000 events; an older match is not looked up over
 * REST — "what is true now" is read from the core's status instead
 * (docs/testbed/dashboard.md §4).
 */
import { matchesFilter, type EventFilter, type TestbedEvent } from '@shared/testbed/events';

/** The filter fields `useLatestEvent` takes. */
export type LatestEventFilter = Pick<EventFilter, 'core' | 'kind' | 'level' | 'actor'>;

export function latestEvent(
  events: readonly TestbedEvent[],
  filter: LatestEventFilter,
): TestbedEvent | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event && matchesFilter(event, filter)) return event;
  }
  return null;
}
