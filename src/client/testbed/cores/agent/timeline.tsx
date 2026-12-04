/**
 * The history view's time axis (docs/spec.md §10.3, §10.5 지난 기록): the
 * state band on top, one bar per connection (a closed one ends with a mark),
 * sleeps as shaded spans across every lane, message dots (socket / catch-up /
 * missed) and catch-up ticks, the part outside the records read hatched.
 * SVG drawn from `buildTimeline` (done by the history view, which also sums
 * it up). On narrow screens the drawing keeps its size and scrolls sideways.
 */
import type { TestbedEvent } from '@shared/testbed/events';
import { useEffect, useRef } from 'react';

import { useI18n } from '../../../i18n/locale-context';
import { TESTID } from '../../../testing/testids';
import { useSelection } from '../../widgets';
import { ageText } from './health-card';
import { localStamp, xOf, type Timeline } from './model';

const W = 1000;
const LABEL = 92;
const PLOT = W - LABEL;
const LANE = { health: 6, connections: 30, messages: 62 } as const;
const H = 96;

export function AgentTimeline({
  line,
  events,
}: {
  line: Timeline;
  events: readonly TestbedEvent[];
}) {
  const { t } = useI18n();
  const { select } = useSelection();
  const { from, to } = line;
  const x = (time: number) => LABEL + xOf(time, from, to, PLOT);
  const byId = new Map(events.map((event) => [event.id, event]));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((share) => from + (to - from) * share);
  const uncovered = line.coveredFrom ?? to;
  // Narrow screens scroll the drawing sideways: start at the newest end.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = scroller.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, []);

  return (
    <section className="agent-timeline" data-testid={TESTID.agent.history.timeline}>
      <h2 className="agent-card__title">{t('agent.timeline.title')}</h2>
      <div className="agent-timeline__scroll" ref={scroller}>
        <svg
          className="agent-timeline__svg"
          viewBox={`0 0 ${W} ${H + 16}`}
          role="img"
          aria-label={t('agent.timeline.title')}
        >
          <defs>
            <pattern
              id="agent-hatch"
              width="8"
              height="8"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line className="agent-timeline__hatch" x1="0" y1="0" x2="0" y2="8" />
            </pattern>
          </defs>
          <text className="agent-timeline__lane" x={0} y={LANE.health + 11}>
            {t('agent.timeline.health')}
          </text>
          <text className="agent-timeline__lane" x={0} y={LANE.connections + 12}>
            {t('agent.timeline.connections')}
          </text>
          <text className="agent-timeline__lane" x={0} y={LANE.messages + 12}>
            {t('agent.timeline.messages')}
          </text>

          {uncovered > from && (
            <rect
              className="agent-timeline__uncovered"
              x={x(from)}
              y={0}
              width={Math.max(0, x(uncovered) - x(from))}
              height={H}
              fill="url(#agent-hatch)"
            />
          )}
          {line.gaps.map((gap) => (
            <rect
              key={`gap-${gap.to}`}
              className="agent-timeline__gap"
              x={x(gap.from)}
              y={0}
              width={Math.max(1, x(gap.to) - x(gap.from))}
              height={H}
            >
              <title>{`${t('agent.timeline.gaps')} ${localStamp(gap.from)}–${localStamp(gap.to)} (${ageText(t, gap.value)})`}</title>
            </rect>
          ))}
          {line.health.map((segment) => (
            <rect
              key={`h-${segment.from}`}
              className={`agent-timeline__health agent-timeline__health--${segment.value}`}
              x={x(segment.from)}
              y={LANE.health}
              width={Math.max(1, x(segment.to) - x(segment.from))}
              height={14}
            >
              <title>{`${segment.value} ${localStamp(segment.from)}–${localStamp(segment.to)}`}</title>
            </rect>
          ))}
          {line.connections.map((bar) => (
            <g key={`c-${bar.value.conn}-${bar.from}`}>
              <rect
                className="agent-timeline__conn"
                x={x(bar.from)}
                y={LANE.connections}
                width={Math.max(1, x(bar.to) - x(bar.from))}
                height={16}
              >
                <title>{`#${bar.value.conn} ${localStamp(bar.from)}–${bar.value.closed ? localStamp(bar.to) : '…'}${bar.value.code === undefined ? '' : ` code ${bar.value.code}`}`}</title>
              </rect>
              {bar.value.closed && (
                <line
                  className={
                    bar.value.dropped ? 'agent-timeline__reconnect' : 'agent-timeline__close'
                  }
                  x1={x(bar.to)}
                  x2={x(bar.to)}
                  y1={LANE.connections - 4}
                  y2={LANE.connections + 20}
                />
              )}
            </g>
          ))}
          {line.catchups.map((run) => (
            <line
              key={`k-${run.t}`}
              className={`agent-timeline__catchup agent-timeline__catchup--${run.trigger === 'poll' ? 'poll' : 'connected'}`}
              x1={x(run.t)}
              x2={x(run.t)}
              y1={LANE.messages - 6}
              y2={LANE.messages + 22}
            >
              <title>{`${t('agent.timeline.catchupRun')} ${localStamp(run.t)} (${run.trigger}, ${run.found})`}</title>
            </line>
          ))}
          {line.messages.map((dot) => {
            const event = dot.eventId === undefined ? undefined : byId.get(dot.eventId);
            const kind = dot.rescued ? 'rescued' : dot.path;
            return (
              <circle
                key={`m-${dot.t}-${dot.eventId ?? 'scan'}`}
                className={`agent-timeline__msg agent-timeline__msg--${kind}`}
                cx={x(dot.t)}
                cy={LANE.messages + 8}
                r={dot.rescued ? 6 : 4.5}
                onClick={event ? () => select(event) : undefined}
              >
                <title>
                  {t('agent.timeline.dot', {
                    at: localStamp(dot.t),
                    path: t(
                      dot.rescued
                        ? 'agent.timeline.rescued'
                        : dot.path === 'socket'
                          ? 'agent.timeline.socketMsg'
                          : 'agent.timeline.catchupMsg',
                    ),
                    delay: ageText(t, dot.delayMs),
                    outcome: dot.outcome,
                  })}
                </title>
              </circle>
            );
          })}
          {ticks.map((tick) => (
            <text
              key={`t-${tick}`}
              className="agent-timeline__tick"
              x={x(tick)}
              y={H + 13}
              textAnchor={tick === from ? 'start' : tick === to ? 'end' : 'middle'}
            >
              {localStamp(tick)}
            </text>
          ))}
        </svg>
      </div>
      <ul className="agent-timeline__legend">
        <li>
          <span className="agent-swatch agent-swatch--ok" /> {t('agent.legend.ok')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--bad" /> {t('agent.legend.bad')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--warn" /> {t('agent.legend.warn')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--blank" /> {t('agent.legend.unknown')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--conn" /> {t('agent.legend.connection')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--close" /> {t('agent.legend.close')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--reconnect" /> {t('agent.legend.reconnect')}
        </li>
        <li>
          <span className="agent-legend agent-legend--socket" /> {t('agent.timeline.socketMsg')}
        </li>
        <li>
          <span className="agent-legend agent-legend--catchup" /> {t('agent.timeline.catchupMsg')}
        </li>
        <li>
          <span className="agent-legend agent-legend--rescued" /> {t('agent.timeline.rescued')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--tick-poll" /> {t('agent.legend.catchupPoll')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--tick-connected" />{' '}
          {t('agent.legend.catchupConnected')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--gap" /> {t('agent.timeline.gaps')}
        </li>
        <li>
          <span className="agent-swatch agent-swatch--uncovered" /> {t('agent.legend.uncovered')}
        </li>
      </ul>
      {line.coveredFrom !== null && line.coveredFrom > from && (
        <p className="agent-timeline__note">
          {t('agent.timeline.notCovered', { at: localStamp(line.coveredFrom) })}
        </p>
      )}
    </section>
  );
}
