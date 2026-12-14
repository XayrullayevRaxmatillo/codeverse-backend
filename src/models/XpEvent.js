import mongoose from 'mongoose';

// Har bir mukofot alohida yozuv: (user, key) noyob — bitta ish uchun XP ikki marta berilmaydi.
const xpEventSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    key: { type: String, required: true },
    reason: { type: String, required: true },
    amount: { type: Number, required: true },
    coins: { type: Number, default: 0 },
    day: { type: String, required: true },
  },
  { timestamps: true }
);
xpEventSchema.index({ user: 1, key: 1 }, { unique: true });
xpEventSchema.index({ createdAt: -1 });
xpEventSchema.index({ user: 1, day: 1, reason: 1 });

export const XpEvent = mongoose.model('XpEvent', xpEventSchema);
