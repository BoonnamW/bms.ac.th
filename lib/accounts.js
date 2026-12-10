// บัญชีครูกลางของโรงเรียน: ครู 1 คน = บัญชี Google @โรงเรียน 1 บัญชี ใช้เข้าได้ทุกระบบ (ระบบประกันคุณภาพ ระบบนิเทศ ฯลฯ)
// แยกจากบัญชีหลังบ้านเว็บไซต์ (ตาราง users) ซึ่งยังใช้ชื่อผู้ใช้/รหัสผ่านเหมือนเดิม
// ระบบย่อยบน subdomain ขอตัวตนผ่าน SSO (/sso/authorize → /sso/token) — ดู routes/account.js
import { db } from './db.js';
import { token, sha256, safeEqual } from './helpers.js';

db.exec(`
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, sort INTEGER DEFAULT 0);
-- role: teacher ครู · dept_head หัวหน้ากลุ่มสาระฯ · deputy รองผู้อำนวยการ · director ผู้อำนวยการ · staff บุคลากรอื่น
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE, name TEXT NOT NULL, position TEXT,
  dept_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'teacher', active INTEGER NOT NULL DEFAULT 1,
  last_login TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS people_sessions (
  id TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
-- คำขอเข้าใช้: เข้าสู่ระบบด้วย Google ครั้งแรกแต่ยังไม่มีอีเมลนี้ในรายชื่อ → เลือกชื่อตัวเอง (person_id) หรือแจ้งชื่อใหม่
CREATE TABLE IF NOT EXISTS access_requests (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE NOT NULL, google_name TEXT,
  person_id INTEGER REFERENCES people(id) ON DELETE CASCADE, req_name TEXT,
  dept_id INTEGER REFERENCES departments(id) ON DELETE SET NULL, created_at TEXT DEFAULT (datetime('now')));
-- โทเค็นชั่วคราว: ขั้นตอนขอเข้าใช้ (kind=req) และรหัส SSO ที่ส่งให้ระบบย่อย (kind=sso) — เก็บเฉพาะค่าแฮช
CREATE TABLE IF NOT EXISTS account_tokens (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL);
`);

export const PEOPLE_ROLES = {
  teacher: 'ครู', dept_head: 'หัวหน้ากลุ่มสาระการเรียนรู้', deputy: 'รองผู้อำนวยการ', director: 'ผู้อำนวยการ', staff: 'บุคลากรทางการศึกษา',
};
export const DOMAIN = String(process.env.ALLOWED_DOMAIN || 'bms.ac.th').trim().toLowerCase();
export const SESSION_MS = 8 * 60 * 60e3;

// ---------- รายชื่อ ----------
const PERSON_SQL = `SELECT p.*, d.name dept FROM people p LEFT JOIN departments d ON d.id=p.dept_id`;
export const personById = (id) => db.prepare(`${PERSON_SQL} WHERE p.id=?`).get(id);
export const personByEmail = (email) => db.prepare(`${PERSON_SQL} WHERE p.email=?`).get(String(email || ''));
export const departments = () => db.prepare('SELECT * FROM departments ORDER BY sort, name').all();
export const allPeople = () => db.prepare(`${PERSON_SQL} ORDER BY p.active DESC, d.sort, d.name, p.name`).all();
// ชื่อที่ยังไม่มีอีเมลและไม่มีคำขอค้าง — ครูเลือกเป็นชื่อตัวเองตอนขอเข้าใช้
export const claimable = () => db.prepare(`${PERSON_SQL}
  WHERE p.active=1 AND (p.email IS NULL OR p.email='') AND NOT EXISTS (SELECT 1 FROM access_requests r WHERE r.person_id=p.id)
  ORDER BY d.sort, d.name, p.name`).all();
export const requests = () => db.prepare(`SELECT r.*, p.name person_name, d.name dept FROM access_requests r
  LEFT JOIN people p ON p.id=r.person_id LEFT JOIN departments d ON d.id=COALESCE(p.dept_id, r.dept_id) ORDER BY r.created_at`).all();

// ข้อมูลที่ส่งให้ระบบย่อย (ไม่มีข้อมูลเซสชันหรือข้อมูลภายในอื่น)
export const publicPerson = (p) => p && ({
  id: p.id, email: p.email || null, name: p.name, position: p.position || '', dept_id: p.dept_id || null, dept: p.dept || '',
  role: p.role, role_label: PEOPLE_ROLES[p.role] || p.role, active: p.active,
});

export function deptId(name) {
  const n = String(name || '').trim();
  if (!n) return null;
  const row = db.prepare('SELECT id FROM departments WHERE name=?').get(n);
  if (row) return row.id;
  return Number(db.prepare('INSERT INTO departments (name, sort) VALUES (?, (SELECT COALESCE(MAX(sort),0)+1 FROM departments))').run(n).lastInsertRowid);
}

export function cleanPerson(b) {
  const email = String(b.email || '').trim().toLowerCase();
  const out = {
    name: String(b.name || '').trim().slice(0, 120), position: String(b.position || '').trim().slice(0, 120) || null,
    email: email || null, dept_id: Number(b.dept_id) || null, role: Object.hasOwn(PEOPLE_ROLES, b.role) ? b.role : 'teacher',
    active: String(b.active) === '0' ? 0 : 1,
  };
  if (!out.name) throw new Error('กรุณากรอกชื่อ-นามสกุล');
  if (out.email && !out.email.endsWith(`@${DOMAIN}`)) throw new Error(`อีเมลต้องเป็นบัญชี @${DOMAIN}`);
  if (out.dept_id && !db.prepare('SELECT 1 FROM departments WHERE id=?').get(out.dept_id)) out.dept_id = null;
  return out;
}

