import mongoose from 'mongoose';

export const LANGUAGES = ['javascript', 'python', 'cpp', 'java'];

// Works whether a ref is a raw ObjectId or a populated document.
export const idOf = (ref) => (ref instanceof mongoose.Types.ObjectId ? ref.toString() : ref._id.toString());
const isPopulated = (ref) => ref && !(ref instanceof mongoose.Types.ObjectId);

const roomSchema = new mongoose.Schema(
  {
    roomId: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    language: { type: String, enum: LANGUAGES, default: 'javascript' },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    visibility: { type: String, enum: ['public', 'private'], default: 'public' },
    members: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true }],
    // Yjs document state (Y.encodeStateAsUpdate) — the source of truth for the code.
    ydoc: { type: Buffer, select: false },
  },
  { timestamps: true },
);

roomSchema.methods.canAccess = function canAccess(userId) {
  if (this.visibility === 'public') return true;
  const id = userId.toString();
  return idOf(this.owner) === id || this.members.some((m) => idOf(m) === id);
};

roomSchema.methods.toPublic = function toPublic() {
  return {
    roomId: this.roomId,
    name: this.name,
    language: this.language,
    visibility: this.visibility,
    owner: isPopulated(this.owner) ? { id: idOf(this.owner), name: this.owner.name } : { id: idOf(this.owner) },
    members: this.members.map((m) => (isPopulated(m) ? { id: idOf(m), name: m.name, email: m.email } : { id: idOf(m) })),
    updatedAt: this.updatedAt,
    createdAt: this.createdAt,
  };
};

export const Room = mongoose.models.Room || mongoose.model('Room', roomSchema);
