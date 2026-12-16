// อัปเดตเว็บจาก GitHub ผ่านหลังบ้าน (เมนู "อัปเดตเว็บไซต์") — สำหรับโฮสต์ "Setup Node.js App" ที่ไม่มี SSH / Git
//
// 1) ถาม GitHub ว่า commit ล่าสุดของ branch คืออะไร (git smart-HTTP ไม่ใช้ REST API จึงไม่ติดโควตาที่ใช้ร่วมกันทั้งเครื่อง)
//    และรายการที่เปลี่ยน (Atom feed ของ commit)
// 2) ดาวน์โหลด .tar.gz ของ commit นั้น → แตกไว้ที่ <โฟลเดอร์แอป>-next (เลข commit ในไฟล์ต้องตรงกัน)
// 3) ตรวจโค้ดใหม่ก่อนใช้จริง: ไวยากรณ์ server.js · สคริปต์ตรวจของรุ่นใหม่ (โหลดทุกโมดูล ปรับโครงสร้างฐานข้อมูล
//    "สำเนา" และคอมไพล์เทมเพลต) — ข้อมูลจริงไม่ถูกแตะ
// 4) สลับชื่อโฟลเดอร์: <แอป> → <แอป>-prev (รุ่นก่อนหน้าเดิมเลื่อนเป็น -prev-N) · <แอป>-next → <แอป> แล้วเริ่มระบบใหม่
// ข้อมูลเว็บ (DATA_PATH) อยู่นอกโฟลเดอร์แอป · รุ่นใหม่ใช้แพ็กเกจต่างจากเดิม = เตรียมไฟล์ไว้ แล้วให้ผู้ดูแลทำ 4 ขั้นเอง
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { db, ROOT, DATA_DIR } from './db.js';

export const REPO = /^[\w.-]+\/[\w.-]+$/.test(process.env.UPDATE_REPO || '') ? process.env.UPDATE_REPO : 'BoonnamW/bms.ac.th';
const BRANCH = String(process.env.UPDATE_BRANCH || '').trim(); // ว่าง = branch หลักของ repository
const PARENT = path.dirname(ROOT);
const BASE = path.basename(ROOT);
export const NEXT = path.join(PARENT, `${BASE}-next`);
export const PREV = path.join(PARENT, `${BASE}-prev`);
const LOCK = path.join(PARENT, `${BASE}-update.lock`);
const KEEP_OLD = 3; // รุ่นเก่า (-prev-N) ที่เก็บไว้เพิ่มจาก -prev
const MAX_TGZ = 50 * 1024 * 1024;
const MUST_HAVE = ['server.js', 'passenger.cjs', 'package.json', 'lib/db.js', 'routes/admin.js', 'views/admin/_head.ejs'];
const UA = { 'User-Agent': 'bms-web-updater' };

// ---------- รุ่นของโค้ด: ไฟล์ VERSION (GitHub เติมเลข commit/วันที่/หัวข้อให้ตอนสร้าง ZIP/tar — .gitattributes export-subst) ----------
export function readVersion(dir = ROOT) {
  try {
    const [sha = '', date = '', ...subject] = fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').split('\n');
    return /^[0-9a-f]{40}$/.test(sha.trim()) ? { sha: sha.trim(), date: date.trim(), subject: subject.join(' ').trim() } : null;
  } catch { return null; }
}
export const RUNNING = readVersion(); // รุ่นที่โปรเซสนี้โหลดอยู่ (ไฟล์บนดิสก์อาจเปลี่ยนระหว่างรอเริ่มระบบใหม่)

// ใช้ได้เฉพาะโฮสต์แบบ "Setup Node.js App": node_modules ในโฟลเดอร์แอปเป็นทางลัดไปยังแพ็กเกจที่ติดตั้งไว้
export function unavailable() {
  if (/^(off|0|false|no)$/i.test(String(process.env.SELF_UPDATE || '').trim())) return 'ปิดไว้ด้วยตัวแปร SELF_UPDATE';
  let link = false;
  try { link = fs.lstatSync(path.join(ROOT, 'node_modules')).isSymbolicLink(); } catch { /* ไม่มี */ }
  if (!link) return 'ใช้ได้เฉพาะบนโฮสต์ที่ติดตั้งผ่าน "Setup Node.js App" — ที่อื่นให้อัปเดตด้วย git ตามปกติ';
  try { fs.accessSync(PARENT, fs.constants.W_OK); } catch { return `ระบบเขียนไฟล์ในโฟลเดอร์ ${PARENT} ไม่ได้`; }
  return '';
}

