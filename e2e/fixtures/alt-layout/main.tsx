import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';

import { App } from '../../../src/client/app';
import { altLayout } from './layout';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

createRoot(rootElement).render(
  <StrictMode>
    <App layout={altLayout} />
  </StrictMode>,
);
