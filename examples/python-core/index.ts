/**
 * `py-echo`: the Python reference core (docs/spec.md §11 M13). Turned on with
 * `TESTBED_EXAMPLE_CORES=py-echo`; needs `python3` (3.11 or newer) on `PATH`.
 *
 * `py-echo-remote`: the same core file as a remote worker (docs/spec.md §11
 * M22). Turned on with `TESTBED_EXAMPLE_CORES=py-echo-remote`; its workers run
 * `python3 -m testbed_core.worker echo_core.py --url …/testbed/workers
 * --core py-echo-remote` wherever they are (README.md, compose.yaml).
 */
import { defineExternalCore } from '../../src/server/testbed/external/define';

export const pyEchoCore = defineExternalCore({
  id: 'py-echo',
  kind: 'passive',
  title: 'TCP echo (Python example)',
  command: ['python3', '-u', 'examples/python-core/echo_core.py'],
});

export const pyEchoRemoteCore = defineExternalCore({
  id: 'py-echo-remote',
  kind: 'passive',
  title: 'TCP echo (Python example, remote workers)',
  transport: 'worker',
});
