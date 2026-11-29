/**
 * The last 5 minutes of ping age, one sample a second, with the
 * `pingStaleSec` limit as a line (docs/spec.md §10.5 실시간). A deaf socket's
 * age climbs past the top; the graph says so instead of rescaling, so the
 * limit stays where the eye expects it. SVG, no chart library.
 */
import { useI18n } from '../../../i18n/locale-context';
import { TESTID } from '../../../testing/testids';
import { ageText } from './health-card';
import { usePingSamples } from './hooks';
import { graphLines } from './model';

const W = 600;
const H = 120;

export function PingGraph({ staleSec }: { staleSec: number }) {
  const { t } = useI18n();
  const samples = usePingSamples();
  const now = samples.at(-1)?.t ?? 0;
  const { runs, top, limitY, clipped, latest: point } = graphLines(samples, now, staleSec, W, H);
  const latest = samples.at(-1)?.ageSec ?? null;
  const label = t('agent.graph.label', {
    age: latest === null ? t('agent.graph.unknown') : ageText(t, latest * 1000),
  });

  return (
    <section className="agent-graph" data-testid={TESTID.agent.pingGraph}>
      <div className="agent-graph__head">
        <h2 className="agent-card__title">{t('agent.graph.title')}</h2>
        <span className="agent-graph__now">
          {latest === null ? t('agent.graph.unknown') : ageText(t, latest * 1000)}
        </span>
      </div>
      <div className="agent-graph__plot">
        <svg
          className="agent-graph__svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={label}
        >
          <line className="agent-graph__limit" x1={0} x2={W} y1={limitY} y2={limitY} />
          {runs.map((points, index) => (
            <polyline
              key={index}
              className={`agent-graph__line${clipped ? ' agent-graph__line--stale' : ''}`}
              points={points}
            />
          ))}
          {point && (
            // A zero-length line with a round cap: a dot that stays round under preserveAspectRatio="none".
            <line
              className={`agent-graph__dot${point.stale ? ' agent-graph__dot--stale' : ''}`}
              x1={point.x}
              x2={point.x}
              y1={point.y}
              y2={point.y}
            />
          )}
        </svg>
        <span className="agent-graph__ylabel agent-graph__ylabel--top">
          {t('agent.graph.top', { n: top })}
        </span>
        <span
          className="agent-graph__ylabel agent-graph__ylabel--limit"
          style={{ top: `${(limitY / H) * 100}%` }}
        >
          {t('agent.graph.limit', { n: staleSec })}
        </span>
        <span className="agent-graph__ylabel agent-graph__ylabel--bottom">
          {t('agent.graph.top', { n: 0 })}
        </span>
      </div>
      <div className="agent-graph__axis">
        <span>−5:00</span>
        {clipped && (
          <span className="agent-graph__clipped">{t('agent.graph.clipped', { n: top })}</span>
        )}
        <span>0:00</span>
      </div>
    </section>
  );
}
