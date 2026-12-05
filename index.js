import { spawn } from 'node:child_process';
import { hostname, homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';

export const name = 'dsh-sync';

const CORE = fileURLToPath(new URL('./sync-core.mjs', import.meta.url));

const KEEP_PACKAGES = 5;
const KEEP_BACKUPS = 3;
const DEFAULT_IDLE_MS = 10 * 60 * 1000;

function defaults(config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return {
    source: config.source || join(home, 'storages', 'dsh-yushe'),
    transit: config.transit || join(home, 'sync-transit'),
    backup: config.backup || join(home, 'sync-backup'),
    work: config.work || join(home, 'sync-work'),
  };
}

/** 读 ~/.dsh/sync-plugin.json（可选）：syncthingBinary / syncthingHome / idleStopMs */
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

/** Syncthing 的位置按平台走，允许配置覆盖；找不到默认位置时多探几处 */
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
      env: (() => {
        const e2 = { ...process.env, DSH_SYNC_WORK: cfg.work };
        if (process.versions.electron) e2.ELECTRON_RUN_AS_NODE = '1';
        return e2;
      })(),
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

/** 中转盘里的包：名字、大小、时间、来源机器、是否比本机存档旧 */
async function listPackages(cfg) {
  try {
    const names = (await readdir(cfg.transit)).filter((n) => n.endsWith('.tar.gz'));
    const rows = [];
    for (const n of names) {
      const p = join(cfg.transit, n);
      const s = await stat(p);
      let meta = null;
      try { meta = JSON.parse(readFileSync(p + '.meta.json', 'utf8')); } catch { /* 老包没有 meta */ }
      rows.push({ name: n, size: s.size, at: s.mtime.toISOString(), host: (meta && meta.host) || '' });
    }
    rows.sort((a, b) => (a.at < b.at ? 1 : -1));
    return rows;
  } catch {
    return [];
  }
}

/** 本机存档里最新的修改时间（判断「这个包比本机还旧」） */
async function storageNewest(source) {
  let newest = 0;
  async function walk(dir, depth) {
    if (depth > 3) return;
    let items = [];
    try { items = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = join(dir, it.name);
      if (it.isDirectory()) { await walk(p, depth + 1); continue; }
      try { const s = await stat(p); if (s.mtimeMs > newest) newest = s.mtimeMs; } catch { /* ignore */ }
    }
  }
  await walk(source, 0);
  return newest;
}

/** 只留最近的若干包 / 备份，多的删掉 */
async function pruneOld(dir, keep, isPkg) {
  let names = [];
  try { names = await readdir(dir); } catch { return 0; }
  const rows = [];
  if (isPkg) {
    for (const n of names) { if (n.endsWith('.tar.gz')) rows.push(n); }
  } else {
    for (const n of names) {
      try { if ((await stat(join(dir, n))).isDirectory()) rows.push(n); } catch { /* ignore */ }
    }
  }
  const withTime = [];
  for (const n of rows) {
    try { withTime.push({ n, t: (await stat(join(dir, n))).mtimeMs }); } catch { /* ignore */ }
  }
  withTime.sort((a, b) => b.t - a.t);
  const drop = withTime.slice(keep);
  for (const d of drop) {
    try { await rm(join(dir, d.n), { recursive: true, force: true }); } catch { /* ignore */ }
    if (isPkg) {
      for (const ext of ['.sha256', '.meta.json']) {
        try { await rm(join(dir, d.n + ext), { force: true }); } catch { /* ignore */ }
      }
    }
  }
  return drop.length;
}

/* ---------- 落盘的小文件 ---------- */

function mkdirIfNeeded(dir) {
  try { mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
}

function settingsPath(work) { return join(work, 'settings.json'); }
function selfCachePath(work) { return join(work, 'self.json'); }
function pairsPath(work) { return join(work, 'pairs.json'); }
function pidPath(work) { return join(work, 'syncthing.pid'); }

function readJsonFile(p, dflt) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return dflt; }
}

function readSettings(work) {
  const j = readJsonFile(settingsPath(work), {});
  return j && typeof j === 'object' ? j : {};
}

function writeSettings(work, s) {
  try {
    mkdirIfNeeded(work);
    writeFileSync(settingsPath(work), JSON.stringify(s, null, 2));
  } catch { /* ignore */ }
}

