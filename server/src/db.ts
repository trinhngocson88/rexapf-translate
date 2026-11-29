import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Plan {
  id: string;
  name: string;
  monthlyChars: number; // hạn mức ký tự nguồn / tháng
}

export const PLANS: Record<string, Plan> = {
  free: { id: 'free', name: 'Free', monthlyChars: 60_000 }, // ~1–2 giờ video
  pro: { id: 'pro', name: 'Pro', monthlyChars: 3_000_000 },
  business: { id: 'business', name: 'Business', monthlyChars: 20_000_000 },
};

export interface License {
  id: number;
  keyHash: string;
  name: string;
  plan: string;
  active: number;
  createdAt: string;
}

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
export const periodOf = (d = new Date()) => d.toISOString().slice(0, 7); // YYYY-MM

export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS licenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        keyHash TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT 'free',
        active INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS usage (
        licenseId INTEGER NOT NULL,
        period TEXT NOT NULL,
        chars INTEGER NOT NULL DEFAULT 0,
        requests INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (licenseId, period)
      );
      CREATE TABLE IF NOT EXISTS tcache (
        hash TEXT PRIMARY KEY,
        target TEXT NOT NULL,
        result TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  createLicense(name: string, plan: string): { key: string; license: License } {
    if (!PLANS[plan]) throw new Error(`Gói không tồn tại: ${plan}`);
    const key = `vs_live_${randomBytes(18).toString('base64url')}`;
    this.db.prepare('INSERT INTO licenses (keyHash, name, plan) VALUES (?, ?, ?)').run(hashKey(key), name, plan);
    return { key, license: this.findLicense(key)! };
  }

  findLicense(key: string): License | undefined {
    return this.db.prepare('SELECT * FROM licenses WHERE keyHash = ?').get(hashKey(key)) as License | undefined;
  }

  listLicenses(): Array<License & { used: number }> {
    return this.db
      .prepare(
        `SELECT l.*, COALESCE(u.chars, 0) AS used FROM licenses l
         LEFT JOIN usage u ON u.licenseId = l.id AND u.period = ? ORDER BY l.id`,
      )
      .all(periodOf()) as any;
  }

  updateLicense(id: number, patch: { plan?: string; active?: boolean; name?: string }) {
    if (patch.plan && !PLANS[patch.plan]) throw new Error(`Gói không tồn tại: ${patch.plan}`);
    const cur = this.db.prepare('SELECT * FROM licenses WHERE id = ?').get(id) as License | undefined;
    if (!cur) throw new Error('Không tìm thấy license');
    this.db
      .prepare('UPDATE licenses SET plan = ?, active = ?, name = ? WHERE id = ?')
      .run(patch.plan ?? cur.plan, patch.active === undefined ? cur.active : patch.active ? 1 : 0, patch.name ?? cur.name, id);
  }

  usage(licenseId: number) {
    const period = periodOf();
    const row = this.db.prepare('SELECT chars, requests FROM usage WHERE licenseId = ? AND period = ?').get(licenseId, period) as
      | { chars: number; requests: number }
      | undefined;
    return { period, chars: row?.chars ?? 0, requests: row?.requests ?? 0 };
  }

  addUsage(licenseId: number, chars: number) {
    this.db
      .prepare(
        `INSERT INTO usage (licenseId, period, chars, requests) VALUES (?, ?, ?, 1)
         ON CONFLICT(licenseId, period) DO UPDATE SET chars = chars + excluded.chars, requests = requests + 1`,
      )
      .run(licenseId, periodOf(), chars);
  }

  cacheGet(hash: string): string[] | null {
    const row = this.db.prepare('SELECT result FROM tcache WHERE hash = ?').get(hash) as { result: string } | undefined;
    if (!row) return null;
    this.db.prepare('UPDATE tcache SET hits = hits + 1 WHERE hash = ?').run(hash);
    return JSON.parse(row.result);
  }

  cacheSet(hash: string, target: string, result: string[]) {
    this.db.prepare('INSERT OR REPLACE INTO tcache (hash, target, result) VALUES (?, ?, ?)').run(hash, target, JSON.stringify(result));
  }
}
