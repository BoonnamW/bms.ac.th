// เข้าสู่ระบบด้วยบัญชีบุคลากรกลางของเว็บโรงเรียน (โค้ดและฐานข้อมูลชุดเดียวกัน)
//   pqa /login → www /account/go/pqa (ล็อกอิน Google @bms.ac.th ถ้ายังไม่ได้เข้า) → pqa /auth/handoff?t= (รหัสใช้ครั้งเดียว 60 วินาที)
//   → เปิดเซสชันบัญชีกลางของโดเมน pqa เอง (คุกกี้ไม่แชร์ข้าม subdomain)
import { db } from './db.js';
import { sha256, safeEqual } from '../../lib/helpers.js';
import { personById, personSession, startPersonSession, endPersonSession, peekToken, dropToken, SESSION_MS } from '../../lib/accounts.js';

export const PROD = process.env.NODE_ENV === 'production';
// อีเมลผู้ดูแลระบบคนแรก (หัวหน้างานประกันคุณภาพ / รองฯ วิชาการ) — คนอื่นตั้งเพิ่มในหน้า จัดการ → ผู้ใช้
const ADMIN_EMAILS = String(process.env.PQA_ADMIN_EMAILS || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
// ที่อยู่เว็บโรงเรียน (หน้าเข้าสู่ระบบกลาง)
export const SITE = String(process.env.SITE_URL || '').trim().replace(/\/+$/, '');
const opts = (req, maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', ...(maxAge ? { maxAge } : {}) });
export const safePath = (n) => (/^\/(?![/\\])[\w\-/.?=&%]*$/.test(String(n || '')) && !String(n).startsWith('/login') && !String(n).startsWith('/auth/') ? String(n) : '/');

const grantFirstAdmin = (p) => {
  if (ADMIN_EMAILS.includes(String(p.email || '').toLowerCase())) db.prepare('INSERT OR IGNORE INTO pqa_admins (person_id) VALUES (?)').run(p.id);
};

export function parseCookies(h = '') {
  const out = {};
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ข้ามคุกกี้เสีย */ } }
  }
  return out;
}

export function loadSession(req, res, next) {
  req.cookies = parseCookies(req.headers.cookie);
  const sid = req.cookies.psid;
  const p = personSession(sid);
  if (p) {
    grantFirstAdmin(p);
    req.user = db.prepare('SELECT u.*, d.name dept FROM pqa_users u LEFT JOIN departments d ON d.id=u.dept_id WHERE u.id=?').get(p.id);
    req.csrf = sha256(`pqa-csrf:${sid}`).slice(0, 40);
    req.sid = sid;
  }
  res.locals.me = req.user || null;
  res.locals.csrf = req.csrf || '';
  next();
}

export function requireLogin(req, res, next) {
  if (req.user) return next();
  res.redirect(req.method === 'GET' ? `/login?next=${encodeURIComponent(req.originalUrl)}` : '/login');
}
export const requireAdmin = (req, res, next) => (req.user?.is_admin ? next()
  : res.status(403).render('message', { title: 'ไม่มีสิทธิ์', msg: 'หน้านี้สำหรับผู้ดูแลระบบประกันคุณภาพ (รองผู้อำนวยการฝ่ายวิชาการ / หัวหน้างานประกันคุณภาพ)' }));
export function csrfCheck(req, res, next) {
  if (req.user && safeEqual(req.body?._csrf, req.csrf)) return next();
  res.status(403).render('message', { title: 'คำขอไม่ถูกต้อง', msg: 'โทเค็นความปลอดภัยหมดอายุ กรุณากลับไปโหลดหน้าใหม่แล้วลองอีกครั้ง' });
}

// ไปเข้าสู่ระบบที่เว็บโรงเรียน แล้วกลับมาหน้าเดิม
export function authStart(req, res) {
  if (!SITE) return res.status(503).render('message', { title: 'ยังไม่ได้ตั้งค่า', msg: 'ยังไม่ได้ตั้งค่าที่อยู่เว็บโรงเรียน (SITE_URL)' });
  res.redirect(`${SITE}/account/go/pqa?to=${encodeURIComponent(safePath(req.query.next))}`);
}

export function handoff(req, res) {
  const t = String(req.query.t || '');
  const d = peekToken('go', t);
  if (!d || d.app !== 'pqa') return res.status(403).render('message', { title: 'เข้าสู่ระบบไม่สำเร็จ', msg: 'ลิงก์เข้าสู่ระบบหมดอายุ กรุณาลองใหม่อีกครั้ง', back: '/login' });
  dropToken(t);
  const p = personById(d.person_id);
  if (!p?.active) return res.status(403).render('message', { title: 'เข้าสู่ระบบไม่สำเร็จ', msg: 'บัญชีนี้ถูกปิดการใช้งาน', back: '/login' });
  grantFirstAdmin(p);
  res.cookie('psid', startPersonSession(d.person_id), opts(req, SESSION_MS));
  db.prepare('INSERT INTO pqa_audit (user_id, action, detail) VALUES (?,?,?)').run(d.person_id, 'login', '');
  res.redirect(safePath(d.to));
}

export function logout(req, res) {
  if (req.sid) endPersonSession(req.sid);
  res.clearCookie('psid', opts(req));
  res.redirect('/login?out=1');
}
export const centralLogout = () => `${SITE}/account/logout`;
