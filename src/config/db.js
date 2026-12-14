import mongoose from 'mongoose';
import { env } from './env.js';

export async function connectDB(uri = env.MONGODB_URI) {
  mongoose.set('strictQuery', true);
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    console.log(`✅ MongoDB ulandi: ${mongoose.connection.host}/${mongoose.connection.name}`);
  } catch (err) {
    console.error('❌ MongoDB\'ga ulanib bo\'lmadi:', err.message);
    console.error('   MONGODB_URI ni tekshiring (README → "MongoDB sozlash").');
    throw err;
  }
}
