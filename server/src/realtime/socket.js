import { Server } from 'socket.io';
import * as Y from 'yjs';
import { verifyAccessToken } from '../services/tokens.js';

const MAX_UPDATE_BYTES = 512 * 1024;
const toBytes = (data) => (data instanceof Uint8Array ? data : new Uint8Array(data));

/**
 * Real-time layer.
 *
 * Client -> server events
 *   room:join        (roomId, ack)        -> ack({ ok, state, language } | { ok:false, error })
 *   room:leave       (roomId)
 *   yjs:update       ({ roomId, update })  CRDT update from a local edit
 *   yjs:sync-request ({ roomId, sv })      ask peers for updates missing from state vector `sv`
 *   awareness:update ({ roomId, update, clientId })  cursor/selection/name presence
 *   room:language    ({ roomId, language })
 *   chat:send        ({ roomId, text }, ack)
 *   run:result       ({ roomId, result })  share a code-run result with the room
 *
 * With the Redis adapter, broadcasts reach sockets on every instance, and `serverSideEmit`
 * keeps each instance's in-memory Y.Doc up to date.
 */
export function attachRealtime(httpServer, { docs, rooms, corsOrigin, adapter } = {}) {
  const io = new Server(httpServer, {
    cors: corsOrigin ? { origin: corsOrigin, credentials: true } : undefined,
    maxHttpBufferSize: MAX_UPDATE_BYTES * 2,
  });
  if (adapter) io.adapter(adapter);
  const multiInstance = Boolean(adapter);

  // Updates relayed from other server instances. serverSideEmit serialises its arguments as JSON,
  // so the binary update travels as base64.
  io.on('yjs:update', (roomId, updateB64) => {
    try {
      docs.applyUpdate(roomId, Buffer.from(updateB64, 'base64'), 'peer-server');
    } catch (err) {
      console.warn('Dropped malformed peer update', err.message);
    }
  });

  io.use((socket, next) => {
    try {
      const payload = verifyAccessToken(socket.handshake.auth?.token);
      socket.data.user = { id: payload.sub, name: payload.name };
      socket.data.joined = new Map(); // roomId -> awareness clientId (or null)
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  const inRoom = (socket, roomId) => typeof roomId === 'string' && socket.data.joined.has(roomId);

  function leave(socket, roomId) {
    if (!inRoom(socket, roomId)) return;
    const clientId = socket.data.joined.get(roomId);
    socket.data.joined.delete(roomId);
    socket.leave(roomId);
    if (clientId != null) socket.to(roomId).emit('awareness:remove', { roomId, clientIds: [clientId] });
    socket.to(roomId).emit('room:left', { roomId, user: socket.data.user });
    docs.release(roomId);
  }

  io.on('connection', (socket) => {
    const { user } = socket.data;

    socket.on('room:join', async (roomId, ack = () => {}) => {
      try {
        if (typeof roomId !== 'string') return ack({ ok: false, error: 'Invalid room' });
        if (inRoom(socket, roomId)) {
          const doc = docs.getDoc(roomId);
          return ack({ ok: true, state: Y.encodeStateAsUpdate(doc) });
        }
        const room = await rooms.getRoom(roomId);
        if (!room) return ack({ ok: false, error: 'Room not found' });
        if (!room.canAccess(user.id)) return ack({ ok: false, error: 'This room is private' });

        const doc = await docs.acquire(roomId);
        socket.data.joined.set(roomId, null);
        socket.join(roomId);
        socket.to(roomId).emit('room:joined', { roomId, user });
        ack({ ok: true, state: Y.encodeStateAsUpdate(doc), language: room.language });
      } catch (err) {
        console.error('room:join failed', err);
        ack({ ok: false, error: 'Could not join room' });
      }
    });

    socket.on('room:leave', (roomId) => leave(socket, roomId));

    socket.on('yjs:update', ({ roomId, update } = {}) => {
      if (!inRoom(socket, roomId) || !update || update.byteLength > MAX_UPDATE_BYTES) return;
      try {
        docs.applyUpdate(roomId, update, socket.id);
      } catch (err) {
        console.warn('Rejected malformed update', err.message);
        return;
      }
      socket.to(roomId).emit('yjs:update', { roomId, update });
      if (multiInstance) io.serverSideEmit('yjs:update', roomId, Buffer.from(update).toString('base64'));
    });

    socket.on('yjs:sync-request', ({ roomId, sv } = {}) => {
      if (!inRoom(socket, roomId) || !sv) return;
      // Answer from this instance's copy, and ask peers too (they may hold edits not yet seen here).
      const doc = docs.getDoc(roomId);
      if (doc) socket.emit('yjs:update', { roomId, update: Y.encodeStateAsUpdate(doc, toBytes(sv)) });
      socket.to(roomId).emit('yjs:sync-request', { roomId, sv });
    });

    socket.on('awareness:update', ({ roomId, update, clientId } = {}) => {
      if (!inRoom(socket, roomId) || !update) return;
      if (Number.isInteger(clientId)) socket.data.joined.set(roomId, clientId);
      socket.to(roomId).emit('awareness:update', { roomId, update });
    });

    socket.on('room:language', async ({ roomId, language } = {}) => {
      if (!inRoom(socket, roomId)) return;
      if (await rooms.setLanguage(roomId, language)) {
        io.to(roomId).emit('room:language', { roomId, language, by: user.name });
      }
    });

    socket.on('chat:send', async ({ roomId, text } = {}, ack = () => {}) => {
      const clean = typeof text === 'string' ? text.trim().slice(0, 1000) : '';
      if (!inRoom(socket, roomId) || !clean) return ack({ ok: false });
      try {
        const message = await rooms.saveMessage({ roomId, userId: user.id, name: user.name, text: clean });
        io.to(roomId).emit('chat:message', { roomId, message });
        ack({ ok: true });
      } catch (err) {
        console.error('chat:send failed', err);
        ack({ ok: false });
      }
    });

    socket.on('run:result', ({ roomId, result } = {}) => {
      if (!inRoom(socket, roomId) || !result) return;
      socket.to(roomId).emit('run:result', { roomId, result, by: user.name });
    });

    socket.on('disconnecting', () => {
      for (const roomId of [...socket.data.joined.keys()]) leave(socket, roomId);
    });
  });

  return io;
}