function clampInt(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function limitsOf(work) {
  const s = readSettings(work);
  return {
    packages: clampInt(s.keepPackages, 1, 20, KEEP_PACKAGES),
    backups: clampInt(s.keepBackups, 1, 10, KEEP_BACKUPS),
  };
}

function readSelfCache(work) {
  return readJsonFile(selfCachePath(work), null);
}

function writeSelfCache(work, selfId) {
  try {
    mkdirIfNeeded(work);
    writeFileSync(selfCachePath(work), JSON.stringify({ selfId, at: new Date().toISOString(), host: hostname() }, null, 2));
  } catch { /* ignore */ }
}

function readPairs(work) {
  const j = readJsonFile(pairsPath(work), {});
  return Array.isArray(j.devices) ? j.devices : [];
}

function writePairs(work, devices) {
  try {
    mkdirIfNeeded(work);
    writeFileSync(pairsPath(work), JSON.stringify({ devices: devices.slice(0, 20) }, null, 2));
  } catch { /* ignore */ }
}

/** 把「上次连上时间」也记下来，方便页面显示「已认识多久前连过」 */
function rememberPairs(work, list) {
  const old = new Map(readPairs(work).map((d) => [normDeviceId(d.id), d]));
  const next = list.map((d) => {
    const id = normDeviceId(d.id);
    const prev = old.get(id) || {};
    return {
      id,
      short: id.slice(0, 7),
      name: tidyName(d.name) || prev.name || '',
      pairedAt: prev.pairedAt || new Date().toISOString(),
      lastConnectedAt: d.connected ? new Date().toISOString() : (prev.lastConnectedAt || ''),
    };
  });
  writePairs(work, next);
  return next;
}

/** 设备名有时会被转坏两层（手机 → Ã¦Â‰Â‹Ã¦ÂœÂº），尽量还原成正常中文 */
function tidyName(raw) {
  let s = String(raw || '');
  if (!s) return '';
  for (let i = 0; i < 3; i += 1) {
    if (/[\u4e00-\u9fff]/.test(s)) return s;
    let dec = '';
    try { dec = Buffer.from(s, 'latin1').toString('utf8'); } catch { return s; }
    if (!dec || dec === s || dec.includes('\uFFFD')) return s;
    s = dec;
  }
  return s;
}

/* ---------- Syncthing 接口 ---------- */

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

async function stReq(st, method, path, body) {
  const key = await stApiKey(st);
  const res = await fetch(st.gui + path, {
    method,
    headers: { 'X-API-Key': key, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 120));
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

function normDeviceId(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function connStatus(st) {
  try {
    const c = await stGet(st, '/rest/system/connections');
    const map = c.connections || {};
    const peers = Object.keys(map).map((id) => ({
      id,
      short: normDeviceId(id).slice(0, 7),
      connected: !!map[id].connected,
      address: map[id].address || '',
    }));
    let self = '';
    try { self = (await stGet(st, '/rest/system/status')).myID || ''; } catch { /* ignore */ }
    return {
      running: true,
      selfShort: normDeviceId(self).slice(0, 7),
      peers,
      peerConnected: peers.some((p) => p.connected),
    };
  } catch {
    return { running: false, selfShort: '', peers: [], peerConnected: false };
  }
}

/** 本机 ID：优先问 Syncthing，问不到用上次存下的（绝不拿别人的 ID 顶替） */
async function selfDeviceId(st, work) {
  try {
    const status = await stGet(st, '/rest/system/status');
    if (status && status.myID) {
      const id = normDeviceId(status.myID);
      writeSelfCache(work, id);
      return id;
    }
  } catch { /* 没在跑就退回缓存 */ }
  const cached = readSelfCache(work);
  return normDeviceId((cached && cached.selfId) || '');
}

/** 已认识的机器：在线时以 Syncthing 配置为准（只看本插件的文件夹），离线时用落盘的 */
async function pairInfo(st, folderId, work) {
  const conn = await connStatus(st);
  const selfId = await selfDeviceId(st, work);
  const onlineIds = new Set(conn.peers.filter((p) => p.connected).map((p) => normDeviceId(p.id)));
  let pool = [];
  let folder = null;
  if (conn.running) {
    try {
      const config = await stReq(st, 'GET', '/rest/config');
      const f = (config.folders || []).find((x) => x.id === folderId) || null;
      folder = f ? { id: f.id, path: f.path, devices: (f.devices || []).map((d) => d.deviceID) } : null;
      const inFolder = new Set((f ? f.devices || [] : []).map((d) => normDeviceId(d.deviceID)));
      pool = (config.devices || [])
        .map((d) => ({ id: d.deviceID, name: d.name || '', connected: onlineIds.has(normDeviceId(d.deviceID)) }))
        .filter((d) => inFolder.size === 0 || inFolder.has(normDeviceId(d.id)));
    } catch { /* 读不到就用落盘的 */ }
  }
  if (!pool.length) {
    pool = readPairs(work).map((d) => ({
      id: d.id, name: d.name || '', connected: onlineIds.has(normDeviceId(d.id)),
    }));
  }
  const devices = pool
    .filter((d) => normDeviceId(d.id) !== selfId)
    .map((d) => {
      const id = normDeviceId(d.id);
      const prev = readPairs(work).find((x) => normDeviceId(x.id) === id) || {};
      return {
        id,
        short: id.slice(0, 7),
        name: tidyName(d.name) || tidyName(prev.name) || '',
        pairedAt: prev.pairedAt || '',
        lastConnectedAt: d.connected ? new Date().toISOString() : (prev.lastConnectedAt || ''),
        connected: !!d.connected,
      };
    });
  if (conn.running) rememberPairs(work, devices);
  return { selfId, devices, folder, running: conn.running };
}

async function pairAdd(st, folderId, folderPath, rawId, name) {
  const deviceId = normDeviceId(rawId);
  if (deviceId.length < 50) throw new Error('设备 ID 看起来不对：应该是一长串字母数字（50 位以上）');
  const cur = await connStatus(st);
  if (!cur.running) throw new Error('同步没在跑，先点「开始连接」，再配对');
  const config = await stReq(st, 'GET', '/rest/config');
  const exists = (config.devices || []).some((d) => normDeviceId(d.deviceID) === deviceId);
  if (!exists) {
    await stReq(st, 'POST', '/rest/config/devices', {
      deviceID: deviceId,
      name: name || '另一台',
      addresses: ['dynamic'],
      compression: 'metadata',
      introducer: false,
      paused: false,
      skipIntroductionRemovals: false,
      introducedBy: '',
    });
  }
  const config2 = await stReq(st, 'GET', '/rest/config');
  let folder = (config2.folders || []).find((f) => f.id === folderId);
  if (!folder) {
    folder = {
      id: folderId,
      label: folderId,
      path: folderPath,
      type: 'sendreceive',
      devices: [],
      rescanIntervalS: 60,
      fsWatcherEnabled: true,
      versioning: { type: '' },
    };
  }
  const has = (folder.devices || []).some((d) => normDeviceId(d.deviceID) === deviceId);
  if (!has) {
    folder.devices = [...(folder.devices || []), { deviceID: deviceId, introducedBy: '' }];
    if (config2.folders && config2.folders.some((f) => f.id === folderId)) {
      await stReq(st, 'PUT', '/rest/config/folders/' + folderId, folder);
    } else {
      await stReq(st, 'POST', '/rest/config/folders', folder);
    }
  }
  return { deviceId, added: !exists, shared: !has };
}

async function pairRemove(st, folderId, rawId, work) {
  const deviceId = normDeviceId(rawId);
  const selfId = await selfDeviceId(st, work);
  if (selfId && deviceId === selfId) throw new Error('这是本机自己，不能取消');
  const cur = await connStatus(st);
  if (!cur.running) throw new Error('同步没在跑，先点「开始连接」，再取消配对');
  const config = await stReq(st, 'GET', '/rest/config');
  const folder = (config.folders || []).find((f) => f.id === folderId);
  if (folder) {
    const next = (folder.devices || []).filter((d) => normDeviceId(d.deviceID) !== deviceId);
    if (next.length !== (folder.devices || []).length) {
      folder.devices = next;
      await stReq(st, 'PUT', '/rest/config/folders/' + folderId, folder);
    }
  }
  try { await stReq(st, 'DELETE', '/rest/config/devices/' + deviceId); } catch { /* 不存在就算了 */ }
  writePairs(work, readPairs(work).filter((d) => normDeviceId(d.id) !== deviceId));
  return { deviceId };
}

/* ---------- 起停同步进程 ---------- */

let startPromise = null;

/** 启动：同一时刻只允许一个启动过程（不然会起两个实例打架） */
async function stStart(st, work) {
  if (startPromise) return startPromise;
  startPromise = (async () => {
    const cur = await connStatus(st);
    if (cur.running) return cur;
    if (!existsSync(st.binary)) {
      return { running: false, selfShort: '', peers: [], peerConnected: false, error: '找不到 Syncthing 程序：' + st.binary };
    }
    await mkdir(st.home, { recursive: true });
    await mkdir(work, { recursive: true }).catch(() => {});
    let fd = 'ignore';
    try { fd = openSync(join(work, 'syncthing.log'), 'a'); } catch { fd = 'ignore'; }
    let child;
    try {
      child = spawn(st.binary, ['--home=' + st.home, '--no-browser'], {
        detached: true,
        stdio: ['ignore', fd, fd],
        windowsHide: true,
      });
    } catch (e) {
      if (fd !== 'ignore') { try { closeSync(fd); } catch { /* ignore */ } }
      return { running: false, selfShort: '', peers: [], peerConnected: false, error: '启动失败：' + String((e && e.message) || e) };
    }
    child.unref();
    if (fd !== 'ignore') { try { closeSync(fd); } catch { /* ignore */ } }
    if (child.pid) {
      try { writeFileSync(pidPath(work), String(child.pid)); } catch { /* ignore */ }
    }
    for (let i = 0; i < 40; i += 1) {
      await sleep(500);
      const s2 = await connStatus(st);
      if (s2.running) return s2;
    }
    return {
      running: false, selfShort: '', peers: [], peerConnected: false,
      error: '启动后 20 秒还没起来，看日志：' + join(work, 'syncthing.log'),
    };
  })();
  try {
    return await startPromise;
  } finally {
    startPromise = null;
  }
}

async function stStop(st, work) {
  const key = await stApiKey(st);
  try {
    await fetch(st.gui + '/rest/system/shutdown', {
      method: 'POST',
      headers: { 'X-API-Key': key },
      signal: AbortSignal.timeout(4000),
    });
  } catch { /* 已经没在跑就算了 */ }
  for (let i = 0; i < 12; i += 1) {
    await sleep(500);
    if (!(await connStatus(st)).running) {
      try { await rm(pidPath(work), { force: true }); } catch { /* ignore */ }
      return { running: false, selfShort: '', peers: [], peerConnected: false };
    }
  }
  // 接口关不掉就按 pid 杀，避免留半个在后台
  let pid = 0;
  try { pid = Number(readFileSync(pidPath(work), 'utf8').trim()); } catch { pid = 0; }
  if (pid) { try { process.kill(pid); } catch { /* 已经没了 */ } }
  await sleep(800);
  const after = await connStatus(st);
  if (!after.running) { try { await rm(pidPath(work), { force: true }); } catch { /* ignore */ } }
  return after;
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
  const idleMs = typeof merged.idleStopMs === 'number' ? merged.idleStopMs : DEFAULT_IDLE_MS;

  if (typeof ctx.inject !== 'function') {
    console.warn('[dsh-sync] 宿主不支持 ctx.inject，路由未注册');
    return;
  }

  // 闲置自动断开：页面没人开（没人来问状态）到点了就把同步停掉
  let lastSeen = 0;
  if (idleMs > 0) {
    const timer = setInterval(async () => {
      if (!lastSeen) return;
      if (Date.now() - lastSeen < idleMs) return;
      const cur = await connStatus(st);
      if (cur.running) await stStop(st, cfg.work);
      lastSeen = 0;
    }, 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  ctx.inject(['webServer'], (scope) => {
    const reg = (path, kind, handler, label) =>
      scope.effect(() => scope.webServer.register({ kind, path, handler }), `dsh-sync: ${label}`);

    const touch = () => { lastSeen = Date.now(); };

    reg('/api/dsh-sync/status', 'exact', async (req, res) => {
      touch();
      try {
        const state = await readState(cfg);
        const packs = await listPackages(cfg);
        const conn = await connStatus(st);
        const pair = await pairInfo(st, 'dsh-sync', cfg.work);
        const newest = await storageNewest(cfg.source);
        const limits = limitsOf(cfg.work);
        const lastPkg = state.lastPackage ? basename(state.lastPackage) : '';
        const packages = packs.slice(0, limits.packages).map((p) => ({
          ...p,
          self: p.name === lastPkg,
          newer: newest > 0 && new Date(p.at).getTime() > newest,
          olderThanLocal: newest > 0 && new Date(p.at).getTime() < newest,
        }));
        sendJson(res, 200, {
          ok: true,
          config: cfg,
          state,
          packages,
          conn,
          pair: { selfId: pair.selfId, devices: pair.devices, folder: pair.folder },
          localNewestAt: newest ? new Date(newest).toISOString() : '',
          idleMs,
          limits,
          settings: { keepPackages: limits.packages, keepBackups: limits.backups },
        });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'status');

    reg('/api/dsh-sync/settings', 'exact', async (req, res) => {
      touch();
      const method = req.method || 'GET';
      try {
        if (method === 'GET') return sendJson(res, 200, { ok: true, settings: limitsOf(cfg.work) });
        if (method === 'POST') {
          const body = await readBody(req);
          const cur = limitsOf(cfg.work);
          const next = {
            keepPackages: clampInt(body.keepPackages, 1, 20, cur.packages),
            keepBackups: clampInt(body.keepBackups, 1, 10, cur.backups),
          };
          writeSettings(cfg.work, next);
          return sendJson(res, 200, { ok: true, settings: next });
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'settings');

    reg('/api/dsh-sync/conn', 'exact', async (req, res) => {
      touch();
      sendJson(res, 200, { ok: true, conn: await connStatus(st) });
    }, 'conn');

    reg('/api/dsh-sync/connect', 'exact', async (req, res) => {
      touch();
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        const conn = await stStart(st, cfg.work);
        sendJson(res, 200, { ok: !conn.error, conn, error: conn.error });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'connect');

    reg('/api/dsh-sync/disconnect', 'exact', async (req, res) => {
      touch();
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        const conn = await stStop(st, cfg.work);
        sendJson(res, 200, { ok: !conn.running, conn });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'disconnect');

    reg('/api/dsh-sync/pair', 'exact', async (req, res) => {
      touch();
      const method = req.method || 'GET';
      try {
        if (method === 'GET') {
          const info = await pairInfo(st, 'dsh-sync', cfg.work);
          return sendJson(res, 200, { ok: true, ...info });
        }
        if (method === 'POST') {
          const body = await readBody(req);
          if (body.remove) {
            const r = await pairRemove(st, 'dsh-sync', body.deviceId, cfg.work);
            return sendJson(res, 200, { ok: true, ...r, removed: true });
          }
          const r = await pairAdd(st, 'dsh-sync', cfg.transit, body.deviceId, body.name);
          const info = await pairInfo(st, 'dsh-sync', cfg.work);
          return sendJson(res, 200, { ok: true, ...r, selfId: info.selfId, devices: info.devices });
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'pair');

    reg('/api/dsh-sync/export', 'exact', async (req, res) => {
      touch();
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        await mkdir(cfg.transit, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const pkg = join(cfg.transit, `yushe-${stamp}.tar.gz`);
        const packed = await runCore(cfg, ['pack', '--source', cfg.source, '--package', pkg, '--label', 'yushe']);
        if (packed.code !== 0) return sendJson(res, 500, { ok: false, step: 'pack', ...packed });
        const verified = await runCore(cfg, ['verify', '--package', pkg]);
        if (verified.code !== 0) return sendJson(res, 500, { ok: false, step: 'verify', ...verified });
        try {
          writeFileSync(pkg + '.meta.json', JSON.stringify({ host: hostname(), packedAt: new Date().toISOString() }, null, 2));
        } catch { /* meta 只是锦上添花 */ }
        const pruned = await pruneOld(cfg.transit, limitsOf(cfg.work).packages, true);
        const conn = await connStatus(st);
        sendJson(res, 200, {
          ok: true,
          package: pkg,
          pruned,
          peerOnline: conn.peerConnected,
          log: [packed.out, verified.out].filter(Boolean),
        });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'export');

    reg('/api/dsh-sync/import', 'exact', async (req, res) => {
      touch();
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
        if (!body.force) {
          const newest = await storageNewest(cfg.source);
          let pkgTime = 0;
          try { pkgTime = (await stat(pkg)).mtimeMs; } catch { pkgTime = 0; }
          if (newest && pkgTime && pkgTime < newest) {
            return sendJson(res, 409, {
              ok: false,
              needForce: true,
              error: '这个包比你本机现在的数据还旧，恢复会把新数据盖掉',
              package: pkg,
            });
          }
        }
        const r = await runCore(cfg, ['install', '--package', pkg, '--target', cfg.source, '--backup', cfg.backup], 180000);
        if (r.code !== 0) return sendJson(res, 500, { ok: false, step: 'install', ...r });
        await pruneOld(cfg.backup, limitsOf(cfg.work).backups, false);
        sendJson(res, 200, { ok: true, package: pkg, log: r.out });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'import');
  });
}
