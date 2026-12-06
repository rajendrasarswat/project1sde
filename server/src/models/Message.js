import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    roomId: { type: String, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true },
    text: { type: String, required: true, maxlength: 1000 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// Chat history is read newest-first per room.
messageSchema.index({ roomId: 1, createdAt: -1 });

messageSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    userId: this.user.toString(),
    name: this.name,
    text: this.text,
    createdAt: this.createdAt,
  };
};

export const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);
