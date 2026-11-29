import { createApp } from './app.ts';
import { Store } from './db.ts';

const env = process.env;
const port = Number(env.PORT ?? 8787);
const adminToken = env.ADMIN_TOKEN ?? '';
if (!env.LLM_API_KEY) console.warn('[vietsub] Cảnh báo: chưa đặt LLM_API_KEY');
if (!adminToken) console.warn('[vietsub] Cảnh báo: chưa đặt ADMIN_TOKEN, API quản trị bị vô hiệu');

const store = new Store(env.DB_PATH ?? 'server/data/vietsub.db');
const app = createApp({
  store,
  adminToken,
  llm: {
    baseUrl: env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
    apiKey: env.LLM_API_KEY ?? '',
    model: env.LLM_MODEL ?? 'gpt-4o-mini',
  },
});
app.listen(port, () => console.log(`[vietsub] server chạy tại http://localhost:${port}`));
