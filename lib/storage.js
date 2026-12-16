// พื้นที่บนโฮสต์ (หลังบ้าน → "พื้นที่บนโฮสต์"): สแกนขนาดโฟลเดอร์บ้านของบัญชี (โฟลเดอร์ที่มีโฟลเดอร์แอปอยู่)
// อ่านอย่างเดียว · ไม่ตามทางลัด (symlink) · ขนาดนับจากบล็อกบนดิสก์ (ตรงกับที่โควตานับ) · ทำงานเบื้องหลัง ไม่ทำให้เว็บช้า
// ผลเก็บไว้ที่ <DATA_PATH>/data/storage-scan.json — ทุกโปรเซสเห็นผลเดียวกัน
// รูปของ WordPress เดิม (WP_UPLOADS_DIR): แยกให้เห็นว่าส่วนไหนเว็บใหม่ยังใช้ และส่วนไหนไม่มีหน้าไหนอ้างถึงแล้ว
import fs from 'node:fs';
import path from 'node:path';
import { db, ROOT, DATA_DIR } from './db.js';
import { WP_DIR } from './wpmedia.js';

export const HOME = path.dirname(ROOT);
const CACHE = path.join(DATA_DIR, 'storage-scan.json');
const KEEP_DIRS = 40; // โฟลเดอร์ย่อยที่เก็บรายละเอียดต่อโฟลเดอร์ (ที่เหลือรวมเป็น "อื่น ๆ")
const TOP_FILES = 25;
const PRIVATE = new Set(['imap', 'Maildir', 'mail']); // อีเมล: แสดงแค่ขนาดรวม ไม่แสดงรายชื่อโฟลเดอร์ข้างใน

let running = null; // { startedAt, seen }
let last = null;
try { last = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { /* ยังไม่เคยสแกน */ }
export const status = () => ({ running: running ? { ...running } : null, result: last });

// ไฟล์ของ WordPress เดิมที่เนื้อหาในฐานข้อมูลอ้างถึง (รูปปก/เนื้อหา/ไฟล์แนบ ทุกตาราง) + รูปย่อที่ WordPress สร้างไว้
function wpReferenced() {
  const used = new Set();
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
        if (typeof v !== 'string' || !v.includes('wp')) continue;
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
  return used;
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
        w = ctx.wp.refs.has(path.relative(ctx.wp.dir, path.join(dir, f)).split(path.sep).join('/')) ? 'used' : 'unused';
        ctx.wp[w].s += bytes; ctx.wp[w].f++;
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
    let wp = null;
    try {
      const dir = fs.realpathSync(WP_DIR);
      if (dir.startsWith(HOME + path.sep)) wp = { dir, refs: wpReferenced(), used: { s: 0, f: 0 }, unused: { s: 0, f: 0 } };
    } catch { /* ไม่มีโฟลเดอร์รูปเดิม */ }
    const ctx = { seen: 0, top: [], wp };
    const tree = await walk(HOME, path.basename(HOME), ctx);
    last = {
      at: Date.now(), ms: Date.now() - running.startedAt, home: HOME, tree, top: ctx.top, files: ctx.seen,
      wp: wp && { dir: path.relative(HOME, wp.dir), used: wp.used, unused: wp.unused },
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
