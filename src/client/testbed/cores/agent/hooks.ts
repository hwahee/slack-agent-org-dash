/**
 * The agent layout's hooks: a ticking clock, the ping-age samples of the live
 * graph (kept outside React, so switching views keeps the last 5 minutes),
 * and `scan_history` (a read-only action: it runs under a lease too).
 */
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { testbedApi } from '../../widgets';
import { addSample, type Sample, type ScanResult } from './model';

/** `Date.now()`, again every `everyMs`. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

// ── Ping-age samples ───────────────────────────────────────────────────────

let samples: Sample[] = [];
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getSamples = () => samples;

/** The last 5 minutes of ping ages, one a second. */
export function usePingSamples(): readonly Sample[] {
  return useSyncExternalStore(subscribe, getSamples, getSamples);
}

/**
 * Takes one sample a second from the latest `lastPingAt` (null: unknown). Mount
 * once, where it stays mounted: the samples live as long as the page.
 */
export function usePingRecorder(lastPingAt: string | null): void {
  const latest = useRef(lastPingAt);
  useEffect(() => {
    latest.current = lastPingAt;
  }, [lastPingAt]);
  useEffect(() => {
    const take = () => {
      const now = Date.now();
      const at = latest.current;
      samples = addSample(samples, {
        t: now,
        ageSec: at === null ? null : Math.max(0, (now - Date.parse(at)) / 1000),
      });
      for (const listener of listeners) listener();
    };
    take();
    const timer = setInterval(take, 1000);
    return () => clearInterval(timer);
  }, []);
}

// ── scan_history ───────────────────────────────────────────────────────────

export type ScanInput = { hours: number } | { since: string; until: string };

/**
 * `agent.scan_history` for the period, again every `everyMs` (`0`: only when
 * the input or `refreshKey` changes). The core reads files only.
 */
export function useScan(
  input: ScanInput | null,
  { everyMs = 0, refreshKey = 0 }: { everyMs?: number; refreshKey?: unknown } = {},
): UseQueryResult<ScanResult> {
  return useQuery({
    queryKey: ['agent', 'scan_history', input, refreshKey] as const,
    queryFn: () =>
      testbedApi.invokeAction('agent', 'scan_history', input ?? {}) as Promise<ScanResult>,
    enabled: input !== null,
    refetchInterval: everyMs > 0 ? everyMs : false,
    placeholderData: (previous) => previous,
  });
}
