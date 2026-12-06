import * as Y from 'yjs';

/**
 * Keeps one Y.Doc per active room in memory and persists it (debounced) through `store`.
 *
 * store = { load(roomId) => Promise<Uint8Array|null>, save(roomId, Uint8Array) => Promise<void> }
 *
 * Yjs is a CRDT: applying the same updates in any order on any instance converges to the same
 * document, so several server instances can each hold a copy and stay consistent.
 */
export class DocManager {
  constructor({ store, saveDebounceMs = 2000, unloadDelayMs = 30_000 }) {
    this.store = store;
    this.saveDebounceMs = saveDebounceMs;
    this.unloadDelayMs = unloadDelayMs;
    this.entries = new Map(); // roomId -> { doc, refs, saveTimer, unloadTimer, dirty }
    this.loading = new Map(); // roomId -> Promise<entry>
  }

  async #load(roomId) {
    const doc = new Y.Doc();
    const state = await this.store.load(roomId);
    if (state && state.length) Y.applyUpdate(doc, new Uint8Array(state), 'store');
    const entry = { doc, refs: 0, saveTimer: null, unloadTimer: null, dirty: false };
    doc.on('update', (_update, origin) => {
      if (origin === 'store') return;
      entry.dirty = true;
      this.#scheduleSave(roomId, entry);
    });
    this.entries.set(roomId, entry);
    return entry;
  }

  async #entry(roomId) {
    const existing = this.entries.get(roomId);
    if (existing) return existing;
    if (!this.loading.has(roomId)) {
      this.loading.set(
        roomId,
        this.#load(roomId).finally(() => this.loading.delete(roomId)),
      );
    }
    return this.loading.get(roomId);
  }

  #scheduleSave(roomId, entry) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      this.flush(roomId).catch((err) => console.error(`Failed to save room ${roomId}`, err));
    }, this.saveDebounceMs);
  }

  /** Marks the room as in use and returns its doc. Pair every acquire with a release. */
  async acquire(roomId) {
    const entry = await this.#entry(roomId);
    entry.refs += 1;
    clearTimeout(entry.unloadTimer);
    entry.unloadTimer = null;
    return entry.doc;
  }

  /** When the last client leaves, saves the doc and unloads it after a grace period. */
  release(roomId) {
    const entry = this.entries.get(roomId);
    if (!entry) return;
    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs === 0 && !entry.unloadTimer) {
      entry.unloadTimer = setTimeout(() => {
        if (entry.refs === 0) this.evict(roomId);
      }, this.unloadDelayMs);
    }
  }

  getDoc(roomId) {
    return this.entries.get(roomId)?.doc ?? null;
  }

  /** Applies a client update. Returns false if the room is not loaded on this instance. */
  applyUpdate(roomId, update, origin = 'remote') {
    const doc = this.getDoc(roomId);
    if (!doc) return false;
    Y.applyUpdate(doc, new Uint8Array(update), origin);
    return true;
  }

  getText(roomId) {
    return this.getDoc(roomId)?.getText('code').toString() ?? null;
  }

  async flush(roomId) {
    const entry = this.entries.get(roomId);
    if (!entry || !entry.dirty) return;
    clearTimeout(entry.saveTimer);
    entry.dirty = false;
    await this.store.save(roomId, Y.encodeStateAsUpdate(entry.doc));
  }

  async evict(roomId) {
    const entry = this.entries.get(roomId);
    if (!entry) return;
    clearTimeout(entry.unloadTimer);
    await this.flush(roomId).catch((err) => console.error(`Failed to save room ${roomId}`, err));
    entry.doc.destroy();
    this.entries.delete(roomId);
  }

  async flushAll() {
    await Promise.all([...this.entries.keys()].map((id) => this.flush(id)));
  }

  async close() {
    await Promise.all([...this.entries.keys()].map((id) => this.evict(id)));
  }
}
