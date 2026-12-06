import * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';

const REMOTE = 'remote';
const bytes = (data) => (data instanceof Uint8Array ? data : new Uint8Array(data));

/**
 * Connects a Y.Doc + Awareness to a CodeSync room over an existing Socket.io connection.
 *
 * Flow: join -> apply server state -> ask peers for anything we still miss (state vector)
 *       -> stream local updates out, apply remote updates in.
 * Yjs merges concurrent edits without conflicts, so no locking or operational transforms are needed.
 */
export class SocketYProvider {
  constructor(socket, roomId, { onStatus = () => {}, onJoinError = () => {}, onJoined = () => {} } = {}) {
    this.socket = socket;
    this.roomId = roomId;
    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.onStatus = onStatus;
    this.onJoinError = onJoinError;
    this.onJoined = onJoined;
    this.synced = false;

    this.handleDocUpdate = (update, origin) => {
      if (origin === REMOTE) return;
      this.socket.emit('yjs:update', { roomId: this.roomId, update });
    };

    this.handleAwarenessUpdate = ({ added, updated, removed }, origin) => {
      if (origin === REMOTE) return;
      const changed = added.concat(updated, removed);
      this.socket.emit('awareness:update', {
        roomId: this.roomId,
        clientId: this.doc.clientID,
        update: encodeAwarenessUpdate(this.awareness, changed),
      });
    };

    this.onRemoteUpdate = ({ roomId, update }) => {
      if (roomId === this.roomId) Y.applyUpdate(this.doc, bytes(update), REMOTE);
    };
    this.onSyncRequest = ({ roomId, sv }) => {
      if (roomId !== this.roomId) return;
      this.socket.emit('yjs:update', { roomId, update: Y.encodeStateAsUpdate(this.doc, bytes(sv)) });
    };
    this.onRemoteAwareness = ({ roomId, update }) => {
      if (roomId === this.roomId) applyAwarenessUpdate(this.awareness, bytes(update), REMOTE);
    };
    this.onAwarenessRemove = ({ roomId, clientIds }) => {
      if (roomId === this.roomId) removeAwarenessStates(this.awareness, clientIds, REMOTE);
    };
    // A new peer arrived: send them our presence so our cursor shows up straight away.
    this.onPeerJoined = ({ roomId }) => {
      if (roomId !== this.roomId) return;
      this.socket.emit('awareness:update', {
        roomId,
        clientId: this.doc.clientID,
        update: encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
      });
    };
    this.onConnect = () => this.join();
    this.onDisconnect = () => {
      this.synced = false;
      this.onStatus('reconnecting');
      // Peers' cursors are stale until we rejoin.
      const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
      removeAwarenessStates(this.awareness, others, REMOTE);
    };

    this.doc.on('update', this.handleDocUpdate);
    this.awareness.on('update', this.handleAwarenessUpdate);
    socket.on('yjs:update', this.onRemoteUpdate);
    socket.on('yjs:sync-request', this.onSyncRequest);
    socket.on('awareness:update', this.onRemoteAwareness);
    socket.on('awareness:remove', this.onAwarenessRemove);
    socket.on('room:joined', this.onPeerJoined);
    socket.on('connect', this.onConnect);
    socket.on('disconnect', this.onDisconnect);

    if (socket.connected) this.join();
  }

  join() {
    this.onStatus('connecting');
    this.socket.emit('room:join', this.roomId, (res) => {
      if (!res?.ok) {
        this.onStatus('error');
        this.onJoinError(res?.error || 'Could not join room');
        return;
      }
      Y.applyUpdate(this.doc, bytes(res.state), REMOTE);
      // Send everything we have that the server may not (e.g. edits made while offline)...
      this.socket.emit('yjs:update', { roomId: this.roomId, update: Y.encodeStateAsUpdate(this.doc) });
      // ...and ask peers for anything the server's copy is missing.
      this.socket.emit('yjs:sync-request', { roomId: this.roomId, sv: Y.encodeStateVector(this.doc) });
      this.onPeerJoined({ roomId: this.roomId });
      this.synced = true;
      this.onStatus('connected');
      this.onJoined(res);
    });
  }

  destroy() {
    const s = this.socket;
    s.off('yjs:update', this.onRemoteUpdate);
    s.off('yjs:sync-request', this.onSyncRequest);
    s.off('awareness:update', this.onRemoteAwareness);
    s.off('awareness:remove', this.onAwarenessRemove);
    s.off('room:joined', this.onPeerJoined);
    s.off('connect', this.onConnect);
    s.off('disconnect', this.onDisconnect);
    s.emit('room:leave', this.roomId);
    this.awareness.off('update', this.handleAwarenessUpdate);
    this.doc.off('update', this.handleDocUpdate);
    this.awareness.destroy();
    this.doc.destroy();
  }
}
