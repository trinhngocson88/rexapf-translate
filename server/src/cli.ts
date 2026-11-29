// Quản lý license từ dòng lệnh (trên server):
//   node server/src/cli.ts create "Tên khách" pro
//   node server/src/cli.ts list
//   node server/src/cli.ts set <id> plan=business active=false
import { PLANS, Store } from './db.ts';

const store = new Store(process.env.DB_PATH ?? 'server/data/vietsub.db');
const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'create') {
  const [name = '', plan = 'free'] = args;
  const { key, license } = store.createLicense(name, plan);
  console.log(`Đã tạo license #${license.id} (${plan}) cho "${name}"`);
  console.log(`KEY: ${key}   ← chỉ hiển thị một lần, hãy gửi cho khách`);
} else if (cmd === 'list') {
  console.table(
    store.listLicenses().map((l) => ({
      id: l.id,
      name: l.name,
      plan: l.plan,
      active: !!l.active,
      used: l.used,
      limit: PLANS[l.plan]?.monthlyChars,
      createdAt: l.createdAt,
    })),
  );
} else if (cmd === 'set') {
  const [id, ...kv] = args;
  const patch: Record<string, any> = {};
  for (const p of kv) {
    const [k, v] = p.split('=');
    patch[k!] = k === 'active' ? v === 'true' : v;
  }
  store.updateLicense(Number(id), patch);
  console.log('Đã cập nhật');
} else {
  console.log('Dùng: cli.ts create <tên> <free|pro|business> | list | set <id> plan=… active=…');
}
