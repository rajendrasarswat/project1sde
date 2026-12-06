import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect } from 'socket.io-client';
import * as Y from 'yjs';
import mongoose from 'mongoose';
import { attachRealtime } from '../src/realtime/socket.js';
import { DocManager } from '../src/realtime/docManager.js';
import { signAccessToken } from '../src/services/tokens.js';
import { memoryDocStore } from './helpers.js';

const alice = { _id: new mongoose.Types.ObjectId(), name: 'Alice' };
const bob = { _id: new mongoose.Types.ObjectId(), name: 'Bob' };
const eve = { _id: new mongoose.Types.ObjectId(), name: 'Eve' };

// In-memory room store: one public room, one private room that only Alice and Bob can open.
const rooms = {
  data: {
    public1: { roomId: 'public1', language: 'python', allowed: null },
    private1: { roomId: 'private1', language: 'cpp', allowed: [alice._id.toString(), bob._id.toString()] },
  },
  messages: [],
  async getRoom(roomId) {
    const r = this.data[roomId];
    if (!r) return null;
    return { ...r, canAccess: (uid) => !r.allowed || r.allowed.includes(uid) };
  },
  async setLanguage(roomId, language) {
    this.data[roomId].language = language;
    return true;
  },
  async saveMessage({ roomId, userId, name, text }) {
    const message = { id: String(this.messages.length + 1), roomId, userId, name, text, createdAt: new Date() };
    this.messages.push(message);
    return message;
  },
};

let server;
let url;
let docs;
const sockets = [];

function client(user) {
  const s = connect(url, { auth: { token: signAccessToken(user) }, transports: ['websocket'], forceNew: true });
  sockets.push(s);
  return s;
}
const once = (socket, event) => new Promise((resolve) => socket.once(event, resolve));
const join = (socket, roomId) => new Promise((resolve) => socket.emit('room:join', roomId, resolve));

beforeAll(async () => {
  docs = new DocManager({ store: memoryDocStore(), saveDebounceMs: 50 });
  server = http.createServer();
  attachRealtime(server, { docs, rooms });
  await new Promise((r) => server.listen(0, r));
  url = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  await docs.close();
  await new Promise((r) => server.close(r));
});

describe('realtime collaboration', () => {
  it('rejects connections without a valid token', async () => {
    const s = connect(url, { auth: { token: 'bad' }, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    const err = await once(s, 'connect_error');
    expect(err.message).toBe('unauthorized');
  });

  it('syncs an edit from one client to another through the server', async () => {
    const a = client(alice);
    const b = client(bob);
    const ja = await join(a, 'public1');
    const jb = await join(b, 'public1');
    expect(ja.ok && jb.ok).toBe(true);
    expect(ja.language).toBe('python');

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    Y.applyUpdate(docB, new Uint8Array(jb.state));
    b.on('yjs:update', ({ update }) => Y.applyUpdate(docB, new Uint8Array(update)));
    docA.on('update', (update) => a.emit('yjs:update', { roomId: 'public1', update }));

    const received = once(b, 'yjs:update');
    docA.getText('code').insert(0, 'print("hello")');
    await received;

    expect(docB.getText('code').toString()).toBe('print("hello")');
    expect(docs.getText('public1')).toBe('print("hello")');
  });

  it('gives late joiners the current document state', async () => {
    const c = client(eve);
    const res = await join(c, 'public1');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(res.state));
    expect(doc.getText('code').toString()).toBe('print("hello")');
  });

  it('keeps private rooms closed to non-members', async () => {
    const res = await join(client(eve), 'private1');
    expect(res).toEqual({ ok: false, error: 'This room is private' });
    const ok = await join(client(bob), 'private1');
    expect(ok.ok).toBe(true);
  });

  it('ignores edits from sockets that have not joined the room', async () => {
    const outsider = client(eve);
    await once(outsider, 'connect');
    const doc = new Y.Doc();
    doc.getText('code').insert(0, 'HACK');
    outsider.emit('yjs:update', { roomId: 'private1', update: Y.encodeStateAsUpdate(doc) });
    await new Promise((r) => setTimeout(r, 100));
    expect(docs.getText('private1')).toBe('');
  });

  it('broadcasts chat messages and language changes to everyone in the room', async () => {
    const a = client(alice);
    const b = client(bob);
    await join(a, 'private1');
    await join(b, 'private1');

    const msg = once(b, 'chat:message');
    const ack = await new Promise((r) => a.emit('chat:send', { roomId: 'private1', text: '  hi bob  ' }, r));
    expect(ack.ok).toBe(true);
    expect((await msg).message).toMatchObject({ name: 'Alice', text: 'hi bob' });

    const lang = once(b, 'room:language');
    a.emit('room:language', { roomId: 'private1', language: 'java' });
    expect(await lang).toMatchObject({ language: 'java', by: 'Alice' });
  });

  it('tells the room when a user disconnects so their cursor disappears', async () => {
    const a = client(alice);
    const b = client(bob);
    await join(a, 'public1');
    await join(b, 'public1');
    a.emit('awareness:update', { roomId: 'public1', update: new Uint8Array([0]), clientId: 4242 });
    await once(b, 'awareness:update');

    const removed = once(b, 'awareness:remove');
    a.disconnect();
    expect(await removed).toEqual({ roomId: 'public1', clientIds: [4242] });
  });
});
