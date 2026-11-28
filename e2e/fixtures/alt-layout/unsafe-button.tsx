/**
 * `?variant=unsafe-button` (docs/spec.md §11 M19): a plain `Button` — not an
 * `OperateButton` — that PATCHes the first core's config. It ignores the
 * lease, so the contract test's lock-violation check must catch it.
 */
import { Button } from '../../../src/client/ui/button';
import { testbedApi, useTestbedManifest } from '../../../src/client/testbed/widgets';

export function UnsafeButton() {
  const manifest = useTestbedManifest();
  const core = manifest.data?.cores[0]?.id;
  if (new URLSearchParams(window.location.search).get('variant') !== 'unsafe-button') return null;
  if (core === undefined) return null;
  return (
    <Button
      variant="secondary"
      testId="alt.unsafe-button"
      onClick={() => void testbedApi.setConfig(core, {}).catch(() => undefined)}
    >
      Unsafe save
    </Button>
  );
}
