// พื้นที่บนโฮสต์ (หลังบ้าน → "พื้นที่บนโฮสต์"): สแกนขนาดโฟลเดอร์บ้านของบัญชี (โฟลเดอร์ที่มีโฟลเดอร์แอปอยู่)
// อ่านอย่างเดียว · ไม่ตามทางลัด (symlink) · ขนาดนับจากบล็อกบนดิสก์ (ตรงกับที่โควตานับ) · ทำงานเบื้องหลัง ไม่ทำให้เว็บช้า
// ผลเก็บไว้ที่ <DATA_PATH>/data/storage-scan.json — ทุกโปรเซสเห็นผลเดียวกัน
// รูปของ WordPress เดิม (WP_UPLOADS_DIR): แยกให้เห็นว่าส่วนไหนเว็บใหม่ยังใช้ และส่วนไหนไม่มีหน้าไหนอ้างถึงแล้ว
import fs from 'node:fs';
import path from 'node:path';
import { db, ROOT, DATA_DIR, UPLOAD_DIR } from './db.js';
import { WP_DIR } from './wpmedia.js';
import { WP_FILE } from './helpers.js';
import { writeZip } from './zip.js';

export const HOME = path.dirname(ROOT);
const CACHE = path.join(DATA_DIR, 'storage-scan.json');
const KEEP_DIRS = 40; // โฟลเดอร์ย่อยที่เก็บรายละเอียดต่อโฟลเดอร์ (ที่เหลือรวมเป็น "อื่น ๆ")
const TOP_FILES = 25;
const PRIVATE = new Set(['imap', 'Maildir', 'mail']); // อีเมล: แสดงแค่ขนาดรวม ไม่แสดงรายชื่อโฟลเดอร์ข้างใน
// เก็บกวาดรูปเดิม: เฉพาะรูป/เอกสาร/วิดีโอ ที่อัปโหลดก่อนย้ายเว็บ — ไฟล์ระบบของ WordPress และไฟล์ที่เพิ่งอัปโหลด
// (เจ้าหน้าที่อาจยังใช้ในเว็บเดิม) ไม่แตะ
const OLD_BEFORE = Date.parse('2026-10-01T00:00:00+07:00');
const ZIP_PART = 1024 ** 3; // ZIP ส่วนละไม่เกิน 1 GB (ดาวน์โหลด/อัปขึ้น Drive ง่าย)
const realDir = (d) => { try { return fs.realpathSync(d); } catch { return ''; } };
// โฟลเดอร์รูปเดิม (WP_UPLOADS_DIR) และสำเนาใน DATA_PATH/uploads/wp — สำเนาซ้ำลบได้เฉพาะเมื่อเว็บใช้โฟลเดอร์รูปเดิมเป็นหลัก
export const wpDirs = () => {
  const wp = process.env.WP_UPLOADS_DIR ? realDir(WP_DIR) : '';
  const copy = realDir(path.join(UPLOAD_DIR, 'wp'));
  return { wp, copy: wp && copy && copy !== wp ? copy : '' };
};

