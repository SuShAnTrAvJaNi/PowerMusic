// Versioned IndexedDB schema. Each migration only runs when upgrading from an older version,
// so user data survives later releases. Never edit a shipped migration; append a new one.
export interface Migration {
  readonly version: number;
  readonly name: string;
  apply(db: IDBDatabase): void;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'core-library',
    apply(db) {
      const tracks = db.createObjectStore('tracks', { keyPath: 'id' });
      tracks.createIndex('fingerprint', 'fingerprint', { unique: false });
      tracks.createIndex('addedAt', 'addedAt', { unique: false });
      db.createObjectStore('blobs', { keyPath: 'trackId' });
      db.createObjectStore('artwork', { keyPath: 'trackId' });
      db.createObjectStore('settings', { keyPath: 'key' });
    },
  },
  {
    version: 2,
    name: 'eq-presets-and-bindings',
    apply(db) {
      db.createObjectStore('presets', { keyPath: 'id' });
      const bindings = db.createObjectStore('bindings', { keyPath: 'key' });
      bindings.createIndex('scope', 'scope', { unique: false });
    },
  },
  {
    version: 3,
    name: 'lyrics',
    apply(db) {
      db.createObjectStore('lyrics', { keyPath: 'trackId' });
    },
  },
  {
    version: 4,
    name: 'analysis-cache',
    apply(db) {
      db.createObjectStore('analysis', { keyPath: 'fingerprint' });
    },
  },
];

export const LATEST_VERSION: number = MIGRATIONS.reduce((max, migration) => Math.max(max, migration.version), 0);