// ---------- ถาม GitHub ----------
async function get(url, asBuffer = false) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(asBuffer ? 120000 : 15000) });
  if (!res.ok) throw new Error(`GitHub ตอบกลับ ${res.status} — ลองใหม่อีกครั้งภายหลัง`);
  if (!/^(github\.com|codeload\.github\.com)$/.test(new URL(res.url).hostname)) throw new Error('GitHub ส่งต่อไปเว็บอื่น — ยกเลิก');
  if (!asBuffer) return res.text();
  if (Number(res.headers.get('content-length') || 0) > MAX_TGZ) throw new Error('ไฟล์รุ่นใหม่ใหญ่ผิดปกติ — ยกเลิก');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_TGZ) throw new Error('ไฟล์รุ่นใหม่ใหญ่ผิดปกติ — ยกเลิก');
  return buf;
}
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// commit ล่าสุดของ branch (รายการ ref แบบเดียวกับที่ git clone ใช้)
async function remoteHead() {
  const txt = await get(`https://github.com/${REPO}.git/info/refs?service=git-upload-pack`);
  const branch = BRANCH || (txt.match(/symref=HEAD:refs\/heads\/([^\s\0]+)/) || [])[1];
  if (!branch) throw new Error('ไม่พบ branch หลักของ repository');
  const sha = (txt.match(new RegExp(`([0-9a-f]{40}) refs/heads/${escRe(branch)}(?=[\\0\\n])`)) || [])[1];
  if (!sha) throw new Error(`ไม่พบ branch ${branch} บน GitHub`);
  return { sha, branch };
}
async function recentCommits(branch) {
  const xml = await get(`https://github.com/${REPO}/commits/${branch.split('/').map(encodeURIComponent).join('/')}.atom`);
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    sha: (e.match(/Commit\/([0-9a-f]{40})/) || [])[1],
    date: (e.match(/<updated>([^<]+)/) || [])[1] || '',
    subject: unxml((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '').replace(/\s+/g, ' ').trim(),
  })).filter((c) => c.sha);
}

let cache = null;
// สถานะสำหรับหน้า "อัปเดตเว็บไซต์": รุ่นล่าสุดบน GitHub และรายการที่ใหม่กว่ารุ่นที่ใช้อยู่
export async function check(fresh = false) {
  if (!fresh && cache && Date.now() - cache.at < 60e3) return cache.info;
  const head = await remoteHead();
  const feed = await recentCommits(head.branch).catch(() => []);
  const at = feed.findIndex((c) => c.sha === RUNNING?.sha);
  const info = {
    branch: head.branch,
    latest: feed.find((c) => c.sha === head.sha) || { sha: head.sha, date: '', subject: '' },
    upToDate: RUNNING?.sha === head.sha,
    newer: at >= 0 ? feed.slice(0, at) : feed.slice(0, 10),
    more: at < 0, // รุ่นที่ใช้อยู่เก่ากว่ารายการล่าสุดที่ GitHub แสดง (หรือไม่ทราบรุ่น)
  };
  cache = { at: Date.now(), info };
  return info;
}

// รุ่นก่อนหน้าที่เก็บไว้ (ย้อนกลับได้)
export function previous() {
  if (!fs.existsSync(PREV)) return null;
  return { version: readVersion(PREV), sameDeps: sameDeps(ROOT, PREV) };
}

