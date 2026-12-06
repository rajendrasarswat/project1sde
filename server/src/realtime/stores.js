import { Room, LANGUAGES } from '../models/Room.js';
import { Message } from '../models/Message.js';

/** MongoDB-backed persistence for Yjs documents (stored on the Room). */
export const mongoDocStore = {
  async load(roomId) {
    // Not lean(): a hydrated document gives a plain Node Buffer for the binary field.
    const room = await Room.findOne({ roomId }).select('+ydoc');
    return room?.ydoc?.length ? new Uint8Array(room.ydoc) : null;
  },
  async save(roomId, state) {
    await Room.updateOne({ roomId }, { $set: { ydoc: Buffer.from(state) } });
  },
};

/** Room lookups the socket layer needs, kept behind an interface so tests can fake them. */
export const mongoRoomStore = {
  async getRoom(roomId) {
    const room = await Room.findOne({ roomId });
    if (!room) return null;
    return {
      roomId: room.roomId,
      language: room.language,
      canAccess: (userId) => room.canAccess(userId),
    };
  },
  async setLanguage(roomId, language) {
    if (!LANGUAGES.includes(language)) return false;
    const res = await Room.updateOne({ roomId }, { $set: { language } });
    return res.matchedCount === 1;
  },
  async saveMessage({ roomId, userId, name, text }) {
    const msg = await Message.create({ roomId, user: userId, name, text });
    return msg.toPublic();
  },
};
