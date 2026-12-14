import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import { createApp } from './app.js';
import { aiStatus } from './lib/ai/providers.js';

async function main() {
  await connectDB();
  const app = createApp();
  const server = app.listen(env.PORT, () => {
    console.log(`🚀 CODEVERSE API: http://localhost:${env.PORT}/api/health`);
    const ai = aiStatus();
    console.log(ai.enabled ? `🤖 AI mentor: ${ai.provider} (${ai.model})` : `🤖 AI mentor o'chiq — ${ai.setup}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(() => process.exit(1));
