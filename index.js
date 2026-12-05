import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';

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

/** 读 ~/.dsh/sync-plugin.json（可选）：{"syncthingBinary":"…","syncthingHome":"…"} */
function loadUserConfig(home) {
  for (const p of [join(home, 'sync-plugin.json'), join(home, 'sync', 'config.json')]) {
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { /* 没有就算了 */ }
  }
  return {};
}

function firstFile(cands) {
  for (const c of cands) { if (c && existsSync(c)) return c; }
  return '';
}

function firstHome(cands) {
  for (const c of cands) { if (c && existsSync(join(c, 'config.xml'))) return c; }
  return '';
}

/** 扫一层子目录，拼出候选路径（比如 syncthing\版本号\syncthing.exe） */
function scanDir(root, child) {
  const out = [];
  try { for (const n of readdirSync(root)) out.push(join(root, n, child)); } catch { /* 目录不存在 */ }
  return out;
}

/** Syncthing 的位置按平台走，允许 config 覆盖；找不到默认位置时多探几处 */
function stDefaults(config = {}, home = process.env.DSH_HOME || join(process.env.HOME || '/root', '.dsh')) {
  const win = process.platform === 'win32';
  const local = process.env.LOCALAPPDATA || join(process.env.USERPROFILE || homedir(), 'AppData', 'Local');
  if (!win) {
    return {
      binary: config.syncthingBinary || process.env.DSH_SYNCTHING_BIN || '/usr/local/bin/syncthing',
      home: config.syncthingHome || process.env.DSH_SYNCTHING_HOME || join(home, 'syncthing'),
      gui: config.syncthingGui || 'http://127.0.0.1:8384',
      log: config.syncthingLog || join(home, 'sync-work', 'syncthing.log'),
    };
  }
  const ws = join(homedir(), 'Documents', 'deepseek-harness', 'default-workspace');
  const bins = [
    config.syncthingBinary,
    process.env.DSH_SYNCTHING_BIN,
    join(local, 'Programs', 'Syncthing', 'Syncthing.exe'),
    join(local, 'Syncthing', 'syncthing.exe'),
    ...scanDir(join(ws, 'syncthing'), 'syncthing.exe'),
    join(ws, 'tools', 'syncthing.exe'),
  ].filter(Boolean);
  const homes = [
    config.syncthingHome,
    process.env.DSH_SYNCTHING_HOME,
    join(local, 'Syncthing'),
    join(ws, 'syncthing-home'),
    ...scanDir(join(ws, 'syncthing'), ''),
  ].filter(Boolean);
  return {
    binary: firstFile(bins) || join(local, 'Programs', 'Syncthing', 'Syncthing.exe'),
    home: firstHome(homes) || join(local, 'Syncthing'),
    gui: config.syncthingGui || 'http://127.0.0.1:8384',
    log: config.syncthingLog || join(home, 'sync-work', 'syncthing.log'),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

/* ---------- Syncthing 连接（按需起停，不常开） ---------- */

async function stApiKey(st) {
  try {
    const xml = await readFile(join(st.home, 'config.xml'), 'utf8');
    const m = xml.match(/<apikey>([^<]+)<\/apikey>/);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

async function stGet(st, path) {
  const key = await stApiKey(st);
  const res = await fetch(st.gui + path, {
    headers: { 'X-API-Key': key },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function connStatus(st) {
  try {
    const c = await stGet(st, '/rest/system/connections');
    const map = c.connections || {};
    const peers = Object.keys(map).map((id) => ({
      id,
      short: id.slice(0, 7),
      connected: !!map[id].connected,
      address: map[id].address || '',
    }));
    let self = '';
    try { self = (await stGet(st, '/rest/system/status')).myID || ''; } catch { /* ignore */ }
    return {
      running: true,
      selfShort: self.slice(0, 7),
      peers,
      peerConnected: peers.some((p) => p.connected),
    };
  } catch {
    return { running: false, selfShort: '', peers: [], peerConnected: false };
  }
}

async function stStart(st) {
  const cur = await connStatus(st);
  if (cur.running) return cur;
  await mkdir(st.home, { recursive: true });
  await mkdir(join(st.home, '..', 'sync-work'), { recursive: true }).catch(() => {});
  let fd = 'ignore';
  try { fd = openSync(st.log, 'a'); } catch { fd = 'ignore'; }
  const child = spawn(st.binary, ['--home=' + st.home, '--no-browser', '--logfile=' + st.log], {
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  child.unref();
  if (fd !== 'ignore') { try { closeSync(fd); } catch { /* ignore */ } }
  for (let i = 0; i < 25; i += 1) {
    await sleep(1000);
    const s2 = await connStatus(st);
    if (s2.running) return s2;
  }
  return { running: false, selfShort: '', peers: [], peerConnected: false, error: '启动后 25 秒本地接口还没起来' };
}

async function stStop(st) {
  const key = await stApiKey(st);
  try {
    await fetch(st.gui + '/rest/system/shutdown', {
      method: 'POST',
      headers: { 'X-API-Key': key },
      signal: AbortSignal.timeout(4000),
    });
  } catch { /* 已经没在跑就算了 */ }
  for (let i = 0; i < 10; i += 1) {
    await sleep(500);
    const s2 = await connStatus(st);
    if (!s2.running) return { running: false, peers: [], peerConnected: false };
  }
  return await connStatus(st);
}

/* ---------- HTTP ---------- */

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
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const merged = { ...loadUserConfig(home), ...config };
  const cfg = defaults(merged);
  const st = stDefaults(merged, home);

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
      const conn = await connStatus(st);
      sendJson(res, 200, { ok: true, config: cfg, state, packages: packs.slice(0, 5), conn });
    }, 'status');

    reg('/api/dsh-sync/conn', 'exact', async (req, res) => {
      sendJson(res, 200, { ok: true, conn: await connStatus(st) });
    }, 'conn');

    reg('/api/dsh-sync/connect', 'exact', async (req, res) => {
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        const conn = await stStart(st);
        sendJson(res, 200, { ok: !conn.error, conn, error: conn.error });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'connect');

    reg('/api/dsh-sync/disconnect', 'exact', async (req, res) => {
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        const conn = await stStop(st);
        sendJson(res, 200, { ok: !conn.running, conn });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'disconnect');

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
