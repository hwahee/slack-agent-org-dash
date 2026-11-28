/**
 * `CoreOps` (docs/testbed/dashboard.md §4): one core's state, counters,
 * start / stop / reset and, for an external core, its replicas — the part of
 * the core card a layout may place on its own. The testids are the core
 * card's (`testbed.core-card.*`).
 */
import { useState } from 'react';

import type { TestbedManifest } from '@shared/testbed/control';
import type { CoreStatus } from '@shared/testbed/core';

import { testbedApi } from '../../api/endpoints';
import { useI18n } from '../../i18n/locale-context';
import { TESTID } from '../../testing/testids';
import { Badge } from '../../ui/badge';
import { errorMessage } from '../editing/errors';
import { OperateButton } from '../editing/operate-button';
import { useTestbedManifest, useTestbedStatus } from '../store/hooks';
import { applicableOps } from './core-ops';
import { ReplicaTable } from './replica-table';
import { STATE_TONE } from './state-tone';

const OPERATIONS = ['start', 'stop', 'reset'] as const;

type ManifestCore = TestbedManifest['cores'][number];

/** What `CoreOps` draws, for a core already looked up (the core card). */
export function CoreOpsBody({
  core,
  status,
  badge,
}: {
  core: ManifestCore;
  status: CoreStatus | undefined;
  badge: boolean;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const state = status?.state ?? core.state;
  const applicable = applicableOps(state, status);

  async function operate(op: (typeof OPERATIONS)[number]) {
    setBusy(op);
    setError(null);
    try {
      await testbedApi.operate(core.id, op);
    } catch (failure) {
      setError(errorMessage(failure, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="tb-core-ops">
      {badge && (
        <p className="tb-core-ops__head">
          <strong>{core.title}</strong> <Badge tone={STATE_TONE[state]}>{state}</Badge>
        </p>
      )}
      <dl className="tb-counters">
        {Object.entries(status?.counters ?? {}).map(([name, value]) => (
          <div key={name}>
            <dt className="muted">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      {core.external && status?.replicas && (
        <ReplicaTable core={core.id} replicas={status.replicas} />
      )}

      <div className="tb-core-card__ops">
        {OPERATIONS.map((op) => (
          <OperateButton
            key={op}
            variant={op === 'stop' && applicable.stop ? 'danger' : 'secondary'}
            loading={busy === op}
            disabled={!applicable[op]}
            onClick={() => void operate(op)}
            testId={TESTID.testbed.coreOp[op](core.id)}
          >
            {t(`testbed.core.${op}`)}
          </OperateButton>
        ))}
      </div>
      {error && (
        <p className="tb-editor__problems" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * One core's state badge, counters, start / stop / reset and replicas.
 * @public
 */
export function CoreOps({ core }: { core: string }) {
  const manifest = useTestbedManifest();
  const status = useTestbedStatus();
  const entry = manifest.data?.cores.find((candidate) => candidate.id === core);
  if (!entry) return null;
  return (
    <CoreOpsBody
      core={entry}
      status={status?.cores.find((candidate) => candidate.id === core)}
      badge
    />
  );
}
