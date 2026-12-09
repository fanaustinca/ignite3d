import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { initAnalytics } from './services/analytics';

initAnalytics();

// offline + installable app: the service worker keeps the app itself (built ones only, not the dev server)
// (automated test browsers get it only when they ask: ?sw)
const swParams = new URLSearchParams(location.search);
if ('serviceWorker' in navigator && import.meta.env.PROD && !swParams.has('nosw') && (!navigator.webdriver || swParams.has('sw')))
  window.addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
