import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { DocManager } from '../src/realtime/docManager.js';
import { memoryDocStore } from './helpers.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function editUpdate(text, pos = 0) {
  const doc = new Y.Doc();
  doc.getText('code').insert(pos, text);
  return Y.encodeStateAsUpdate(doc);
}

describe('DocManager', () => {
  let managers = [];
  afterEach(async () => {
    await Promise.all(managers.map((m) => m.close()));
    managers = [];
  });

  it('loads a saved document from the store', async () => {
    const store = memoryDocStore({ r1: editUpdate('print("hi")') });
    const docs = new DocManager({ store });
    managers.push(docs);
    const doc = await docs.acquire('r1');
    expect(doc.getText('code').toString()).toBe('print("hi")');
  });

  it('shares one load between concurrent acquires', async () => {
    const store = memoryDocStore();
    let loads = 0;
    const original = store.load.bind(store);
    store.load = async (id) => {
      loads += 1;
      await wait(20);
      return original(id);
    };
    const docs = new DocManager({ store });
    managers.push(docs);
    const [a, b] = await Promise.all([docs.acquire('r1'), docs.acquire('r1')]);
    expect(a).toBe(b);
    expect(loads).toBe(1);
  });

  it('debounces saves: many edits produce one write', async () => {
    const store = memoryDocStore();
    const docs = new DocManager({ store, saveDebounceMs: 50 });
    managers.push(docs);
    const doc = await docs.acquire('r1');
    for (let i = 0; i < 20; i += 1) doc.getText('code').insert(i, 'x');
    await wait(120);
    expect(store.saves).toBe(1);
    const saved = new Y.Doc();
    Y.applyUpdate(saved, store.data.get('r1'));
    expect(saved.getText('code').toString()).toBe('x'.repeat(20));
  });

  it('two instances converge when updates arrive in different orders', async () => {
    const a = new DocManager({ store: memoryDocStore() });
    const b = new DocManager({ store: memoryDocStore() });
    managers.push(a, b);
    await a.acquire('r1');
    await b.acquire('r1');

    const u1 = editUpdate('hello ');
    const u2 = editUpdate('world');
    a.applyUpdate('r1', u1);
    a.applyUpdate('r1', u2);
    b.applyUpdate('r1', u2);
    b.applyUpdate('r1', u1);

    expect(a.getText('r1')).toBe(b.getText('r1'));
    expect(a.getText('r1')).toHaveLength('hello world'.length);
  });

  it('saves and unloads a room after the last client leaves', async () => {
    const store = memoryDocStore();
    const docs = new DocManager({ store, saveDebounceMs: 10_000, unloadDelayMs: 30 });
    managers.push(docs);
    const doc = await docs.acquire('r1');
    doc.getText('code').insert(0, 'abc');
    docs.release('r1');
    await wait(80);
    expect(docs.getDoc('r1')).toBeNull();
    expect(store.saves).toBe(1);
  });

  it('ignores updates for rooms not loaded on this instance', () => {
    const docs = new DocManager({ store: memoryDocStore() });
    expect(docs.applyUpdate('nope', editUpdate('x'))).toBe(false);
  });
});
