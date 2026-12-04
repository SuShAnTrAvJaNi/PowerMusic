import './ui/app.css';
import './ui/player/player.css';
import './ui/dsp.css';
import { Player } from './audio/player';
import { openDatabase, requestPersistentStorage } from './persistence/idb';
import { getAnalysis, getAudioBlob, putAnalysis } from './persistence/repos';
import { messageOf, setStatus } from './ui/dom';
import { mountLibrary } from './ui/screens/library';
import { mountPlayerShell } from './ui/player/shell';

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
  const playerRoot = document.getElementById('player');
  if (!(view instanceof HTMLElement)) throw new Error('Missing #view element');
  if (!(playerRoot instanceof HTMLElement)) throw new Error('Missing #player element');

  const db = await openDatabase();
  const persistent = await requestPersistentStorage();

  const player = new Player(
    async (track) => {
      const blob = await getAudioBlob(db, track.id);
      if (!blob) throw new Error(`Audio for ${track.title} is missing from the library`);
      return blob;
    },
    undefined,
    {
      get: (fingerprint) => getAnalysis(db, fingerprint),
      put: (fingerprint, analysis) => putAnalysis(db, fingerprint, analysis),
    },
  );
  mountPlayerShell(playerRoot, { db, player });

  mountLibrary(view, db, {
    persistent,
    onPlay: (queue, index) => {
      player.playQueue(queue, index).catch((error: unknown) => {
        setStatus(`Playback failed: ${messageOf(error)}`, 'error');
      });
    },
  });
}

boot().catch((error: unknown) => {
  setStatus(`PowerMusic could not start: ${messageOf(error)}`, 'error');
  console.error(error);
});

registerServiceWorker().catch((error: unknown) => {
  console.error('Service worker registration failed', error);
});
