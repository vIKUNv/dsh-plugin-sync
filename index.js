import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, mkdir, readdir, stat } from 'node:fs/promises';

export const name = 'dsh-sync';

const CORE = fileURLToPath(new URL('./sync-core.mjs', import.meta.url));

function defaults(config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return {
    source: config.source || join(home, 'storages', 'dsh-yushe'),
    transit: config.transit || join(home, 'sync-transit'),
    backup: config.backup || join(home, 'sync-backup'),
    work: config.work || join(home, 'sync-work'),
  };
}

function runCore(cfg, args, timeoutMs = 120000) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [CORE, ...args], {
      env: (() => { const e2 = { ...process.env, DSH_SYNC_WORK: cfg.work }; if (process.versions.electron) e2.ELECTRON_RUN_AS_NODE = '1'; return e2; })(),
      windowsHide: true,
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, out: out.trim(), err: err.trim() });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolvePromise({ code: -1, out, err: String((e && e.message) || e) });
    });
  });
}

async function readState(cfg) {
  try {
    return JSON.parse(await readFile(join(cfg.work, 'state.json'), 'utf8'));
  } catch {
    return { version: 1, epoch: 0, lastAction: 'idle' };
  }
}

async function listPackages(cfg) {
  try {
    const names = (await readdir(cfg.transit)).filter((n) => n.endsWith('.tar.gz'));
    const rows = [];
    for (const n of names) {
      const s = await stat(join(cfg.transit, n));
      rows.push({ name: n, size: s.size, at: s.mtime.toISOString() });
    }
    rows.sort((a, b) => (a.at < b.at ? 1 : -1));
    return rows;
  } catch {
    return [];
  }
}

function sendJson(res, code, body) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

export function apply(ctx, config = {}) {
  const cfg = defaults(config);

  if (typeof ctx.inject !== 'function') {
    console.warn('[dsh-sync] 宿主不支持 ctx.inject，路由未注册');
    return;
  }

  ctx.inject(['webServer'], (scope) => {
    const reg = (path, kind, handler, label) =>
      scope.effect(() => scope.webServer.register({ kind, path, handler }), `dsh-sync: ${label}`);

    reg('/api/dsh-sync/status', 'exact', async (req, res) => {
      const state = await readState(cfg);
      const packs = await listPackages(cfg);
      sendJson(res, 200, { ok: true, config: cfg, state, packages: packs.slice(0, 5) });
    }, 'status');

    reg('/api/dsh-sync/export', 'exact', async (req, res) => {
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        await mkdir(cfg.transit, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const pkg = join(cfg.transit, `yushe-${stamp}.tar.gz`);
        const packed = await runCore(cfg, ['pack', '--source', cfg.source, '--package', pkg, '--label', 'yushe']);
        if (packed.code !== 0) return sendJson(res, 500, { ok: false, step: 'pack', ...packed });
        const verified = await runCore(cfg, ['verify', '--package', pkg]);
        if (verified.code !== 0) return sendJson(res, 500, { ok: false, step: 'verify', ...verified });
        sendJson(res, 200, { ok: true, package: pkg, log: [packed.out, verified.out].filter(Boolean) });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'export');

    reg('/api/dsh-sync/import', 'exact', async (req, res) => {
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        const body = await readBody(req);
        let pkg = typeof body.package === 'string' ? resolve(body.package) : '';
        if (!pkg) {
          const packs = await listPackages(cfg);
          if (!packs.length) return sendJson(res, 400, { ok: false, error: '中转盘里没有包' });
          pkg = join(cfg.transit, packs[0].name);
        }
        const transit = resolve(cfg.transit);
        if (!pkg.startsWith(transit + sep)) return sendJson(res, 400, { ok: false, error: '包必须在中转盘目录里' });
        const r = await runCore(cfg, ['install', '--package', pkg, '--target', cfg.source, '--backup', cfg.backup], 180000);
        if (r.code !== 0) return sendJson(res, 500, { ok: false, step: 'install', ...r });
        sendJson(res, 200, { ok: true, package: pkg, log: r.out });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'import');
  });
}
