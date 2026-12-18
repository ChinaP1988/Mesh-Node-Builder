import { createRoot } from 'react-dom/client';
import { setStaticNodesUrl } from '@workspace/api-client-react';

if (import.meta.env.VITE_STATIC_DATA === 'true') {
  setStaticNodesUrl(`${import.meta.env.BASE_URL}data/nodes.json`);
}

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';

import './index.css';

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
