/**
 * One card per core (docs/testbed/dashboard.md §1): title, kind, state and
 * counters; an external core's replicas; start / stop / reset (`CoreOps`);
 * the config editor; action buttons; the fault-rule editor. It folds away to
 * its header.
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';

import type { TestbedManifest } from '@shared/testbed/control';
import type { CoreStatus } from '@shared/testbed/core';

import { useI18n } from '../../i18n/locale-context';
import { TESTID } from '../../testing/testids';
import { Badge } from '../../ui/badge';
import { CLIENT_CORES } from '../cores';
import { ActionList } from '../editing/action-form';
import { ConfigEditor } from '../editing/config-editor';
import { FaultEditor } from '../editing/fault-editor';
import { useTestbedManifest, useTestbedStatus } from '../store/hooks';
import { CoreOpsBody } from './core-controls';
import { STATE_TONE } from './state-tone';

type ManifestCore = TestbedManifest['cores'][number];

/**
 * @public — `core` is a manifest entry or a core id (then it and its status
 * are read from the store).
 */
export function CoreCard(props: { core: ManifestCore | string; status?: CoreStatus | undefined }) {
  const manifest = useTestbedManifest();
  const live = useTestbedStatus();
  const core =
    typeof props.core === 'string'
      ? manifest.data?.cores.find((entry) => entry.id === props.core)
      : props.core;
  if (!core) return null;
  const status =
    'status' in props ? props.status : live?.cores.find((entry) => entry.id === core.id);
  return <Card core={core} status={status} />;
}

function Card({ core, status }: { core: ManifestCore; status: CoreStatus | undefined }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const state = status?.state ?? core.state;
  const module = CLIENT_CORES.find((entry) => entry.core === core.id);
  const bodyId = `tb-core-${core.id}`;

  return (
    <article className="tb-core-card" data-testid={TESTID.testbed.coreCard(core.id)}>
      <header className="tb-core-card__head">
        <button
          type="button"
          className="tb-core-card__toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          data-testid={TESTID.testbed.coreCardToggle(core.id)}
        >
          {open ? <ChevronDown aria-hidden size="1em" /> : <ChevronRight aria-hidden size="1em" />}
          <strong>{core.title}</strong>
        </button>
        <Badge tone={STATE_TONE[state]}>{state}</Badge>
      </header>
      <span className="muted tb-core-card__meta">
        {core.id} · {core.kind}
        {core.external ? ` · ${t('testbed.core.external')}` : ''}
        {status?.detail === undefined ? '' : ` · ${status.detail}`}
      </span>

      {open && (
        <div id={bodyId} className="tb-core-card__body">
          <CoreOpsBody core={core} status={status} badge={false} />

          <section className="tb-core-card__section" aria-label={t('testbed.config.title')}>
            <h3 className="tb-panel__subtitle">{t('testbed.config.title')}</h3>
            <ConfigEditor core={core.id} {...(module === undefined ? {} : { module })} />
          </section>

          {core.actions.some((action) => action.surfaces.includes('ui')) && (
            <section className="tb-core-card__section" aria-label={t('testbed.action.title')}>
              <h3 className="tb-panel__subtitle">{t('testbed.action.title')}</h3>
              <ActionList
                core={core.id}
                actions={core.actions}
                replicas={
                  core.external ? (status?.replicas ?? []).map((replica) => replica.id) : []
                }
              />
            </section>
          )}

          {core.faults.length > 0 && (
            <section className="tb-core-card__section" aria-label={t('testbed.faults.title')}>
              <h3 className="tb-panel__subtitle">{t('testbed.faults.title')}</h3>
              <FaultEditor core={core.id} kinds={core.faults} />
            </section>
          )}
        </div>
      )}
    </article>
  );
}
