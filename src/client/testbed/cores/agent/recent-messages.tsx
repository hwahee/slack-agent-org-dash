/**
 * The latest DMs the agent observed (docs/spec.md §10.3 메시지 최근 목록):
 * when the person sent each one, by which path it arrived, how late, and
 * whether the ears missed it — the answer to "did my message come in, how,
 * how late" without reading the event log. Click a row for its detail.
 */
import { useI18n } from '../../../i18n/locale-context';
import { TESTID } from '../../../testing/testids';
import { useSelection, useTestbedEvents } from '../../widgets';
import { ageText } from './health-card';
import { localClock, recentMessages } from './model';

const KINDS = ['agent.message.observed', 'agent.tail.started'];

export function RecentMessages() {
  const { t } = useI18n();
  const events = useTestbedEvents({ core: 'agent', kind: KINDS });
  const { select } = useSelection();
  const byId = new Map(events.map((event) => [event.id, event]));
  const messages = recentMessages(events, 5);

  return (
    <section
      className="agent-messages"
      aria-label={t('agent.messages.title')}
      data-testid={TESTID.agent.messages}
    >
      <h2 className="agent-card__title">{t('agent.messages.title')}</h2>
      {messages.length === 0 ? (
        <p className="agent-muted">{t('agent.messages.none')}</p>
      ) : (
        <ol className="agent-messages__list">
          {messages.map((message) => {
            const event = byId.get(message.eventId);
            return (
              <li key={message.eventId}>
                <button
                  type="button"
                  className={`agent-messages__row${message.rescued ? ' agent-messages__row--missed' : ''}`}
                  onClick={event ? () => select(event) : undefined}
                >
                  <span className="agent-messages__when">
                    {t('agent.messages.sent', { at: localClock(message.sentAt) })}
                  </span>
                  <span
                    className={`agent-messages__path agent-messages__path--${message.rescued ? 'missed' : message.path}`}
                  >
                    {message.rescued
                      ? t('agent.messages.missed')
                      : t(
                          message.path === 'socket'
                            ? 'agent.messages.socket'
                            : 'agent.messages.catchup',
                        )}
                  </span>
                  <span className="agent-messages__delay">
                    {t('agent.list.delay', { age: ageText(t, message.delayMs) })}
                  </span>
                  <span className="agent-messages__id">{message.id}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
