/**
 * The default layout, fixed (docs/spec.md §2, issue #30): the common
 * runtime's own instances (`FIXTURE_LAYOUT=default`) draw `defaultLayout`
 * whatever layout the testbed put in `cores/layout.tsx`, and without the
 * testbed's `cores/layout.css`.
 */
import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';

import { App } from '../../../src/client/app';
import { defaultLayout } from '../../../src/client/testbed/widgets';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

createRoot(rootElement).render(
  <StrictMode>
    <App layout={defaultLayout} />
  </StrictMode>,
);
