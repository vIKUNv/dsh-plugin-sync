import { spawn } from 'node:child_process';
import { hostname, homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';

export const name = 'dsh-sync';

const CORE = fileURLToPath(new URL('./sync-core.mjs', import.meta.url));

const KEEP_PACKAGES = 5;
const KEEP_BACKUPS = 3;
const DEFAULT_IDLE_MS = 10 * 60 * 1000;

function defaults(config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return {
    source: config.source || join(home, 'storages', 'dsh-yushe'),
    memories: config.memories || join(home, 'memories'),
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
      rows.push({
        name: n,
        size: s.size,
        at: s.mtime.toISOString(),
        host: (meta && meta.host) || '',
        // 打包那一刻本机数据的新鲜度：用来判断“这个包比本机现在旧”
        storageNewestAt: meta && meta.storageNewestAt ? Number(meta.storageNewestAt) : 0,
      });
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

/**
 * 「附加目录」：跟着包一起搬的自定义文件夹（比如自己建的表情库）。
 * 每项 { label, path }；label 只允许字母数字下划线连字符，且不能和 yushe/memories 重名。
 */
function extrasOf(work) {
  const s = readSettings(work);
  const arr = Array.isArray(s.extras) ? s.extras : [];
  const seen = new Set(['yushe', 'memories']);
  const out = [];
  for (const e of arr) {
    if (!e || typeof e.label !== 'string' || typeof e.path !== 'string') continue;
    const label = e.label.trim();
    const p = e.path.trim();
    if (!label || !p) continue;
    if (!/^[a-zA-Z0-9_-]+$/.test(label) || seen.has(label)) continue;
    seen.add(label);
    out.push({ label, path: resolve(p) });
  }
  return out;
}

/** 「自动选择最新包」：默认开启；设置里明确设成 false 才关 */
function autoPickOf(work) {
  const s = readSettings(work);
  return s.autoPickLatest !== false;
}

/** 中转盘现在用哪个路径：设置里改过就用设置，否则用默认 */
function transitOf(cfg) {
  const s = readSettings(cfg.work);
  return (s && typeof s.transit === 'string' && s.transit.trim()) ? resolve(s.transit.trim()) : cfg.transit;
}

/** Syncthing 要求文件夹路径存在，且里面有 .stfolder 标记 */
function ensureStFolder(dir) {
  mkdirIfNeeded(dir);
  const mark = join(dir, '.stfolder');
  if (!existsSync(mark)) {
    try { mkdirIfNeeded(mark); } catch { /* Syncthing 自己也会补 */ }
  }
}

/** 读 Syncthing 那边这个文件夹配在哪（没在跑就返回空） */
async function folderPathOf(st, folderId) {
  try {
    const config = await stReq(st, 'GET', '/rest/config');
    const f = (config.folders || []).find((x) => x.id === folderId);
    return f ? f.path : '';
  } catch {
    return '';
  }
}

/** 把 Syncthing 的文件夹路径改到 dir（同步没在跑就跳过，返回 skipped） */
async function setFolderPath(st, folderId, dir) {
  try {
    const config = await stReq(st, 'GET', '/rest/config');
    const f = (config.folders || []).find((x) => x.id === folderId);
    if (!f) return { ok: false, reason: 'no-folder' };
    if (f.path === dir) return { ok: true, changed: false, path: dir };
    f.path = dir;
    await stReq(st, 'PUT', '/rest/config/folders/' + folderId, f);
    return { ok: true, changed: true, path: dir };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
}

/** 把旧中转盘里的包搬到新位置（只在切换路径时用） */
async function migrateTransitFiles(from, to) {
  if (!from || !to || resolve(from) === resolve(to)) return 0;
  let names = [];
  try { names = await readdir(from); } catch { return 0; }
  let moved = 0;
  for (const n of names) {
    if (n === '.stfolder' || n === '.stversions' || n === '.stignore') continue;
    const src = join(from, n);
    const dst = join(to, n);
    try {
      await mkdir(to, { recursive: true });
      await cp(src, dst, { recursive: true, errorOnExist: false, force: true });
      moved += 1;
    } catch { /* 单个失败不影响整体 */ }
  }
  return moved;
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

/* ---------- 记忆接力：把「她现在怎么样」写成一份两台设备都能读的笔记 ---------- */

const RELAY_FILE = 'recent.md';
const MARK_CHAT = ['<!-- RECENT-CHAT:START -->', '<!-- RECENT-CHAT:END -->'];
const MARK_FISH = ['<!-- FISH-STATUS:START -->', '<!-- FISH-STATUS:END -->'];

function relayDir(cfg) { return join(cfg.transit, 'cross'); }
function relayPath(cfg) { return join(relayDir(cfg), RELAY_FILE); }

function relayTemplate() {
  return [
    '# 跨设备接力 · 最近的事',
    '',
    '> 这份文件放在中转盘里，两台设备自动同步。两边都读它、都往里写，换到另一边问也能接上。',
    '',
    '---',
    '',
    MARK_CHAT[0],
    MARK_CHAT[1],
    '',
    '---',
    '',
    MARK_FISH[0],
    MARK_FISH[1],
    '',
  ].join('\n');
}

function readTextFile(p) {
  try { return readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; }
}

/** 取某个标记块里的内容（不含标记本身） */
function blockOf(text, [start, end]) {
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a < 0 || b < a) return null;
  return text.slice(a + start.length, b);
}

/** 用新内容替换标记块（没有就追加一个） */
function setBlock(text, [start, end], inner) {
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  const block = start + '\n' + inner.replace(/^\n+|\n+$/g, '') + '\n' + end;
  if (a >= 0 && b > a) return text.slice(0, a) + block + text.slice(b + end.length);
  return text.replace(/\s*$/, '') + '\n\n' + block + '\n';
}

/** 鱼社里她现在什么样：心情、精力、兴趣、最近事件、最近日记 */
async function fishSnapshot(cfg) {
  let lifeDir = null;
  let memDir = null;
  try {
    const lifeNames = (await readdir(join(cfg.source, 'life'))).filter((n) => /^fish-.*\.json$/.test(n)).sort();
    if (lifeNames.length) lifeDir = join(cfg.source, 'life', lifeNames[lifeNames.length - 1]);
  } catch { /* 没有就算了 */ }
  try {
    const memNames = (await readdir(join(cfg.source, 'memory'))).filter((n) => /^fish-.*\.json$/.test(n)).sort();
    if (memNames.length) memDir = join(cfg.source, 'memory', memNames[memNames.length - 1]);
  } catch { /* 没有就算了 */ }
  if (!lifeDir) return { ok: false, error: '没找到鱼社存档（这台机器还没养鱼？）' };
  const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
  const life = readJson(lifeDir) || {};
  const mem = memDir ? (readJson(memDir) || {}) : {};
  const name = mem.name || mem.fishName || '泥泥';
  const mood = Number(life.mood ?? 0);
  const energy = Number(life.energy ?? 0);
  const events = Array.isArray(life.events) ? life.events.slice(-6) : [];
  // 她的记忆条目在 episodes 里（旧版本可能叫 items / memories，兜底保留）
  const keptSrc = Array.isArray(mem.episodes) ? mem.episodes
    : Array.isArray(mem.items) ? mem.items
      : (Array.isArray(mem.memories) ? mem.memories : []);
  const kept = keptSrc.slice(-4);
  const diary = Array.isArray(life.diary) ? life.diary.slice(-1) : [];
  const interests = life.growth && life.growth.interests ? Object.keys(life.growth.interests).slice(0, 3) : [];

  const moodWord = mood >= 80 ? '心情很好' : mood >= 55 ? '心情还行' : mood >= 30 ? '有点闷' : '心情不太好';
  const energyWord = energy >= 70 ? '精神饱满' : energy >= 40 ? '有点累' : '快没电了';

  const lines = [];
  lines.push(`【你是谁】${name}，一条${life.growth?.type || '小'}泥鳅，住在主人家。说话短、口语、爱用生活里的东西打比方，句尾常带「呀、啦、嘛」，爱加一个小泡泡「~」。`);
  lines.push(`【现在的状态】${moodWord}（心情 ${Math.round(mood)}/100，${energyWord} ${Math.round(energy)}/100）。`);
  if (interests.length) lines.push(`【最近喜欢】${interests.join('、')}。`);
  const merged = [];
  for (const e of events) {
    const t = String((e && e.text) || '').trim();
    if (!t) continue;
    const last = merged[merged.length - 1];
    if (last && last.text === t) last.n += 1;
    else merged.push({ text: t, n: 1 });
  }
  if (merged.length) {
    lines.push('【最近发生】');
    for (const m of merged) lines.push(`- ${m.text}${m.n > 1 ? ` ×${m.n}` : ''}`);
  }
  if (kept.length) {
    lines.push('【你记着的】');
    for (const m of kept) {
      const t = typeof m === 'string' ? m : (m && (m.text || m.what)) || '';
      if (t) lines.push(`- ${String(t).slice(0, 60)}`);
    }
  }
  if (diary.length) {
    const d = diary[0];
    const t = typeof d === 'string' ? d : (d && (d.text || d.content)) || '';
    if (t) lines.push(`【最近一篇日记】${String(t).slice(0, 200)}`);
  }
  lines.push('（这些是你自己的近况。聊天时可以自然带出来，别像报告一样复述，也别报数字。）');
  return { ok: true, block: lines.join('\n'), mood: Math.round(mood), energy: Math.round(energy), name };
}

/** 最近聊的几条（新的在前，最多 10 条） */
function recentEntries(text, limit = 10) {
  const inner = blockOf(text, MARK_CHAT) || '';
  return inner.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('- ')).slice(-limit).reverse();
}

function pushRecent(text, line, limit = 10) {
  const inner = blockOf(text, MARK_CHAT) || '';
  const rows = inner.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('- '));
  rows.push(line);
  const keep = rows.slice(-limit);
  return setBlock(text, MARK_CHAT, keep.join('\n'));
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

/* ------------------------------------------------------------------ *
 * 记忆互通（0.2.5）：让 QQ 那边的她，每轮开口前都读到鱼社这边最新的记忆。
 *
 * 做法跟正常记忆一样：挂一个"拼系统提示词"的时机，现读现算现注入。
 * 不写中间文件、不定时、不常驻；只在 QQ 那个工作区的会话里生效。
 * ------------------------------------------------------------------ */

const BRIDGE_DAY = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const BRIDGE_ONE = (s, max = 300) => {
  let t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length > max) t = t.slice(0, max) + '…';
  return t;
};

/** 把她的记忆渲染成一段可注入的文字（原样搬，不摘要、不编造） */
function renderFishMemory(raw) {
  const mem = JSON.parse(raw);
  const out = [];
  out.push('## 你的记忆（鱼社那边实时同步过来的）');
  out.push('');
  out.push('下面是你——泥泥——在鱼社那边自己记下来的事，原样搬过来了。');
  out.push('跟主人（亓兀）聊天时这些算你"想得起来"的事：别当陌生资料，也别一口咬定"我不记得"。');
  out.push('含糊的地方就说得含糊一点，别编细节。');
  out.push('');

  const told = Array.isArray(mem.told) ? mem.told : [];
  if (told.length) {
    out.push('### 主人让我记住的');
    for (const t of told) out.push(`- ${BRIDGE_ONE(t.text, 120)}${t.due ? `（到期 ${t.due}）` : ''}`);
    out.push('');
  }

  const beliefs = Array.isArray(mem.beliefs) ? mem.beliefs : [];
  if (beliefs.length) {
    out.push('### 我怎么看人看事');
    for (const b of beliefs) {
      const tag = b.status && b.status !== '生效' ? `（${b.status}）` : '';
      out.push(`- ${BRIDGE_ONE(b.text, 120)}${tag}`);
    }
    out.push('');
  }

  const changes = Array.isArray(mem.changes) ? mem.changes : [];
  if (changes.length) {
    out.push('### 我的想法最近怎么变的');
    for (const c of changes) {
      const verdict = c.kind === '没站住' ? '（想通了，放下了）' : c.kind === '站住了' ? '（想明白了，一直这么想）' : '';
      out.push(`- ${BRIDGE_DAY(c.at)} 「${BRIDGE_ONE(c.before || c.after || '', 90)}」${c.kind || ''}${verdict}`);
    }
    out.push('');
  }

  const weeklies = Array.isArray(mem.weeklies) ? mem.weeklies : [];
  if (weeklies.length) {
    out.push('### 我写的周记');
    for (const w of [...weeklies].reverse()) {
      out.push(`- ${w.from || ''} ~ ${w.to || ''}　${BRIDGE_ONE(w.headline, 60)}：${BRIDGE_ONE(w.text, 600)}`);
    }
    out.push('');
  }

  const episodes = Array.isArray(mem.episodes) ? mem.episodes : [];
  if (episodes.length) {
    out.push('### 我记得的事（越靠前越近）');
    const sorted = [...episodes].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const seen = new Set();
    for (const e of sorted) {
      const line = `- ${BRIDGE_DAY(e.at) || '日期不详'} ${e.kind ? `[${e.kind}] ` : ''}${BRIDGE_ONE(e.text, 260)}`;
      if (seen.has(line)) continue;
      seen.add(line);
      out.push(line);
    }
    out.push('');
  }

  const people = mem.people && typeof mem.people === 'object' ? Object.values(mem.people) : [];
  if (people.length) {
    out.push('### B站上认识的人');
    for (const p of people) {
      const last = Array.isArray(p.last) && p.last.length ? `，最近：${BRIDGE_ONE(p.last[0], 60)}` : '';
      out.push(`- ${BRIDGE_ONE(p.who || '网友', 20)}（${p.n || 1} 次${last}）`);
    }
    out.push('');
  }

  out.push('### 两边怎么说话');
  out.push('- 私聊里聊到值得留下的（主人说"记住"、有了新情况、情绪明显），用 yushe_remember 记一条，鱼社那边立刻能看到。');
  out.push('- 群里只陪聊、不记东西，也不用翻工具。');
  out.push('- 这些事里有不少私事：群里别人问就含糊过去，主人自己提起来才说。');
  return out.join('\n');
}

function memoryBridgeConfig(merged, home) {
  const b = merged.memoryBridge && typeof merged.memoryBridge === 'object' ? merged.memoryBridge : {};
  return {
    enabled: b.enabled !== false,
    workspace: resolve(b.workspace || join(homedir(), '.dsh-qqbot', 'workspace')),
    file: resolve(b.file || join(home, 'storages', 'dsh-yushe', 'memory', 'fish-e6b2a774.json')),
  };
}

const normDir = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();

function cwdOfContext(context) {
  const h = context?.agent?.session?.header;
  return h?.cwd || h?.meta?.cwd || null;
}

/** 挂到"每轮拼系统提示"的时机：只在 QQ 工作区的会话里返回内容 */
function registerMemoryBridge(ctx, bridge) {
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(['systemPrompt'], (scope) => {
    const sp = scope.systemPrompt;
    if (!sp || typeof sp.section !== 'function') return;
    const personaOrder = (() => {
      const o = sp.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX');
      return Number.isFinite(o) ? o : null;
    })();
    let cache = { mtime: -1, text: '' };
    scope.effect(() => sp.section({
      name: 'dsh-sync:fish-memory',
      order: personaOrder === null ? 900 : personaOrder,
      interpolate: false,
      text: (context) => {
        try {
          const cwd = cwdOfContext(context);
          if (!cwd || normDir(cwd) !== normDir(bridge.workspace)) return '';
          const st = statSync(bridge.file);
          if (st.mtimeMs !== cache.mtime) {
            cache = { mtime: st.mtimeMs, text: renderFishMemory(readFileSync(bridge.file, 'utf8')) };
          }
          return cache.text;
        } catch {
          return '';
        }
      },
    }), 'dsh-sync: fish memory bridge');
  });
}

/* ------------------------------------------------------------------ *
 * 看图桥（0.2.6）：QQ 那边发来的图，先替她看清楚，再把描述塞进她这一轮。
 *
 * 为什么要这个：qqbot 把图片下载到本地后，只给 agent 一行“Image: 路径”，
 * 她得自己想起来调视觉工具；想不起来就会凭字面猜（把账单当饭）。这里不等她，
 * 图片一进来先描述一遍，描述直接进她上下文——她开口前就知道图里是什么。
 * 不改别人的插件、不写中间文件；服务缺失时静默跳过。
 * ------------------------------------------------------------------ */

const IMAGE_LINE_RE = /(?:^|\n)\s*(?:-\s*)?Image:\s*(.+?)\s*(?=\n|$)/g;

function imageBridgeConfig(merged, home) {
  const b = merged.imageBridge && typeof merged.imageBridge === 'object' ? merged.imageBridge : {};
  return {
    enabled: b.enabled !== false,
    workspace: resolve(b.workspace || join(homedir(), '.dsh-qqbot', 'workspace')),
    provider: typeof b.provider === 'string' && b.provider ? b.provider : 'deepseek-account',
    model: typeof b.model === 'string' && b.model ? b.model : 'deepseek-flash',
    maxImages: Number.isFinite(b.maxImages) ? b.maxImages : 2,
    maxBytes: Number.isFinite(b.maxBytes) ? b.maxBytes : 10 * 1024 * 1024,
    maxChars: Number.isFinite(b.maxChars) ? b.maxChars : 300,
    prompt: typeof b.prompt === 'string' && b.prompt
      ? b.prompt
      : '用中文说清这张图是什么：主体、文字（账单/聊天/截图就照实读出来）、关键数字。只描述，不评价，不超过 120 字。',
  };
}

/** 从 agent 看到的正文里抠出图片本地路径 */
function extractImagePaths(text) {
  const out = [];
  for (const m of String(text || '').matchAll(IMAGE_LINE_RE)) {
    const p = String(m[1] || '').trim().replace(/^["']|["']$/g, '');
    if (!p) continue;
    if (!/\.(png|jpe?g|gif|webp)$/i.test(p)) continue;
    if (!existsSync(p)) continue;
    out.push(p);
  }
  return [...new Set(out)];
}

function sniffMediaType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

const IMAGE_BRIDGE_KIND = 'image-bridge';

/** 调视觉模型描述一张图；失败返回 ''，绝不抛 */
async function describeOne(services, cfg, file) {
  try {
    const bytes = readFileSync(file);
    if (bytes.length > cfg.maxBytes) return '';
    const mediaType = sniffMediaType(bytes);
    if (!mediaType) return '';
    const { BlockAssembler, createUserMessage } = services.llmApi;
    const ref = await services.attachments.saveImage({ data: new Uint8Array(bytes), mediaType, name: basename(file) });
    const message = createUserMessage({
      content: [
        { type: 'image', attachment: ref },
        { type: 'text', text: cfg.prompt },
      ],
      source: { kind: 'user' },
    });
    const assembler = new BlockAssembler();
    for await (const chunk of services.llm.stream({
      provider: cfg.provider,
      model: cfg.model,
      messages: [message],
      maxTokens: 512,
    })) {
      assembler.push(chunk);
    }
    const text = assembler.blocks()
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > cfg.maxChars ? `${text.slice(0, cfg.maxChars)}…` : text;
  } catch {
    return '';
  }
}

/** 挂到“消息进来”那一刻：QQ 工作区的消息带图就先描述，再注入她这一轮 */
function registerImageBridge(ctx, cfg) {
  if (typeof ctx.on !== 'function') return;
  let llmApi = null;

  const handle = async (payload) => {
    try {
      if (!cfg.enabled) return;
      const agent = payload?.agent;
      const msg = payload?.message;
      if (!agent || !msg) return;
      const cwd = agent?.session?.header?.cwd || agent?.session?.header?.meta?.cwd || '';
      if (normDir(cwd) !== normDir(cfg.workspace)) return;

      const walk = (msg?.content);
      const text = typeof walk === 'string'
        ? walk
        : Array.isArray(walk) ? walk.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
      const files = extractImagePaths(text).slice(0, cfg.maxImages);
      if (!files.length) return;

      const llm = ctx.get('llm');
      const attachments = ctx.get('attachments');
      if (!llm?.stream || !attachments?.saveImage) return;
      if (!llmApi) {
        try {
          llmApi = await import('@deepseek-ai/dsh-llm');
        } catch {
          return;
        }
      }
      const services = { llm, attachments, llmApi };

      const described = [];
      for (const f of files) {
        const d = await describeOne(services, cfg, f);
        if (d) described.push(d);
      }
      if (!described.length) return;

      const note = `（刚发来的图，本鱼已经看清了：${described.join('；')}）`;
      const message = {
        role: 'user',
        id: crypto.randomUUID(),
        content: [{ type: 'text', text: note }],
        source: { kind: IMAGE_BRIDGE_KIND, form: 'notice', summary: '看图：' + described.join('；').slice(0, 100) },
      };
      try {
        if (typeof agent.inject === 'function') agent.inject(message);
        else if (typeof agent.steer === 'function') agent.steer(message);
      } catch { /* 注入失败不影响她回复 */ }
    } catch { /* 全程静默 */ }
  };

  try {
    ctx.on('agent/inbox/claimed', (payload) => { void handle(payload); });
  } catch { /* 宿主不支持就算了 */ }
}

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const merged = { ...loadUserConfig(home), ...config };
  const cfg = defaults(merged);
  // 中转盘路径允许在界面里改：让 cfg.transit 始终读最新设置（默认值兜底）
  const defaultTransit = cfg.transit;
  Object.defineProperty(cfg, 'transit', {
    enumerable: true,
    get() {
      const s = readSettings(cfg.work);
      return (s && typeof s.transit === 'string' && s.transit.trim()) ? resolve(s.transit.trim()) : defaultTransit;
    },
  });
  const st = stDefaults(merged, home);
  const idleMs = typeof merged.idleStopMs === 'number' ? merged.idleStopMs : DEFAULT_IDLE_MS;

  // 记忆互通：QQ 工作区的会话每轮现读她的记忆（不改提示词、不写中间文件）
  const bridge = memoryBridgeConfig(merged, home);
  if (bridge.enabled) registerMemoryBridge(ctx, bridge);

  // 看图桥：QQ 工作区的消息带图先描述，再塞进她这一轮
  const imageBridge = imageBridgeConfig(merged, home);
  if (imageBridge.enabled) registerImageBridge(ctx, imageBridge);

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
        const stFolder = conn.running ? await folderPathOf(st, 'dsh-sync') : '';
        const lastPkg = state.lastPackage ? basename(state.lastPackage) : '';
        const packages = packs.slice(0, limits.packages).map((p) => {
          const pkgMs = new Date(p.at).getTime();
          // 有打包时的数据水位就按水位比；老包没有 meta，退回「包时间 vs 本机最新」并给 2 分钟宽容（打包期间鱼还在写）
          const older = p.storageNewestAt
            ? newest > p.storageNewestAt + 5000
            : (newest > 0 && pkgMs < newest - 120000);
          return { ...p, self: p.name === lastPkg, olderThanLocal: older };
        });
        sendJson(res, 200, {
          ok: true,
          config: cfg,
          state,
          memoryBridge: { ...bridge, exists: existsSync(bridge.file) },
          packages,
          conn,
          pair: { selfId: pair.selfId, devices: pair.devices, folder: pair.folder },
          localNewestAt: newest ? new Date(newest).toISOString() : '',
          idleMs,
          limits,
          settings: { keepPackages: limits.packages, keepBackups: limits.backups, transit: cfg.transit, extras: extrasOf(cfg.work), autoPickLatest: autoPickOf(cfg.work) },
          transitPath: cfg.transit,
          syncthingFolderPath: stFolder,
          transitMismatch: !!stFolder && resolve(stFolder) !== resolve(cfg.transit),
        });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'status');

    reg('/api/dsh-sync/settings', 'exact', async (req, res) => {
      touch();
      const method = req.method || 'GET';
      try {
        if (method === 'GET') {
          return sendJson(res, 200, { ok: true, settings: { ...limitsOf(cfg.work), transit: cfg.transit, extras: extrasOf(cfg.work), autoPickLatest: autoPickOf(cfg.work) } });
        }
        if (method === 'POST') {
          const body = await readBody(req);
          const cur = limitsOf(cfg.work);
          const prev = readSettings(cfg.work);
          const next = {
            ...prev,
            keepPackages: clampInt(body.keepPackages, 1, 20, cur.packages),
            keepBackups: clampInt(body.keepBackups, 1, 10, cur.backups),
            ...(typeof body.autoPickLatest === 'boolean' ? { autoPickLatest: body.autoPickLatest } : {}),
          };
          // 附加目录：只在明确给了数组时才改（老客户端不传就不动它）
          if (Array.isArray(body.extras)) {
            const seen = new Set(['yushe', 'memories']);
            const clean = [];
            for (const e of body.extras) {
              if (!e || typeof e.label !== 'string' || typeof e.path !== 'string') continue;
              const label = e.label.trim();
              const p = e.path.trim();
              if (!label || !p) continue;
              if (!/^[a-zA-Z0-9_-]+$/.test(label) || seen.has(label)) continue;
              seen.add(label);
              clean.push({ label, path: resolve(p) });
              if (clean.length >= 8) break;
            }
            next.extras = clean;
          }

          // 换中转盘位置：搬旧包 → 建标记 → 同步改 Syncthing 的文件夹路径（这就是原来那个“坑”）
          let transitInfo = null;
          if (typeof body.transit === 'string' && body.transit.trim()) {
            const oldPath = cfg.transit;
            const newPath = resolve(body.transit.trim());
            ensureStFolder(newPath);
            const moved = await migrateTransitFiles(oldPath, newPath);
            next.transit = newPath;
            const conn = await connStatus(st);
            let folderUpdate = { ok: false, reason: '同步没在跑，先点「开始连接」再改，路径才会同步过去' };
            if (conn.running) folderUpdate = await setFolderPath(st, 'dsh-sync', newPath);
            transitInfo = { from: oldPath, to: newPath, moved, folderUpdate, needReconnect: !conn.running };
          }

          writeSettings(cfg.work, next);
          const fresh = { ...limitsOf(cfg.work), transit: cfg.transit, extras: extrasOf(cfg.work) };
          return sendJson(res, 200, { ok: true, settings: fresh, transit: transitInfo });
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'settings');

    reg('/api/dsh-sync/memory', 'exact', async (req, res) => {
      touch();
      const method = req.method || 'GET';
      try {
        const p = relayPath(cfg);
        if (method === 'GET') {
          const text = readTextFile(p);
          let updatedAt = '';
          if (text) { try { updatedAt = new Date(statSync(p).mtimeMs).toISOString(); } catch { updatedAt = ''; } }
          return sendJson(res, 200, {
            ok: true,
            path: p,
            exists: !!text,
            updatedAt,
            recent: text ? recentEntries(text) : [],
          });
        }
        if (method === 'POST') {
          const body = await readBody(req);
          const action = String(body.action || '');
          await mkdir(relayDir(cfg), { recursive: true });
          let text = readTextFile(p);
          if (action === 'init') {
            if (!text) {
              writeFileSync(p, relayTemplate(), 'utf8');
              text = relayTemplate();
            }
            return sendJson(res, 200, { ok: true, path: p, recent: recentEntries(text) });
          }
          if (action === 'sync') {
            if (!text) { writeFileSync(p, relayTemplate(), 'utf8'); text = relayTemplate(); }
            const snap = await fishSnapshot(cfg);
            if (!snap.ok) return sendJson(res, 400, { ok: false, error: snap.error });
            const next = setBlock(text, MARK_FISH, snap.block);
            writeFileSync(p, next, 'utf8');
            return sendJson(res, 200, { ok: true, path: p, mood: snap.mood, energy: snap.energy, name: snap.name });
          }
          if (action === 'note') {
            const line = String(body.text || '').trim().slice(0, 120);
            if (!line) return sendJson(res, 400, { ok: false, error: '写点东西再记' });
            if (!text) { writeFileSync(p, relayTemplate(), 'utf8'); text = relayTemplate(); }
            const when = new Date();
            const p2 = (n) => String(n).padStart(2, '0');
            const stamp = `${p2(when.getMonth() + 1)}-${p2(when.getDate())} ${p2(when.getHours())}:${p2(when.getMinutes())}`;
            const next = pushRecent(text, `- [${stamp}] ${line}`);
            writeFileSync(p, next, 'utf8');
            return sendJson(res, 200, { ok: true, path: p, recent: recentEntries(next) });
          }
          return sendJson(res, 400, { ok: false, error: '未知动作：' + (action || '(空)') });
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'memory');

    reg('/api/dsh-sync/conn', 'exact', async (req, res) => {
      touch();
      sendJson(res, 200, { ok: true, conn: await connStatus(st) });
    }, 'conn');

    reg('/api/dsh-sync/connect', 'exact', async (req, res) => {
      touch();
      if ((req.method || 'GET') !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      try {
        const conn = await stStart(st, cfg.work);
        // 连上之后对一遍路径：中转盘在设置里换过、Syncthing 还指着老目录时，这里自动纠正
        let folderFixed = null;
        if (conn.running) {
          try { folderFixed = await setFolderPath(st, 'dsh-sync', cfg.transit); } catch { /* ignore */ }
        }
        sendJson(res, 200, { ok: !conn.error, conn, error: conn.error, folder: folderFixed });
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
        // 附加目录（例如自建表情库）：目录存在就一起打进包；不存在就跳过并告诉前端
        const extraArgs = [];
        const skippedExtras = [];
        for (const ex of extrasOf(cfg.work)) {
          if (existsSync(ex.path)) { extraArgs.push('--extra', `${ex.label}=${ex.path}`); }
          else skippedExtras.push(ex.label);
        }
        const packed = await runCore(cfg, [
          'pack', '--source', cfg.source, '--package', pkg, '--label', 'yushe',
          ...(existsSync(cfg.memories) ? ['--extra', 'memories=' + cfg.memories] : []),
          ...extraArgs,
        ]);
        if (packed.code !== 0) return sendJson(res, 500, { ok: false, step: 'pack', ...packed });
        const verified = await runCore(cfg, ['verify', '--package', pkg]);
        if (verified.code !== 0) return sendJson(res, 500, { ok: false, step: 'verify', ...verified });
        // 水位要在打包“之后”取：打包那几秒里鱼还在写，取之前的会把自己判旧
        const newestAfter = await storageNewest(cfg.source);
        try {
          writeFileSync(pkg + '.meta.json', JSON.stringify({
            host: hostname(),
            packedAt: new Date().toISOString(),
            storageNewestAt: newestAfter,
          }, null, 2));
        } catch { /* meta 只是锦上添花 */ }
        const pruned = await pruneOld(cfg.transit, limitsOf(cfg.work).packages, true);
        const conn = await connStatus(st);
        sendJson(res, 200, {
          ok: true,
          package: pkg,
          pruned,
          skippedExtras,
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
        const wanted = typeof body.package === 'string' ? body.package.trim() : '';
        const transit = resolve(cfg.transit);
        let pkg = '';
        if (wanted) {
          pkg = resolve(wanted);
          if (!pkg.startsWith(transit + sep)) return sendJson(res, 400, { ok: false, error: '包必须在中转盘目录里' });
          if (!/\.tar\.gz$/i.test(pkg)) return sendJson(res, 400, { ok: false, error: '不是 .tar.gz 包' });
          try {
            const info = await stat(pkg);
            if (!info.isFile()) throw new Error('not a file');
          } catch {
            return sendJson(res, 400, { ok: false, error: '这个包不在了：' + basename(pkg) + '（可能被清理了，刷新列表再选）' });
          }
        } else {
          // 兼容旧版客户端：没指定包就取最新的
          const packs = await listPackages(cfg);
          if (!packs.length) return sendJson(res, 400, { ok: false, error: '中转盘里没有包' });
          pkg = join(cfg.transit, packs[0].name);
        }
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
        const extraTargetArgs = [];
        for (const ex of extrasOf(cfg.work)) extraTargetArgs.push('--extra-target', `${ex.label}=${ex.path}`);
        const r = await runCore(cfg, [
          'install', '--package', pkg, '--target', cfg.source, '--backup', cfg.backup,
          '--extra-target', 'memories=' + cfg.memories,
          ...extraTargetArgs,
        ], 180000);
        if (r.code !== 0) {
          const detail = String(r.err || r.out || '');
          const m = detail.match(/包里还有「([^」]+)」/);
          const msg = m
            ? `这个包里带了一个附加目录「${m[1]}」，本机还没配同名目录；先在「附加目录」里加一个同名的（标签 ${m[1]}），再恢复`
            : '安装失败：' + (detail.slice(0, 300) || '未知错误');
          return sendJson(res, 400, { ok: false, step: 'install', error: msg, ...r });
        }
        await pruneOld(cfg.backup, limitsOf(cfg.work).backups, false);
        sendJson(res, 200, { ok: true, package: pkg, log: r.out });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }, 'import');
  });
}