export function savePerson(id, b) {
  const p = cleanPerson(b);
  if (p.email && db.prepare('SELECT 1 FROM people WHERE email=? AND id<>?').get(p.email, id || 0)) throw new Error(`อีเมล ${p.email} เป็นของครูคนอื่นแล้ว`);
  if (id) {
    db.prepare('UPDATE people SET name=?, position=?, email=?, dept_id=?, role=?, active=? WHERE id=?').run(p.name, p.position, p.email, p.dept_id, p.role, p.active, id);
    if (!p.active) db.prepare('DELETE FROM people_sessions WHERE person_id=?').run(id);
    return id;
  }
  return Number(db.prepare('INSERT INTO people (name, position, email, dept_id, role, active) VALUES (?,?,?,?,?,?)').run(p.name, p.position, p.email, p.dept_id, p.role, p.active).lastInsertRowid);
}

export function approveRequest(id) {
  const r = db.prepare('SELECT * FROM access_requests WHERE id=?').get(id);
  if (!r) throw new Error('ไม่พบคำขอนี้ (อาจอนุมัติไปแล้ว)');
  if (db.prepare('SELECT 1 FROM people WHERE email=?').get(r.email)) { db.prepare('DELETE FROM access_requests WHERE id=?').run(id); throw new Error(`อีเมล ${r.email} มีในรายชื่อแล้ว`); }
  let pid = r.person_id;
  if (pid) db.prepare('UPDATE people SET email=? WHERE id=?').run(r.email, pid);
  else pid = Number(db.prepare('INSERT INTO people (name, email, dept_id) VALUES (?,?,?)').run(r.req_name || r.google_name || r.email, r.email, r.dept_id).lastInsertRowid);
  db.prepare('DELETE FROM access_requests WHERE id=?').run(id);
  return pid;
}

// ---------- โทเค็นชั่วคราว ----------
export function issueToken(kind, data, ms) {
  const t = token(32);
  db.prepare('DELETE FROM account_tokens WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO account_tokens (id, kind, data, expires) VALUES (?,?,?,?)').run(sha256(t), kind, JSON.stringify(data), Date.now() + ms);
  return t;
}
export function peekToken(kind, t) {
  const row = db.prepare('SELECT * FROM account_tokens WHERE id=? AND kind=?').get(sha256(String(t || '')), kind);
  return row && row.expires > Date.now() ? JSON.parse(row.data) : null;
}
export const dropToken = (t) => db.prepare('DELETE FROM account_tokens WHERE id=?').run(sha256(String(t || '')));

// ---------- เซสชันบัญชีกลาง (คุกกี้ psid) ----------
export function startPersonSession(personId) {
  const sid = token(32);
  db.prepare('DELETE FROM people_sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO people_sessions (id, person_id, expires) VALUES (?,?,?)').run(sha256(sid), personId, Date.now() + SESSION_MS);
  db.prepare("UPDATE people SET last_login=datetime('now') WHERE id=?").run(personId);
  return sid;
}
export function personSession(sid) {
  if (!sid || !/^[\w-]{40,}$/.test(sid)) return null;
  const s = db.prepare('SELECT * FROM people_sessions WHERE id=?').get(sha256(sid));
  if (!s) return null;
  if (s.expires < Date.now()) { db.prepare('DELETE FROM people_sessions WHERE id=?').run(s.id); return null; }
  const p = personById(s.person_id);
  if (!p?.active) return null;
  if (s.expires - Date.now() < SESSION_MS - 10 * 60e3) db.prepare('UPDATE people_sessions SET expires=? WHERE id=?').run(Date.now() + SESSION_MS, s.id);
  return p;
}
export const endPersonSession = (sid) => db.prepare('DELETE FROM people_sessions WHERE id=?').run(sha256(String(sid || '')));

// ---------- ระบบย่อยที่ใช้ SSO ----------
// SSO_CLIENTS = "รหัสระบบ|ลิงก์ส่งกลับ|รหัสลับ" หลายระบบคั่นด้วยขึ้นบรรทัดใหม่หรือ ;
// เช่น pqa|https://pqa.bms.ac.th/auth/callback|<รหัสลับยาวอย่างน้อย 16 ตัว>
export const SSO_CLIENTS = (() => {
  const out = {};
  for (const line of String(process.env.SSO_CLIENTS || '').split(/[\n;]+/)) {
    const [id, redirect, secret] = line.split('|').map((s) => (s || '').trim());
    if (!id) continue;
    let ok = false; try { ok = /^https?:$/.test(new URL(redirect).protocol); } catch { ok = false; }
    if (!/^[\w-]{2,40}$/.test(id) || !ok || (secret || '').length < 16) { console.warn(`SSO_CLIENTS: ข้ามรายการ "${id}" (รูปแบบ: รหัส|https://ลิงก์ส่งกลับ|รหัสลับ 16 ตัวขึ้นไป)`); continue; }
    (out[id] ||= { id, redirects: [], secret }).redirects.push(redirect);
  }
  return out;
})();
export const clientOk = (id, secret) => !!SSO_CLIENTS[id] && safeEqual(SSO_CLIENTS[id].secret, secret);
