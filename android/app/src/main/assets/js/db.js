// Calcul-crypto — local database layer.
// Primary store: IndexedDB. v1 stores: holdings, history, settings.
// v2 adds watchlist, alerts, transactions (upgrade only creates missing
// stores, never deletes or rewrites existing user data).
// If IndexedDB is unavailable, falls back to localStorage and reports
// `usingFallback = true` so the UI can show a clear message.

const DB_NAME = 'calcul-crypto';
const DB_VERSION = 2; // v2 adds watchlist/alerts/transactions; existing stores untouched
const STORES = ['holdings', 'history', 'settings', 'watchlist', 'alerts', 'transactions'];
const LS_PREFIX = 'calcul-crypto:';

let dbPromise = null;
export let usingFallback = false;

function openIndexedDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis) || !globalThis.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function getDB() {
  if (!dbPromise) {
    dbPromise = openIndexedDB().catch(() => {
      usingFallback = true;
      return null;
    });
  }
  return dbPromise;
}

function tx(store, mode, run) {
  return getDB().then((db) => {
    if (!db) return run(null); // fallback path handled by callers via ls helpers
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const objectStore = transaction.objectStore(store);
      let request;
      try { request = run(objectStore); } catch (e) { reject(e); return; }
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
    });
  });
}

// --- localStorage fallback helpers ---
function lsRead(store) {
  try { return JSON.parse(localStorage.getItem(LS_PREFIX + store) || '[]'); } catch { return []; }
}
function lsWrite(store, rows) {
  localStorage.setItem(LS_PREFIX + store, JSON.stringify(rows));
}
function lsNextId(rows) {
  return rows.reduce((m, r) => Math.max(m, r.id || 0), 0) + 1;
}

async function addRow(store, row) {
  const db = await getDB();
  if (!db) {
    const rows = lsRead(store);
    const saved = { ...row, id: lsNextId(rows) };
    rows.push(saved); lsWrite(store, rows);
    return saved;
  }
  const id = await tx(store, 'readwrite', (os) => os.add({ ...row }));
  return { ...row, id };
}

async function putRow(store, row) {
  const db = await getDB();
  if (!db) {
    const rows = lsRead(store);
    const i = rows.findIndex((r) => r.id === row.id);
    if (i >= 0) rows[i] = row; else rows.push(row);
    lsWrite(store, rows);
    return row;
  }
  await tx(store, 'readwrite', (os) => os.put({ ...row }));
  return row;
}

async function getAllRows(store) {
  const db = await getDB();
  if (!db) return lsRead(store);
  return tx(store, 'readonly', (os) => os.getAll());
}

async function deleteRow(store, id) {
  const db = await getDB();
  if (!db) { lsWrite(store, lsRead(store).filter((r) => r.id !== id)); return; }
  await tx(store, 'readwrite', (os) => os.delete(id));
}

async function clearStore(store) {
  const db = await getDB();
  if (!db) { lsWrite(store, []); return; }
  await tx(store, 'readwrite', (os) => os.clear());
}

// --- Public API ---
export const addHolding = (h) => addRow('holdings', h);
export const updateHolding = (h) => putRow('holdings', h);
export const getHoldings = () => getAllRows('holdings');
export const deleteHolding = (id) => deleteRow('holdings', id);

export const addHistory = (entry) => addRow('history', entry);
export const getHistory = async () => (await getAllRows('history'))
  .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
export const deleteHistory = (id) => deleteRow('history', id);
export const clearHistory = () => clearStore('history');

export async function getSetting(key, fallback = null) {
  const rows = await getAllRows('settings');
  const row = rows.find((r) => r.key === key);
  return row ? row.value : fallback;
}
export async function setSetting(key, value) {
  const rows = await getAllRows('settings');
  const existing = rows.find((r) => r.key === key);
  if (existing) return putRow('settings', { ...existing, value });
  return addRow('settings', { key, value });
}

/** True when data is being kept in the localStorage fallback instead of IndexedDB. */
export async function isUsingFallback() {
  await getDB();
  return usingFallback;
}

// --- v2 stores ---
export const addWatch = (w) => addRow('watchlist', w);
export const getWatchlist = () => getAllRows('watchlist');
export const deleteWatch = (id) => deleteRow('watchlist', id);

export const addAlert = (a) => addRow('alerts', a);
export const updateAlert = (a) => putRow('alerts', a);
export const getAlerts = () => getAllRows('alerts');
export const deleteAlert = (id) => deleteRow('alerts', id);

export const addTransaction = (tx) => addRow('transactions', tx);
export const updateTransaction = (tx) => putRow('transactions', tx);
export const getTransactions = async () => (await getAllRows('transactions'))
  .sort((a, b) => (a.datetime || 0) - (b.datetime || 0));
export const deleteTransaction = (id) => deleteRow('transactions', id);

/** Export every store (v2 format). Legacy history-only export still imports. */
export async function exportAll() {
  const [holdings, history, settings, watchlist, alerts, transactions] = await Promise.all([
    getAllRows('holdings'), getAllRows('history'), getAllRows('settings'),
    getAllRows('watchlist'), getAllRows('alerts'), getAllRows('transactions'),
  ]);
  const settingsObj = {};
  for (const row of settings) if (row && typeof row.key === 'string') settingsObj[row.key] = row.value;
  return { app: 'calcul-crypto', version: 2, exportedAt: Date.now(),
    holdings, history, settings: settingsObj, watchlist, alerts, transactions };
}

/** Import a validated v2 object (see platform.validateExportData). Rows are
 *  appended with fresh ids; nothing existing is deleted. */
export async function importAll(data) {
  const counts = {};
  for (const store of ['holdings', 'history', 'watchlist', 'alerts', 'transactions']) {
    counts[store] = 0;
    for (const row of data[store] || []) {
      const { id, ...rest } = row;
      await addRow(store, rest);
      counts[store] += 1;
    }
  }
  const settings = data.settings || {};
  if (Array.isArray(settings)) {
    for (const row of settings) {
      if (row && typeof row.key === 'string') await setSetting(row.key, row.value);
    }
  } else {
    for (const [key, value] of Object.entries(settings)) await setSetting(key, value);
  }
  return counts;
}
