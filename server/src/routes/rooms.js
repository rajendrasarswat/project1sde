import { Router } from 'express';
import { customAlphabet } from 'nanoid';
import { z } from 'zod';
import { LANGUAGES, Room, idOf } from '../models/Room.js';
import { User } from '../models/User.js';
import { Message } from '../models/Message.js';
import { HttpError, requireAuth, validateBody } from '../middleware/index.js';

// URL-safe, no look-alike characters: 10 chars ≈ 51 bits of entropy.
const newRoomId = customAlphabet('23456789abcdefghjkmnpqrstuvwxyz', 10);

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  language: z.enum(LANGUAGES).default('javascript'),
  visibility: z.enum(['public', 'private']).default('public'),
});

const updateSchema = createSchema.partial();
const memberSchema = z.object({ email: z.string().trim().email() });

async function loadRoom(roomId) {
  const room = await Room.findOne({ roomId }).populate('owner', 'name').populate('members', 'name email');
  if (!room) throw new HttpError(404, 'Room not found');
  return room;
}

function assertOwner(room, userId) {
  if (idOf(room.owner) !== userId) throw new HttpError(403, 'Only the room owner can do this');
}

export function roomsRouter({ docs } = {}) {
  const router = Router();
  router.use(requireAuth);

  // Rooms I own or was added to, most recently edited first.
  router.get('/', async (req, res) => {
    const rooms = await Room.find({ $or: [{ owner: req.user.id }, { members: req.user.id }] })
      .sort({ updatedAt: -1 })
      .limit(50)
      .populate('owner', 'name');
    res.json({ rooms: rooms.map((r) => r.toPublic()) });
  });

  router.post('/', validateBody(createSchema), async (req, res) => {
    const room = await Room.create({ ...req.body, roomId: newRoomId(), owner: req.user.id });
    res.status(201).json({ room: room.toPublic() });
  });

  router.get('/:roomId', async (req, res) => {
    const room = await loadRoom(req.params.roomId);
    if (!room.canAccess(req.user.id)) throw new HttpError(403, 'This room is private');
    const messages = await Message.find({ roomId: room.roomId }).sort({ createdAt: -1 }).limit(50);
    res.json({ room: room.toPublic(), messages: messages.reverse().map((m) => m.toPublic()) });
  });

  router.patch('/:roomId', validateBody(updateSchema), async (req, res) => {
    const room = await loadRoom(req.params.roomId);
    assertOwner(room, req.user.id);
    Object.assign(room, req.body);
    await room.save();
    res.json({ room: room.toPublic() });
  });

  router.post('/:roomId/members', validateBody(memberSchema), async (req, res) => {
    const room = await loadRoom(req.params.roomId);
    assertOwner(room, req.user.id);
    const user = await User.findOne({ email: req.body.email.toLowerCase() });
    if (!user) throw new HttpError(404, 'No user with that email');
    await Room.updateOne({ _id: room._id }, { $addToSet: { members: user._id } });
    res.json({ room: (await loadRoom(room.roomId)).toPublic() });
  });

  router.delete('/:roomId/members/:userId', async (req, res) => {
    const room = await loadRoom(req.params.roomId);
    assertOwner(room, req.user.id);
    await Room.updateOne({ _id: room._id }, { $pull: { members: req.params.userId } });
    res.json({ room: (await loadRoom(room.roomId)).toPublic() });
  });

  router.delete('/:roomId', async (req, res) => {
    const room = await loadRoom(req.params.roomId);
    assertOwner(room, req.user.id);
    await Promise.all([Room.deleteOne({ _id: room._id }), Message.deleteMany({ roomId: room.roomId })]);
    docs?.evict(room.roomId);
    res.status(204).end();
  });

  return router;
}
