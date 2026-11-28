/** Every area a layout must reach, for the cores in the manifest (docs/testbed/verification.md §5). */
import { manifestCores } from '../helpers';
import type { RevealTarget } from '../layout/types';

export async function allAreas(): Promise<RevealTarget[]> {
  const cores = await manifestCores();
  return [
    { area: 'connection' },
    ...cores.flatMap((core): RevealTarget[] => [
      { area: 'core', core: core.id },
      { area: 'config', core: core.id },
      ...(core.faults.length > 0 ? [{ area: 'faults' as const, core: core.id }] : []),
      ...core.actions
        .filter((action) => action.surfaces.includes('ui'))
        .map((action) => ({ area: 'action' as const, core: core.id, action: action.name })),
    ]),
    { area: 'runs' },
    { area: 'events' },
    { area: 'detail' },
    { area: 'agent-timeline' },
  ];
}
