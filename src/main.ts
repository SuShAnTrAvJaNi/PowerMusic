import './ui/app.css';
import { openDatabase, requestPersistentStorage } from './persistence/idb';
import { messageOf, setStatus } from './ui/dom';
import { mountLibrary } from './ui/screens/library';

// Service worker is registered only in production builds, so development never serves stale
// cached modules.
async function registerServiceWorker(): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const scopeUrl = new URL('./', document.baseURI);
  await navigator.serviceWorker.register(new URL('./sw.js', scopeUrl).href, {
    scope: scopeUrl.href,
  });
}

async function boot(): Promise<void> {
  const view = document.getElementById('view');
  if (!(view instanceof HTMLElement)) throw new Error('Missing #view element');

  const db = await openDatabase();
  const persistent = await requestPersistentStorage();
  mountLibrary(view, db, { persistent });
}

boot().catch((error: unknown) => {
  setStatus(`PowerMusic could not start: ${messageOf(error)}`, 'error');
  console.error(error);
});

registerServiceWorker().catch((error: unknown) => {
  console.error('Service worker registration failed', error);
});