let running = null; // { startedAt, seen }
let last = null;
try { last = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { /* ยังไม่เคยสแกน */ }
export const status = () => ({ running: running ? { ...running } : null, result: last });

// ไฟล์ของ WordPress เดิมที่เนื้อหาในฐานข้อมูลอ้างถึง (รูปปก/เนื้อหา/ไฟล์แนบ ทุกตาราง) + รูปย่อที่ WordPress สร้างไว้
// → { paths, names } — นับว่า "ใช้อยู่" ถ้าเส้นทางตรง หรือชื่อไฟล์ไปปรากฏที่ใดก็ได้ในฐานข้อมูล (เผื่อลิงก์รูปแบบอื่น)
const FILE_TOKEN = /[^/"'\s<>()=?#&]+\.(?:jpe?g|png|gif|webp|pdf|docx?|xlsx?|pptx?|zip|mp4)/gi;
function wpReferenced() {
  const used = new Set();
  const names = new Set();
  const add = (p) => {
    let r = String(p || '').split(/[?#]/)[0].replace(/&amp;/g, '&');
    try { r = decodeURIComponent(r); } catch { /* ใช้ตามเดิม */ }
    if (r && !r.split('/').some((s) => s === '..' || s === '')) used.add(r);
  };
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('sessions','users','wp_media','legacy_urls')").all()) {
    const cols = db.prepare(`PRAGMA table_info("${name}")`).all().filter((c) => /TEXT|^$/i.test(c.type)).map((c) => `"${c.name}"`);
    if (!cols.length) continue;
    for (const row of db.prepare(`SELECT ${cols.join(',')} FROM "${name}"`).iterate()) {
      for (const v of Object.values(row)) {
        if (typeof v !== 'string') continue;
        for (const m of v.matchAll(FILE_TOKEN)) { let t = m[0]; try { t = decodeURIComponent(t); } catch { /* ใช้ตามเดิม */ } names.add(t.toLowerCase()); }
        if (!v.includes('wp')) continue;
        if (v.startsWith('wp/')) add(v.slice(3));
        for (const m of v.matchAll(/\/uploads\/wp\/([^"'\s<>)]+)/g)) add(m[1]);
        for (const m of v.matchAll(/wp-content\/uploads\/([^"'\s<>)]+)/g)) add(m[1]);
        for (const m of v.matchAll(/"wp\/([^"]+)"/g)) add(m[1]);
      }
    }
  }
  const sizes = db.prepare('SELECT sizes FROM wp_media WHERE file=?');
  for (const f of [...used]) {
    try { for (const [, v] of JSON.parse(sizes.get(f)?.sizes || '[]')) add(v); } catch { /* ไม่มีข้อมูลขนาด */ }
  }
  return { paths: used, names };
}
// สถานะของไฟล์ในโฟลเดอร์รูปเดิม: 'used' (เว็บใหม่ใช้) · 'unused' (ไม่มีที่ใช้ เก็บกวาดได้) · 'other' (ไม่ได้ใช้ แต่ไม่แตะ)
function classify(rel, st, refs) {
  if (refs.paths.has(rel) || refs.names.has(path.posix.basename(rel).toLowerCase())) return 'used';
  return WP_FILE.test(rel) && st.mtimeMs < OLD_BEFORE ? 'unused' : 'other';
}

// เดินทั้งต้นไม้แบบ async (ทีละโฟลเดอร์ อ่านขนาดไฟล์ในโฟลเดอร์พร้อมกันทีละชุด) → { n, s, f, c, l?, e? }
async function walk(dir, name, ctx, rel = '') {
  const node = { n: name, s: 0, f: 0, c: [] };
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { node.e = 1; return node; }
  const files = [];
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) { node.c.push({ n: e.name, s: 0, f: 0, c: [], l: await fs.promises.readlink(p).catch(() => '?') }); continue; }
    if (e.isDirectory()) {
      const child = await walk(p, e.name, ctx, rel ? `${rel}/${e.name}` : e.name);
      node.s += child.s; node.f += child.f; node.c.push(child);
    } else files.push(e.name);
  }
  for (let i = 0; i < files.length; i += 64) {
    const stats = await Promise.all(files.slice(i, i + 64).map((f) => fs.promises.lstat(path.join(dir, f)).then((st) => [f, st], () => null)));
    for (const x of stats) {
      if (!x) continue;
      const [f, st] = x;
      const bytes = st.blocks ? st.blocks * 512 : st.size;
      node.s += bytes; node.f++; ctx.seen++;
      const relPath = rel ? `${rel}/${f}` : f;
      let w;
      if (ctx.wp && (dir === ctx.wp.dir || dir.startsWith(ctx.wp.dir + path.sep))) {
        w = classify(path.relative(ctx.wp.dir, path.join(dir, f)).split(path.sep).join('/'), st, ctx.wp.refs);
        ctx.wp[w].s += bytes; ctx.wp[w].f++;
      }
      if (ctx.copy && (dir === ctx.copy.dir || dir.startsWith(ctx.copy.dir + path.sep))) {
        const twin = await fs.promises.lstat(path.join(ctx.copy.wp, path.relative(ctx.copy.dir, path.join(dir, f)))).catch(() => null);
        const k = twin?.isFile() && twin.size === st.size ? 'dup' : 'uniq';
        ctx.copy[k].s += bytes; ctx.copy[k].f++;
      }
      if (ctx.top.length < TOP_FILES || bytes > ctx.top.at(-1).s) {
        const first = relPath.split('/')[0];
        ctx.top.push({ p: PRIVATE.has(first) ? `${first}/… (ไฟล์ในกล่องอีเมล)` : relPath, s: bytes, ...(w && { w }) });
        ctx.top.sort((a, b) => b.s - a.s);
        if (ctx.top.length > TOP_FILES) ctx.top.pop();
      }
    }
  }
  // เก็บเฉพาะโฟลเดอร์ย่อยที่ใหญ่สุด — ที่เหลือรวมเป็นก้อนเดียว · โฟลเดอร์อีเมลไม่เก็บรายชื่อข้างใน
  node.c.sort((a, b) => b.s - a.s);
  if (PRIVATE.has(name) && !rel.includes('/')) node.c = [];
  if (node.c.length > KEEP_DIRS) {
    const rest = node.c.slice(KEEP_DIRS);
    node.c = node.c.slice(0, KEEP_DIRS);
    node.c.push({ n: `(อีก ${rest.length.toLocaleString('th-TH')} โฟลเดอร์)`, s: rest.reduce((a, b) => a + b.s, 0), f: rest.reduce((a, b) => a + b.f, 0), c: [], more: 1 });
  }
  node.self = node.s - node.c.reduce((a, b) => a + b.s, 0); // ไฟล์ที่อยู่ในโฟลเดอร์นี้โดยตรง
  if (ctx.seen % 5000 < 64 && running) running.seen = ctx.seen;
  return node;
}

// เริ่มสแกนเบื้องหลัง (ซ้ำระหว่างกำลังสแกน = ไม่ทำอะไร)
export function startScan() {
  if (running) return false;
  running = { startedAt: Date.now(), seen: 0 };
  (async () => {
    const dirs = wpDirs();
    const z = () => ({ s: 0, f: 0 });
    const wp = dirs.wp ? { dir: dirs.wp, refs: wpReferenced(), used: z(), unused: z(), other: z() } : null;
    const copy = dirs.copy ? { dir: dirs.copy, wp: dirs.wp, dup: z(), uniq: z() } : null;
    const ctx = { seen: 0, top: [], wp, copy };
    const tree = await walk(HOME, path.basename(HOME), ctx);
    last = {
      at: Date.now(), ms: Date.now() - running.startedAt, home: HOME, tree, top: ctx.top, files: ctx.seen,
      wp: wp && { dir: path.relative(HOME, wp.dir), used: wp.used, unused: wp.unused, other: wp.other, parts: Math.ceil(wp.unused.s / ZIP_PART) },
      copy: copy && { dir: path.relative(HOME, copy.dir), dup: copy.dup, uniq: copy.uniq },
    };
    fs.writeFileSync(CACHE, JSON.stringify(last));
  })().catch((e) => console.error('สแกนพื้นที่ไม่สำเร็จ:', e)).finally(() => { running = null; });
  return true;
}

// โหนดของโฟลเดอร์ตามเส้นทาง "a/b/c" (ภายในผลสแกน) — ไม่พบ = null
export function nodeAt(rel) {
  let node = last?.tree;
  for (const part of String(rel || '').split('/').filter(Boolean)) {
    node = node?.c.find((c) => c.n === part && !c.l && !c.more);
    if (!node) return null;
  }
  return node;
}

// คำอธิบายโฟลเดอร์/ไฟล์ที่รู้จัก → { note, level: 'keep' (ห้ามลบ) | 'ask' (ถามก่อน) | 'ok' (ลบได้) | '' }
const H = (note, level = '') => ({ note, level });
export function hint(rel) {
  const parts = String(rel).split('/').filter(Boolean);
  const name = parts.at(-1) || '';
  const top = parts.length === 1;
  const under = (...seq) => seq.every((s, i) => parts.at(-seq.length - 1 + i) === s);
  if (top) {
    if (name === 'bms-data') return H('ข้อมูลเว็บใหม่ (ฐานข้อมูล รูปที่อัปโหลด)', 'keep');
    if (name === 'bms-web') return H('โค้ดเว็บที่ใช้อยู่', 'keep');
    if (/^bms-web-prev(-\d+)?$/.test(name)) return H('โค้ดรุ่นเก่า — ระบบอัปเดตลบรุ่นที่เกินให้เอง (ห้ามลบด้วย File Manager)', 'keep');
    if (name === 'bms-web-next') return H('รุ่นใหม่ที่เตรียมไว้ — ห้ามลบด้วย File Manager (มีทางลัด node_modules)', 'ask');
    if (name === 'domains') return H('ไฟล์เว็บไซต์ทุกโดเมน (public_html ตัวจริงอยู่ในนี้)');
    if (PRIVATE.has(name)) return H('อีเมลของโรงเรียน — ให้เจ้าของลบอีเมลเก่าผ่านเว็บเมล ห้ามลบโฟลเดอร์', 'ask');
    if (/^(user_|admin_)?backups$/.test(name)) return H('ไฟล์สำรองของ DirectAdmin — ส่งภาพรายชื่อไฟล์มาให้ดูก่อนลบ', 'ask');
    if (/^\.?trash$/i.test(name)) return H('ถังขยะของ File Manager — ล้างได้', 'ok');
    if (name === 'nodevenv') return H('Node.js และแพ็กเกจที่เว็บใช้', 'keep');
    if (name === '.npm') return H('แคชดาวน์โหลดของ npm — ลบได้', 'ok');
    if (name === '.cache' || name === 'tmp') return H('ไฟล์ชั่วคราว — ลบได้', 'ok');
    if (name === 'old-root-backup') return H('หน้าแรกเดิมก่อนย้ายเว็บ — ลบได้หลังสำรอง', 'ok');
    if (name === '.cagefs' || name === '.cl.selector') return H('ระบบของโฮสต์', 'keep');
    if (/\.zip$/i.test(name)) return H('ไฟล์ ZIP (เช่น ที่ใช้อัปเดตเว็บ) — ลบได้ถ้าแตกแล้ว', 'ok');
  }
  if (name === 'public_html' && parts.length === 3) return H('ไฟล์ของเว็บไซต์โดเมนนี้');
  if (name === 'logs' && parts[0] === 'domains') return H('log ของเว็บเซิร์ฟเวอร์ — ไฟล์เก่า (.tar.gz) ลบได้', 'ask');
  if (under('public_html', 'bs')) return H('WordPress เดิม (นัดลบ 20 ม.ค. 2570) — รูปใน wp-content/uploads เว็บใหม่ยังใช้', 'ask');
  if (parts.at(-2) === 'public_html' && ['room-booking', 'e-borrow', 'booking-master-old', 'img', 'personal'].includes(name)) return H('ระบบเดิมที่ยังใช้งาน', 'keep');
  if (under('public_html', 'old')) return H('ทางลัดของ old.bms.ac.th — ห้ามลบด้วย File Manager', 'keep');
  if (parts.at(-2) === 'wp-content') {
    if (name === 'uploads') return H('รูปของเว็บเดิม — เว็บใหม่ยังใช้', 'keep');
    if (['cache', 'upgrade', 'et-cache', 'litespeed', 'wflogs', 'upgrade-temp-backup'].includes(name)) return H('แคช/ไฟล์ชั่วคราวของ WordPress — ลบได้', 'ok');
    if (/^(ai1wm-backups|updraft|backups-dup-.*|backup-db|backups|backwpup-.*)$/.test(name)) return H('ไฟล์สำรองของปลั๊กอิน WordPress — ถามก่อนลบ', 'ask');
    if (name === 'plugins' || name === 'themes') return H('โปรแกรมของ WordPress เดิม (ลบพร้อม WordPress)');
  }
  if (/\.(zip|tar|tar\.gz|tgz|gz|sql|bak|wpress)$/i.test(name)) return H('ไฟล์สำรอง/ไฟล์บีบอัด — ตรวจก่อนว่ายังต้องใช้ไหม', 'ask');
  return H('');
}

// ---------- เก็บกวาดพื้นที่ (ผู้ดูแลระบบกดเอง) ----------
// ไล่ทุกไฟล์ปกติในโฟลเดอร์ (ไม่ตามทางลัด) → cb(rel, stat, full)
async function eachFile(dir, cb, rel = '') {
  let entries;
  try { entries = await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await eachFile(dir, cb, r);
    else if (e.isFile()) {
      const full = path.join(dir, r);
      const st = await fs.promises.lstat(full).catch(() => null);
      if (st?.isFile()) await cb(r, st, full);
    }
  }
}

// รูป/เอกสารเดิมที่เว็บใหม่ไม่ได้ใช้ (เรียงตามชื่อ — แบ่งส่วน ZIP เหมือนเดิมทุกครั้ง) → [{ rel, size, full, mtime }]
export async function unusedOld() {
  const { wp } = wpDirs();
  if (!wp) return [];
  const refs = wpReferenced();
  const out = [];
  await eachFile(wp, (rel, st, full) => { if (classify(rel, st, refs) === 'unused') out.push({ rel, size: st.size, full, mtime: st.mtime }); });
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}
export const zipParts = (list) => {
  const parts = [];
  for (const f of list) {
    const cur = parts.at(-1);
    if (!cur || (cur.bytes + f.size > ZIP_PART && cur.files.length)) parts.push({ bytes: f.size, files: [f] });
    else { cur.bytes += f.size; cur.files.push(f); }
  }
  return parts;
};
// ส่ง ZIP ส่วนที่ n (เริ่ม 1) ลงสตรีม — ไม่เขียนไฟล์ชั่วคราวบนโฮสต์
export async function writeUnusedZip(out, n) {
  const part = zipParts(await unusedOld())[n - 1];
  if (!part) throw new Error('ไม่มีไฟล์ในส่วนนี้');
  await writeZip(out, part.files.map((f) => ({ name: `ไฟล์เดิม-wordpress/${f.rel}`, file: f.full, mtime: f.mtime })));
}

let cleaning = false;
// ลบรูป/เอกสารเดิมที่เว็บใหม่ไม่ได้ใช้ (คำนวณใหม่ ณ ตอนกด) → { files, bytes, failed }
export async function deleteUnused() {
  if (cleaning) throw new Error('กำลังลบอยู่ — รอสักครู่');
  cleaning = true;
  try {
    const out = { files: 0, bytes: 0, failed: 0 };
    const { wp } = wpDirs();
    for (const f of await unusedOld()) {
      if (!f.full.startsWith(wp + path.sep)) continue;
      try { await fs.promises.unlink(f.full); out.files++; out.bytes += f.size; } catch { out.failed++; }
    }
    return out;
  } finally { cleaning = false; }
}
// ลบสำเนาใน DATA_PATH/uploads/wp ที่มีไฟล์ชื่อเดียวกันขนาดเท่ากันในโฟลเดอร์รูปเดิมแล้ว — เว็บอ่านจากโฟลเดอร์รูปเดิมก่อนอยู่แล้ว
export async function deleteDups() {
  if (cleaning) throw new Error('กำลังลบอยู่ — รอสักครู่');
  const { wp, copy } = wpDirs();
  if (!copy) throw new Error('ไม่มีสำเนาที่ซ้ำ (หรือเว็บไม่ได้ใช้โฟลเดอร์รูปเดิมเป็นหลัก)');
  cleaning = true;
  try {
    const out = { files: 0, bytes: 0, failed: 0 };
    await eachFile(copy, async (rel, st, full) => {
      const twin = await fs.promises.lstat(path.join(wp, rel)).catch(() => null);
      if (!twin?.isFile() || twin.size !== st.size) return;
      try { await fs.promises.unlink(full); out.files++; out.bytes += st.blocks ? st.blocks * 512 : st.size; } catch { out.failed++; }
    });
    return out;
  } finally { cleaning = false; }
}
