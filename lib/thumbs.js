// รูปย่อ WebP ของรูปที่อัปโหลดจากหลังบ้าน (เดิมเว็บส่งรูปขนาดเต็มที่ครูอัปโหลด 300–500 KB ทุกจุด แม้แสดงเล็กแค่การ์ดข่าว)
// /uploads/w/<กว้าง>/<ชื่อไฟล์>.webp — สร้างครั้งแรกที่มีคนเปิดดู แล้วเก็บไว้ใน uploads/w (ลบทิ้งได้ ระบบสร้างใหม่เอง)
// ใช้ sharp (optionalDependencies) — ถ้าโฮสต์ติดตั้งไม่ได้ เว็บยังทำงานเหมือนเดิม: ไม่มี srcset ใช้รูปเต็มตามเดิม
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from './db.js';

let sharp = null;
try {
  sharp = (await import('sharp')).default;
  sharp.cache(false);
  sharp.concurrency(1); // โฮสต์ร่วม: ใช้ CPU ทีละแกน
} catch {
  console.warn('ไม่พบ sharp — รูปที่อัปโหลดจะแสดงขนาดเต็มตามเดิม (รัน npm install เพื่อเปิดรูปย่อ)');
}

export const THUMB_WIDTHS = [400, 800, 1200, 1920];
export const THUMB_DIR = path.join(UPLOAD_DIR, 'w');
export const thumbsOn = () => !!sharp;
const SOURCE = /^[a-f0-9]{32}\.(jpg|png|webp)$/; // GIF ข้าม (อาจเป็นภาพเคลื่อนไหว)

// srcset ของรูปที่อัปโหลด ('<hash>.jpg' หรือ '/uploads/<hash>.jpg') — ไม่ใช่รูปที่อัปโหลด หรือไม่มี sharp = ''
export function uploadSrcset(image) {
  if (!sharp) return '';
  let name = String(image || '');
  if (name.startsWith('/uploads/')) name = name.slice(9);
  if (!SOURCE.test(name)) return '';
  return THUMB_WIDTHS.map((w) => `/uploads/w/${w}/${name}.webp ${w}w`).join(', ');
}

const pending = new Map();
function makeThumb(src, out, w) {
  if (!pending.has(out)) {
    const tmp = `${out}.part-${process.pid}`;
    const job = fs.promises.mkdir(path.dirname(out), { recursive: true })
      .then(() => sharp(src, { failOn: 'none' }).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 75 }).toFile(tmp))
      .then(() => fs.promises.rename(tmp, out))
      .catch((e) => { fs.rm(tmp, { force: true }, () => {}); throw e; })
      .finally(() => pending.delete(out));
    pending.set(out, job);
  }
  return pending.get(out);
}

const LONG = 'public, max-age=31536000, immutable'; // ชื่อไฟล์สุ่มไม่ซ้ำ รูปเดิมไม่มีวันเปลี่ยน
// app.get('/uploads/w/:w/:file', thumbRoute)
export async function thumbRoute(req, res, next) {
  const w = Number(req.params.w), m = String(req.params.file).match(/^([a-f0-9]{32}\.(?:jpg|png|webp))\.webp$/);
  if (!THUMB_WIDTHS.includes(w) || !m) return res.status(404).end();
  const src = path.join(UPLOAD_DIR, m[1]), out = path.join(THUMB_DIR, String(w), `${m[1]}.webp`);
  const send = () => res.set('Cache-Control', LONG).type('image/webp').sendFile(out, (e) => { if (e && !res.headersSent) next(e); }); // ผู้ชมปิดหน้าก่อนโหลดเสร็จ = ไม่ต้องรายงาน
  if (fs.existsSync(out)) return send();
  if (!sharp || !fs.existsSync(src)) return fs.existsSync(src) ? res.redirect(302, `/uploads/${m[1]}`) : res.status(404).end();
  try { await makeThumb(src, out, w); send(); } catch { res.redirect(302, `/uploads/${m[1]}`); } // ไฟล์เสีย — ใช้รูปเต็มแทน
}

// ลบรูปย่อทุกขนาดของรูปที่ถูกลบ
export function removeThumbs(name) {
  if (!SOURCE.test(String(name || ''))) return;
  for (const w of THUMB_WIDTHS) fs.rm(path.join(THUMB_DIR, String(w), `${name}.webp`), { force: true }, () => {});
}
