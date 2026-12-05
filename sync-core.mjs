#!/usr/bin/env node
/**
 * DSH 双端同步 · 跨平台核心（Windows / Linux 通用）
 *
 * 与 dsh-sync.ps1 的包格式保持一致：
 *   pkg.tar.gz = manifest.json + payload/
 *   包旁 <pkg>.sha256
 *
 * 用法：
 *   node sync.mjs pack    --source <dir> --package <pkg.tar.gz> [--label x]
 *   node sync.mjs verify  --package <pkg.tar.gz>
 *   node sync.mjs install --package <pkg.tar.gz> --target <dir> [--backup <dir>]
 *   node sync.mjs rollback --epoch <n> --target <dir> --backup <dir>
 *   node sync.mjs status  [--work <dir>]
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile, rename, access } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const DEFAULT_EXCLUDE = [
  'bili_credential.json',
  '.stfolder', '.stversions', '.stignore',
  'sessions', 'node_modules',
];
const EXCLUDE_GLOBS = [/(^|\/)~\$/, /sync-conflict/i, /\.tmp$/i, /\.bak$/i];
const WORK = resolve(process.env.DSH_SYNC_WORK || join(process.cwd(), '.dsh-sync-work'));

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      out[k] = v;
    } else out._.push(a);
  }
  return out;
}

function excluded(rel) {
  const parts = rel.split(/[\\/]/);
  if (parts.some((p) => DEFAULT_EXCLUDE.includes(p))) return true;
  return EXCLUDE_GLOBS.some((re) => re.test(rel));
}

async function walk(root, dir = root, acc = []) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    const rel = relative(root, full);
    if (excluded(rel)) continue;
    if (ent.isDirectory()) await walk(root, full, acc);
    else if (ent.isFile()) acc.push({ full, rel: rel.split(sep).join('/') });
  }
  return acc;
}

function runTar(args, cwd) {
  const r = spawnSync('tar', args, { cwd, encoding: 'utf8' });
  if (r.error) throw new Error(`tar 调用失败: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`tar 退出码 ${r.status}: ${r.stderr || r.stdout}`);
}

async function readState() {
  const f = join(WORK, 'state.json');
  if (!existsSync(f)) return { version: 1, epoch: 0, lastAction: 'idle' };
  try { return JSON.parse(await readFile(f, 'utf8')); } catch { return { version: 1, epoch: 0, lastAction: 'idle' }; }
}

async function writeState(s) {
  await mkdir(WORK, { recursive: true });
  s.updatedAt = new Date().toISOString();
  await writeFile(join(WORK, 'state.json'), JSON.stringify(s, null, 2));
}

async function manifestOf(root) {
  const files = [];
  let total = 0;
  for (const f of await walk(root)) {
    const buf = await readFile(f.full);
    total += buf.length;
    files.push({ path: f.rel, size: buf.length, sha256: sha256(buf) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, totalFiles: files.length, totalBytes: total };
}

async function pack(opts) {
  const src = resolve(opts.source || '.');
  if (!existsSync(src)) throw new Error(`源目录不存在: ${src}`);
  const state = await readState();
  const epoch = Number(state.epoch || 0) + 1;
  const staging = join(WORK, `stage-${epoch}`);
  await rm(staging, { recursive: true, force: true });
  const payload = join(staging, 'payload');
  await mkdir(payload, { recursive: true });

  for (const f of await walk(src)) {
    const dest = join(payload, f.rel.split('/').join(sep));
    await mkdir(dirname(dest), { recursive: true });
    await cp(f.full, dest);
  }

  const m = await manifestOf(payload);
  const manifest = {
    version: 1, epoch, label: opts.label ? String(opts.label) : '',
    source: src, host: process.env.COMPUTERNAME || process.env.HOSTNAME || '',
    createdAt: new Date().toISOString(), format: 'tar.gz',
    totalFiles: m.totalFiles, totalBytes: m.totalBytes, files: m.files,
  };
  await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const pkg = resolve(opts.package || join(WORK, `package-${epoch}.tar.gz`));
  await mkdir(dirname(pkg), { recursive: true });
  if (existsSync(pkg)) await rm(pkg);
  runTar(['-czf', pkg, '-C', staging, '.']);
  const pkgHash = sha256(await readFile(pkg));
  await writeFile(`${pkg}.sha256`, pkgHash);
  await rm(staging, { recursive: true, force: true });

  state.epoch = epoch; state.lastAction = 'packed'; state.lastPackage = pkg;
  await writeState(state);
  console.log(`[pack] ok epoch=${epoch} files=${manifest.totalFiles} bytes=${manifest.totalBytes} sha256=${pkgHash.slice(0, 16)}`);
  return { ok: true, epoch, package: pkg, sha256: pkgHash, manifest };
}

async function verify(opts) {
  const pkg = resolve(opts.package || opts.packagePath || '');
  if (!existsSync(pkg)) throw new Error(`包不存在: ${pkg}`);
  const side = `${pkg}.sha256`;
  if (existsSync(side)) {
    const want = (await readFile(side, 'utf8')).trim();
    const got = sha256(await readFile(pkg));
    if (want && want !== got) return { ok: false, reason: 'package-sha256-mismatch', details: [`期望 ${want} 实际 ${got}`] };
  }
  const dest = join(WORK, `verify-${Date.now()}`);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  runTar(['-xzf', pkg, '-C', dest]);
  const mf = join(dest, 'manifest.json');
  if (!existsSync(mf)) { await rm(dest, { recursive: true, force: true }); return { ok: false, reason: 'manifest-missing', details: [] }; }
  const manifest = JSON.parse(await readFile(mf, 'utf8'));
  const payload = join(dest, 'payload');
  const problems = [];
  for (const f of manifest.files) {
    const p = join(payload, f.path.split('/').join(sep));
    if (!existsSync(p)) { problems.push(`缺文件: ${f.path}`); continue; }
    const buf = await readFile(p);
    if (buf.length !== f.size) problems.push(`大小不符: ${f.path}`);
    else if (sha256(buf) !== f.sha256) problems.push(`sha256 不符: ${f.path}`);
  }
  const actual = await manifestOf(payload);
  const known = new Set(manifest.files.map((f) => f.path));
  for (const a of actual.files) if (!known.has(a.path)) problems.push(`多出文件: ${a.path}`);
  const ok = problems.length === 0;
  console.log(`[verify] ${ok ? 'ok' : '失败'} epoch=${manifest.epoch} files=${manifest.totalFiles} bytes=${manifest.totalBytes}${ok ? '' : ' ' + problems.join('; ')}`);
  return { ok, reason: ok ? 'ok' : 'verify-failed', epoch: manifest.epoch, files: manifest.totalFiles, bytes: manifest.totalBytes, details: problems, extracted: dest, manifest };
}

async function install(opts) {
  const check = await verify(opts);
  if (!check.ok) throw new Error(`包校验失败: ${check.reason}`);
  const state = await readState();
  const epoch = Number(check.epoch);
  const target = resolve(opts.target || '');
  const backupRoot = resolve(opts.backup || join(WORK, 'backups'));
  await mkdir(backupRoot, { recursive: true });
  const backupPath = join(backupRoot, `epoch-${epoch}`);
  const had = existsSync(target);
  if (had && existsSync(backupPath)) await rm(backupPath, { recursive: true, force: true });
  try {
    if (had) await rename(target, backupPath);
    else await mkdir(dirname(target), { recursive: true });
    await mkdir(dirname(target), { recursive: true });
    await rename(join(check.extracted, 'payload'), target);
    await rm(check.extracted, { recursive: true, force: true });

    const after = await manifestOf(target);
    const want = new Map(check.manifest.files.map((f) => [f.path, f.sha256]));
    let bad = 0;
    for (const a of after.files) {
      if (!want.has(a.path)) { bad++; console.log(`  多出: ${a.path}`); continue; }
      if (want.get(a.path) !== a.sha256) { bad++; console.log(`  不符: ${a.path}`); }
      want.delete(a.path);
    }
    for (const missing of want.keys()) { bad++; console.log(`  缺: ${missing}`); }
    if (bad) throw new Error(`装完复核不通过（${bad} 处）`);

    const backups = (await readdir(backupRoot)).filter((n) => n.startsWith('epoch-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const old of backups.slice(3)) await rm(join(backupRoot, old), { recursive: true, force: true });

    state.epoch = epoch; state.lastAction = 'installed'; state.lastPackage = resolve(opts.package || opts.packagePath); state.lastTarget = target;
    await writeState(state);
    console.log(`[install] ok epoch=${epoch} files=${after.totalFiles} backup=${backupPath}`);
    return { ok: true, epoch, target, backup: backupPath, files: after.totalFiles };
  } catch (e) {
    console.log(`[install] 失败，回滚: ${e.message}`);
    await rm(target, { recursive: true, force: true });
    if (had && existsSync(backupPath)) await rename(backupPath, target);
    await rm(check.extracted, { recursive: true, force: true });
    throw e;
  }
}

async function rollback(opts) {
  const epoch = Number(opts.epoch || 0);
  const target = resolve(opts.target || '');
  const backupRoot = resolve(opts.backup || join(WORK, 'backups'));
  const backupPath = join(backupRoot, `epoch-${epoch}`);
  if (!existsSync(backupPath)) throw new Error(`找不到备份: ${backupPath}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const failed = `${target}.failed-${stamp}`;
  if (existsSync(target)) await rename(target, failed);
  await rename(backupPath, target);
  console.log(`[rollback] epoch=${epoch} -> ${target}（原数据留在 ${failed}）`);
  return { ok: true, restored: target, failedCopy: failed };
}

async function status() {
  const s = await readState();
  console.log(JSON.stringify(s, null, 2));
  return s;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  await mkdir(WORK, { recursive: true });
  switch (cmd) {
    case 'pack': await pack(args); break;
    case 'verify': { const r = await verify(args); if (!r.ok) process.exitCode = 1; break; }
    case 'install': await install(args); break;
    case 'rollback': await rollback(args); break;
    case 'status': await status(); break;
    default:
      console.error('用法: node sync.mjs <pack|verify|install|rollback|status> [--options]');
      process.exitCode = 2;
  }
}

main().catch((e) => { console.error(`[error] ${e.message}`); process.exitCode = 1; });
