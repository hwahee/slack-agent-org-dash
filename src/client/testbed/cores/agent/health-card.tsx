/**
 * The receive-health card (docs/spec.md §10.5 실시간): the state in one big
 * word, what it means, since when, the ping age counting up every second, the
 * inbox and the turn, and how many messages the ears missed in the last 24 h.
 */
import type { MessageKey, MessageParams } from '@shared/i18n';
import { useState } from 'react';

import { useI18n } from '../../../i18n/locale-context';
import { TESTID } from '../../../testing/testids';
import { OperateButton, testbedApi, useCoreStatus } from '../../widgets';
import { useNow, useScan } from './hooks';
import { ageParts, localStamp, type HealthState } from './model';

type T = (key: MessageKey, params?: MessageParams) => string;

export function ageText(t: T, ms: number): string {
  const [v, unit] = ageParts(ms);
  return t(`agent.unit.${unit}`, { v });
}

const TONE: Record<HealthState, 'ok' | 'warn' | 'bad'> = {
  ok: 'ok',
  disconnected: 'warn',
  absent: 'warn',
  deaf: 'bad',
  stopped: 'bad',
};

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);

export function HealthCard({ onHistory }: { onHistory: () => void }) {
  const { t } = useI18n();
  const status = useCoreStatus('agent');
  const now = useNow();
  const summary = status?.summary ?? {};
  const rescuedSeen = status?.counters.rescuedMessages ?? 0;
  const last24h = useScan({ hours: 24 }, { everyMs: 60_000, refreshKey: rescuedSeen });
  const [reread, setReread] = useState<string | null>(null);

  const state = str(summary.health) as HealthState | null;
  const lastPingAt = str(summary.lastPingAt);
  const sinceAt = str(summary.sinceAt);
  const conn = num(summary.conn);
  const pending = num(summary.inboxPending);
  const waiting = num(summary.inboxOldestWaitingMs);
  const turn = str(summary.turnConversation);
  const turnAt = str(summary.turnStartedAt);
  const rescued = last24h.data?.messages.rescued.length;

  const readAgain = async () => {
    const out = (await testbedApi.invokeAction('agent', 'snapshot', {})) as {
      health: string;
      reason: string;
      judgedAt: string;
    };
    setReread(`${localStamp(out.judgedAt)} · ${out.health} · ${out.reason}`);
  };

  return (
    <section
      className={`agent-health agent-health--${state ? TONE[state] : 'warn'}`}
      aria-label={t('agent.health.title')}
      data-testid={TESTID.agent.healthCard}
    >
      <h2 className="agent-card__title">{t('agent.health.title')}</h2>
      {status && status.state !== 'running' && (
        <p className="agent-health__note">
          {t('agent.health.notRunning', { state: status.state })}
        </p>
      )}
      {state === null ? (
        <p className="agent-health__note">{t('agent.health.waiting')}</p>
      ) : (
        <>
          <p className="agent-health__state" data-testid={TESTID.agent.healthState}>
            {state.toUpperCase()}
          </p>
          <p className="agent-health__meaning">{t(`agent.health.meaning.${state}`)}</p>
          <p className="agent-health__ping" data-testid={TESTID.agent.pingAge}>
            {lastPingAt === null
              ? t('agent.health.pingUnknown')
              : t('agent.health.ping', { age: ageText(t, now - Date.parse(lastPingAt)) })}
          </p>
          {sinceAt !== null && (
            <p className="agent-health__line" data-testid={TESTID.agent.since}>
              {t('agent.health.since', {
                at: localStamp(sinceAt),
                age: ageText(t, now - Date.parse(sinceAt)),
              })}
              {conn !== null && <> · {t('agent.health.conn', { n: conn })}</>}
            </p>
          )}
          <p className="agent-health__line">
            {pending === null
              ? null
              : waiting === null || pending === 0
                ? t('agent.health.inbox', { n: pending })
                : t('agent.health.inboxWaiting', { n: pending, age: ageText(t, waiting) })}
            {pending !== null && ' · '}
            {turn === null
              ? t('agent.health.noTurn')
              : t('agent.health.turn', {
                  conversation: turn,
                  age: turnAt === null ? '' : ageText(t, now - Date.parse(turnAt)),
                })}
          </p>
        </>
      )}
      {rescued !== undefined && (
        <button
          type="button"
          className={`agent-health__rescued${rescued > 0 ? ' agent-health__rescued--some' : ''}`}
          data-testid={TESTID.agent.rescuedLink}
          onClick={onHistory}
        >
          {rescued > 0
            ? t('agent.health.rescued24h', { n: rescued })
            : t('agent.health.rescuedNone')}
        </button>
      )}
      <div className="agent-health__actions">
        <OperateButton
          lockable={false}
          variant="secondary"
          testId={TESTID.agent.refresh}
          onClick={() => void readAgain().catch((error: unknown) => setReread(String(error)))}
        >
          {t('agent.health.refresh')}
        </OperateButton>
        {reread !== null && (
          <span className="agent-health__reread" role="status">
            {reread}
          </span>
        )}
      </div>
    </section>
  );
}
