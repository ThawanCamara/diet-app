// File System Access API Vault (Desktop HD) + IndexedDB Satellite Cache (Mobile/Fallback)
import {
  exportDatabaseBytes,
  exportJsonSnapshot,
  loadDatabaseFromBytes,
  createEmptyDatabase,
  onDbChange
} from './database.js';

const IDB_NAME = 'despensa_local_vault';
const IDB_STORE = 'vault_files';
const IDB_DB_KEY = 'active_sqlite_bytes';
const IDB_META_KEY = 'vault_meta';

let currentFileHandle = null;
let currentFileName = 'despensa_casa.sqlite';
let vaultMode = 'memory'; // 'fs_handle' | 'idb_cache' | 'memory'
let saveTimer = null;
let lastSavedAt = null;
const statusListeners = new Set();

export function onVaultStatus(fn) {
  statusListeners.add(fn);
  fn(getVaultStatus());
  return () => statusListeners.delete(fn);
}

function emitStatus(extra = {}) {
  const status = { ...getVaultStatus(), ...extra };
  for (const fn of statusListeners) {
    try { fn(status); } catch (_) {}
  }
}

export function getVaultStatus() {
  return {
    mode: vaultMode,
    fileName: currentFileName,
    lastSavedAt,
    supportsFileSystemAccess: typeof window.showOpenFilePicker === 'function',
    hasHandle: Boolean(currentFileHandle)
  };
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveVaultNow() {
  const bytes = exportDatabaseBytes();
  // Always mirror in IndexedDB so mobile/refresh never loses session
  try {
    await idbSet(IDB_DB_KEY, bytes);
    await idbSet(IDB_META_KEY, { fileName: currentFileName, updatedAt: new Date().toISOString() });
  } catch (err) {
    console.warn('IndexedDB mirror failed:', err);
  }

  if (currentFileHandle) {
    try {
      const writable = await currentFileHandle.createWritable();
      await writable.write(bytes);
      await writable.close();
      vaultMode = 'fs_handle';
    } catch (err) {
      console.error('Erro ao gravar no arquivo local:', err);
      emitStatus({ error: 'Falha ao gravar no disco: ' + err.message });
      return false;
    }
  } else {
    vaultMode = 'idb_cache';
  }

  lastSavedAt = new Date();
  emitStatus({ saving: false });
  return true;
}

export function scheduleAutoSave() {
  if (saveTimer) clearTimeout(saveTimer);
  emitStatus({ saving: true });
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveVaultNow();
  }, 800);
}

export function attachAutoSave() {
  return onDbChange(() => {
    scheduleAutoSave();
  });
}

export async function restoreLastIdbOrCreate() {
  try {
    const bytes = await idbGet(IDB_DB_KEY);
    const meta = await idbGet(IDB_META_KEY);
    if (bytes && bytes.byteLength > 0) {
      await loadDatabaseFromBytes(new Uint8Array(bytes));
      currentFileName = meta?.fileName || 'despensa_casa.sqlite';
      vaultMode = 'idb_cache';
      lastSavedAt = meta?.updatedAt ? new Date(meta.updatedAt) : new Date();
      emitStatus();
      return { restored: true };
    }
  } catch (err) {
    console.warn('Não foi possível restaurar IndexedDB:', err);
  }
  await createEmptyDatabase();
  vaultMode = 'idb_cache';
  emitStatus();
  return { restored: false };
}

export async function openLocalSqliteFile() {
  if (typeof window.showOpenFilePicker !== 'function') {
    throw new Error('File System Access API não suportada neste navegador. Use Importar Arquivo.');
  }
  const [handle] = await window.showOpenFilePicker({
    types: [
      {
        description: 'Banco SQLite DespensaLocal',
        accept: { 'application/x-sqlite3': ['.sqlite', '.db'] }
      }
    ],
    multiple: false
  });
  const file = await handle.getFile();
  const buf = await file.arrayBuffer();
  await loadDatabaseFromBytes(new Uint8Array(buf));
  currentFileHandle = handle;
  currentFileName = file.name;
  vaultMode = 'fs_handle';
  lastSavedAt = new Date();
  await idbSet(IDB_DB_KEY, new Uint8Array(buf));
  await idbSet(IDB_META_KEY, { fileName: currentFileName, updatedAt: new Date().toISOString() });
  emitStatus();
  return currentFileName;
}

export async function createNewLocalSqliteFile(seedFn) {
  if (typeof window.showSaveFilePicker !== 'function') {
    throw new Error('File System Access API não suportada neste navegador.');
  }
  const handle = await window.showSaveFilePicker({
    suggestedName: 'despensa_casa.sqlite',
    types: [
      {
        description: 'Banco SQLite DespensaLocal',
        accept: { 'application/x-sqlite3': ['.sqlite'] }
      }
    ]
  });
  await createEmptyDatabase();
  if (seedFn) await seedFn();
  currentFileHandle = handle;
  currentFileName = handle.name || 'despensa_casa.sqlite';
  await saveVaultNow();
  return currentFileName;
}

export function downloadSqliteBackup() {
  const bytes = exportDatabaseBytes();
  const blob = new Blob([bytes], { type: 'application/x-sqlite3' });
  triggerDownload(blob, currentFileName || 'despensa_casa.sqlite');
}

export function downloadJsonSnapshot() {
  const snapshot = exportJsonSnapshot();
  const json = JSON.stringify(snapshot, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const date = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `despensa_snapshot_${date}.json`);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
