import mongoose from 'mongoose';

const lessonProgress = new mongoose.Schema(
  {
    lesson: { type: mongoose.Schema.Types.ObjectId, ref: 'Lesson', required: true },
    started: { type: Boolean, default: true },
    quizBest: { type: Number, default: null }, // foiz
    challengeDone: { type: Boolean, default: false },
    completed: { type: Boolean, default: false },
    completedAt: Date,
    savedCode: { html: String, css: String, js: String },
  },
  { _id: false }
);

const userProgressSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true },
    lessons: [lessonProgress],
    exams: [{ _id: false, module: { type: mongoose.Schema.Types.ObjectId, ref: 'Module' }, best: Number, passed: Boolean, passedAt: Date, attempts: { type: Number, default: 0 } }],
    projectDone: { type: Boolean, default: false },
    projectCode: { html: String, css: String, js: String },
    completedAt: Date,
    lastLesson: { type: mongoose.Schema.Types.ObjectId, ref: 'Lesson' },
  },
  { timestamps: true }
);
userProgressSchema.index({ user: 1, course: 1 }, { unique: true });

export const UserProgress = mongoose.model('UserProgress', userProgressSchema);
