import mongoose from 'mongoose';
import { Tri } from './common.js';

const lessonSchema = new mongoose.Schema(
  {
    course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    module: { type: mongoose.Schema.Types.ObjectId, ref: 'Module', required: true, index: true },
    slug: { type: String, required: true },
    order: { type: Number, default: 0 },
    title: { type: Tri, required: true },
    content: { type: Tri, default: () => ({}) }, // markdown
    example: { type: String, default: '' },
    exampleMode: { type: String, enum: ['web', 'js', 'react'], default: 'web' },
    isGuest: { type: Boolean, default: false }, // ro'yxatdan o'tmasdan ochiq
    minutes: { type: Number, default: 8 },
  },
  { timestamps: true }
);
lessonSchema.index({ module: 1, slug: 1 }, { unique: true });

export const Lesson = mongoose.model('Lesson', lessonSchema);
