/**
 * Backend proxy thương mại: giữ API key LLM ở server, xác thực License key,
 * tính hạn mức theo ký tự nguồn/tháng, cache bản dịch dùng chung giữa người dùng.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PLANS, Store } from './db.ts';
import { translateRobust, type LlmConfig } from '../../src/shared/translate.ts';
import type { TranslateRequest } from '../../src/shared/types.ts';

export interface AppConfig {
  store: Store;
  llm: LlmConfig;
  adminToken: string;
  maxItems?: number;
  translate?: (req: TranslateRequest, cfg: LlmConfig) => Promise<string[]>;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(req: IncomingMessage, limit = 256 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, 'Payload quá lớn');
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON không hợp lệ');
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
  });
  res.end(JSON.stringify(body));
}

const bearer = (req: IncomingMessage) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function validateTranslate(body: any, maxItems: number): TranslateRequest {
  if (!body || !Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'items rỗng');
  if (body.items.length > maxItems) throw new HttpError(400, `Tối đa ${maxItems} dòng mỗi yêu cầu`);
  const items = body.items.map((it: any) => ({
    text: String(it?.text ?? '').slice(0, 600),
    dur: Math.max(0.3, Math.min(30, Number(it?.dur) || 2)),
  }));
  return {
    items,
    sourceLang: String(body.sourceLang ?? 'auto').slice(0, 12),
    targetLang: String(body.targetLang ?? 'vi').slice(0, 12),
    context: (Array.isArray(body.context) ? body.context : []).slice(-5).map((s: any) => String(s).slice(0, 600)),
    title: body.title ? String(body.title).slice(0, 200) : undefined,
  };
}

export function createApp(cfg: AppConfig): Server {
  const { store } = cfg;
  const translate = cfg.translate ?? translateRobust;
  const maxItems = cfg.maxItems ?? 60;

  const auth = (req: IncomingMessage) => {
    const key = bearer(req);
    if (!key) throw new HttpError(401, 'Thiếu License key');
    const lic = store.findLicense(key);
    if (!lic) throw new HttpError(401, 'License key không hợp lệ');
    if (!lic.active) throw new HttpError(403, 'License đã bị khóa');
    return lic;
  };
  const usageView = (lic: { id: number; plan: string }) => {
    const u = store.usage(lic.id);
    const plan = PLANS[lic.plan] ?? PLANS.free!;
    return { plan: plan.id, used: u.chars, limit: plan.monthlyChars, periodStart: `${u.period}-01` };
  };
  const requireAdmin = (req: IncomingMessage) => {
    if (!cfg.adminToken || !safeEqual(bearer(req), cfg.adminToken)) throw new HttpError(401, 'Sai admin token');
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    try {
      if (req.method === 'OPTIONS') return send(res, 204, {});
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });

      if (req.method === 'GET' && url.pathname === '/v1/me') {
        const lic = auth(req);
        return send(res, 200, { name: lic.name, usage: usageView(lic) });
      }

      if (req.method === 'POST' && url.pathname === '/v1/translate') {
        const lic = auth(req);
        const body = validateTranslate(await readJson(req), maxItems);
        const hash = createHash('sha256')
          .update(JSON.stringify([cfg.llm.model, body.targetLang, body.context, body.items.map((i) => [i.text, Math.round(i.dur)])]))
          .digest('hex');
        const cached = store.cacheGet(hash);
        if (cached) return send(res, 200, { translations: cached, cached: true, usage: usageView(lic) });

        const chars = body.items.reduce((n, i) => n + i.text.length, 0);
        const before = usageView(lic);
        if (before.used + chars > before.limit) throw new HttpError(402, `Đã hết hạn mức tháng này (${before.limit.toLocaleString()} ký tự). Hãy nâng cấp gói.`);
        let translations: string[];
        try {
          translations = await translate(body, cfg.llm);
        } catch (e: any) {
          throw new HttpError(502, `Lỗi dịch: ${String(e?.message ?? e).slice(0, 200)}`);
        }
        store.addUsage(lic.id, chars);
        store.cacheSet(hash, body.targetLang, translations);
        return send(res, 200, { translations, cached: false, usage: usageView(lic) });
      }

      // ---- Admin ----
      if (url.pathname === '/admin/licenses') {
        requireAdmin(req);
        if (req.method === 'GET') return send(res, 200, { licenses: store.listLicenses().map(({ keyHash, ...l }) => l) });
        if (req.method === 'POST') {
          const b = await readJson(req);
          const { key, license } = store.createLicense(String(b.name ?? ''), String(b.plan ?? 'free'));
          const { keyHash, ...rest } = license;
          return send(res, 201, { key, license: rest });
        }
      }
      const m = url.pathname.match(/^\/admin\/licenses\/(\d+)$/);
      if (m && req.method === 'PATCH') {
        requireAdmin(req);
        const b = await readJson(req);
        store.updateLicense(Number(m[1]), { plan: b.plan, active: b.active, name: b.name });
        return send(res, 200, { ok: true });
      }
      throw new HttpError(404, 'Không tìm thấy');
    } catch (e: any) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Lỗi máy chủ' : e.message });
    }
  });
}