// ---------- แตกไฟล์ .tar (รูปแบบที่ GitHub สร้าง: ustar + pax) — เขียนเฉพาะไฟล์/โฟลเดอร์ภายใน dest ----------
function untar(buf, dest) {
  let off = 0, nextPath = null, comment = null, files = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => h.subarray(a, b).toString('utf8').replace(/\0[\s\S]*$/, '');
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0 || off + 512 + size > buf.length) throw new Error('ไฟล์รุ่นใหม่เสียหาย');
    const body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g' || type === 'x') { // pax: "ความยาว key=value\n"
      for (const line of body.toString('utf8').split('\n')) {
        const m = /^\d+ ([^=]+)=(.*)$/.exec(line);
        if (!m) continue;
        if (type === 'g' && m[1] === 'comment') comment = m[2];
        if (type === 'x' && m[1] === 'path') nextPath = m[2];
      }
      continue;
    }
    const prefix = str(345, 500);
    const full = nextPath || (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    nextPath = null;
    const rel = full.split('/').slice(1).filter(Boolean); // ตัดโฟลเดอร์บนสุด (<repo>-<commit>/)
    if (!rel.length) continue;
    if (rel.some((s) => s === '..' || s === '.' || s.includes('\0') || s.includes('\\'))) throw new Error(`ชื่อไฟล์ไม่ปลอดภัย: ${full}`);
    const target = path.join(dest, ...rel);
    if (!target.startsWith(dest + path.sep)) throw new Error(`ชื่อไฟล์ไม่ปลอดภัย: ${full}`);
    if (type === '5') fs.mkdirSync(target, { recursive: true });
    else if (type === '0' || type === '7') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const mode = parseInt(str(100, 108).trim() || '644', 8) & 0o111 ? 0o755 : 0o644;
      fs.writeFileSync(target, body, { mode });
      files++;
    } // ทางลัด / ฮาร์ดลิงก์ / อุปกรณ์: ข้าม
  }
  return { comment, files };
}

// แพ็กเกจของสองรุ่นเหมือนกันไหม (เหมือน = ใช้ node_modules ชุดเดิมได้เลย)
function sameDeps(a, b) {
  const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const deps = (dir) => { try { return JSON.stringify(JSON.parse(read(dir, 'package.json')).dependencies || {}); } catch { return ''; } };
  return deps(a) === deps(b) && read(a, 'package-lock.json') === read(b, 'package-lock.json');
}

// รันคำสั่ง node ด้วยตัวเดียวกับที่เว็บใช้ — ผ่าน = exit 0
function node(args, cwd, env = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
    let out = '';
    p.stdout.on('data', (d) => { out = (out + d).slice(-4000); });
    p.stderr.on('data', (d) => { out = (out + d).slice(-4000); });
    p.on('error', reject);
    p.on('close', (code, sig) => (code === 0 ? resolve(out)
      : reject(new Error(`ตรวจโค้ดรุ่นใหม่ไม่ผ่าน (${sig || code}): ${out.split('\n')
        .filter((l) => l.trim() && !/^\s+at\s/.test(l) && !/^Node\.js v/.test(l)).slice(-4).join(' | ').slice(0, 700)}`))));
  });
}

// ตรวจรุ่นใหม่กับสำเนาฐานข้อมูล (VACUUM INTO = ข้อมูลครบ ณ จุดเดียว) แล้วลบสำเนาทิ้ง
async function selfCheck(dir) {
  await node(['--check', path.join(dir, 'server.js')], dir);
  const script = path.join(dir, 'scripts', 'selfcheck.mjs');
  if (!fs.existsSync(script)) return;
  const tmp = path.join(DATA_DIR, `update-check-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    db.exec(`VACUUM INTO '${path.join(tmp, 'data', 'school.db').replace(/'/g, "''")}'`);
    const out = await node(['--disable-warning=ExperimentalWarning', script], dir, { DATA_PATH: tmp });
    console.log(`ตรวจรุ่นใหม่: ${out.trim().split('\n').pop()}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- สลับโฟลเดอร์ / เริ่มระบบใหม่ ----------
const oldDirs = () => fs.readdirSync(PARENT)
  .map((n) => [n, (new RegExp(`^${escRe(BASE)}-prev-(\\d+)$`).exec(n) || [])[1]])
  .filter(([, num]) => num).map(([n, num]) => ({ dir: path.join(PARENT, n), num: Number(num) }))
  .sort((a, b) => a.num - b.num);
// Passenger เริ่มแอปใหม่เมื่อไฟล์นี้เปลี่ยน (โปรเซสที่กดอัปเดตจะออกเองด้วย — คำขอถัดไปได้โค้ดใหม่)
const restartMarker = (dir) => {
  fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tmp', 'restart.txt'), new Date().toISOString());
};

function swapIn() {
  if (fs.existsSync(PREV)) fs.renameSync(PREV, path.join(PARENT, `${BASE}-prev-${(oldDirs().at(-1)?.num || 0) + 1}`));
  fs.renameSync(ROOT, PREV);
  try { fs.renameSync(NEXT, ROOT); } catch (e) { fs.renameSync(PREV, ROOT); throw e; }
  restartMarker(ROOT);
  // ลบรุ่นเก่าที่เกินจำนวน — fs.rm ไม่ตามทางลัด node_modules (แพ็กเกจที่ใช้อยู่ไม่ถูกลบ)
  for (const { dir } of oldDirs().slice(0, -KEEP_OLD)) fs.rmSync(dir, { recursive: true, force: true });
}

// กันกดซ้ำ / หลายโปรเซสทำพร้อมกัน (ล็อกค้างเกิน 15 นาที = ถือว่าหมดอายุ)
function withLock(fn) {
  return async (...args) => {
    try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 15 * 60e3) fs.rmSync(LOCK, { force: true }); } catch { /* ไม่มีล็อก */ }
    let fd;
    try { fd = fs.openSync(LOCK, 'wx'); } catch { throw new Error('กำลังอัปเดตอยู่ — รอสักครู่แล้วโหลดหน้านี้ใหม่'); }
    try { return await fn(...args); } finally { fs.closeSync(fd); fs.rmSync(LOCK, { force: true }); }
  };
}

// อัปเดตเป็นรุ่นล่าสุด → { status: 'same' | 'done' | 'deps', version, html }
// page(version) สร้างหน้าตอบกลับก่อนสลับโฟลเดอร์ — หลังสลับ โปรเซสนี้จะหาเทมเพลตเจอในโฟลเดอร์ของรุ่นใหม่แทน
export const update = withLock(async (page) => {
  const why = unavailable();
  if (why) throw new Error(why);
  const head = await remoteHead();
  if (RUNNING?.sha === head.sha) return { status: 'same', version: RUNNING };
  fs.rmSync(NEXT, { recursive: true, force: true });
  try {
    const tgz = await get(`https://github.com/${REPO}/archive/${head.sha}.tar.gz`, true);
    const { comment } = untar(zlib.gunzipSync(tgz, { maxOutputLength: 4 * MAX_TGZ }), NEXT);
    if (comment !== head.sha) throw new Error('เลข commit ในไฟล์ที่ดาวน์โหลดไม่ตรงกับ GitHub — ยกเลิก');
    for (const f of MUST_HAVE) if (!fs.existsSync(path.join(NEXT, f))) throw new Error(`รุ่นใหม่ไม่มีไฟล์ ${f} — ยกเลิก`);
    const version = readVersion(NEXT) || { sha: head.sha, date: '', subject: '' };
    fs.symlinkSync(fs.readlinkSync(path.join(ROOT, 'node_modules')), path.join(NEXT, 'node_modules'));
    if (!sameDeps(ROOT, NEXT)) return { status: 'deps', version }; // เก็บ -next ไว้ให้ทำต่อเอง
    await selfCheck(NEXT);
    const html = await page(version);
    swapIn();
    cache = null;
    console.log(`อัปเดตเว็บเป็นรุ่น ${head.sha.slice(0, 7)} แล้ว — กำลังเริ่มระบบใหม่`);
    return { status: 'done', version, html };
  } catch (e) {
    fs.rmSync(NEXT, { recursive: true, force: true });
    throw e;
  }
});

// ย้อนกลับไปรุ่นก่อนหน้า (สลับ <แอป> กับ <แอป>-prev — กดซ้ำ = กลับมารุ่นเดิม) → { version, sameDeps, html }
export const rollback = withLock(async (page) => {
  const why = unavailable();
  if (why) throw new Error(why);
  if (!fs.existsSync(path.join(PREV, 'server.js'))) throw new Error('ไม่มีรุ่นก่อนหน้าให้ย้อนกลับ');
  const version = readVersion(PREV);
  const deps = sameDeps(ROOT, PREV);
  const html = await page(version, deps);
  const tmp = path.join(PARENT, `${BASE}-swap-${Date.now()}`);
  fs.renameSync(ROOT, tmp);
  try { fs.renameSync(PREV, ROOT); } catch (e) { fs.renameSync(tmp, ROOT); throw e; }
  fs.renameSync(tmp, PREV);
  restartMarker(ROOT);
  cache = null;
  console.log(`ย้อนกลับเป็นรุ่น ${version?.sha.slice(0, 7) || 'ก่อนหน้า'} แล้ว — กำลังเริ่มระบบใหม่`);
  return { version, sameDeps: deps, html };
});
