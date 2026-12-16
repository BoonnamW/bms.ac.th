// ระบบประกันคุณภาพ (pqa.bms.ac.th) — เก็บในฐานข้อมูลเดียวกับเว็บโรงเรียน (school.db) ตารางขึ้นต้นด้วย pqa_
// รายชื่อครู/กลุ่มสาระ = บัญชีบุคลากรกลาง (people, departments) ชุดเดียวกับทุกระบบ
import path from 'node:path';
import { db } from '../../lib/db.js';
import '../../lib/accounts.js'; // สร้างตาราง people / departments ก่อน

export { db };
export const ROOT = path.resolve(import.meta.dirname, '..');

db.exec(`
-- ปีการศึกษา: criteria = เกณฑ์ระดับคุณภาพของปีนั้น (JSON) · due_date = วันกำหนดส่ง
CREATE TABLE IF NOT EXISTS pqa_years (
  id INTEGER PRIMARY KEY, year INTEGER UNIQUE NOT NULL, due_date TEXT, criteria TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
-- โครงมาตรฐาน: มาตรฐาน → ประเด็น → ข้อย่อย (ลึกเท่าไรก็ได้)
--   fill  = จุดที่ส่งงาน: self (ครูทุกคนประเมินตนเอง) · assigned (ผู้รับผิดชอบที่มอบหมาย) · ว่าง = ตามข้อแม่
--   input = ข้อย่อยที่กรอกผล: level (ระดับคุณภาพ) · percent2 (ร้อยละ ม.3 และ ม.6) · percent (ร้อยละ)
--   target = ค่าเป้าหมาย: ตัวเลขร้อยละ หรือชื่อระดับคุณภาพ หรือข้อความ
CREATE TABLE IF NOT EXISTS pqa_nodes (
  id INTEGER PRIMARY KEY, year_id INTEGER NOT NULL REFERENCES pqa_years(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES pqa_nodes(id) ON DELETE CASCADE, code TEXT NOT NULL DEFAULT '', title TEXT NOT NULL,
  fill TEXT NOT NULL DEFAULT '', input TEXT NOT NULL DEFAULT 'level', target TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS pqa_nodes_year ON pqa_nodes (year_id, parent_id, sort);
-- ผู้รับผิดชอบประเด็น (fill=assigned)
CREATE TABLE IF NOT EXISTS pqa_assignments (
  node_id INTEGER NOT NULL REFERENCES pqa_nodes(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (node_id, user_id));
-- งานที่ส่ง: owner_id = ครูที่ประเมินตนเอง (fill=self) · 0 = ผลระดับโรงเรียนของประเด็นที่มอบหมาย (fill=assigned)
--   status: draft ร่าง · submitted ส่งแล้ว · approved ตรวจผ่าน · returned ส่งกลับแก้ไข
--   data (JSON): values {รหัสข้อ: ระดับ (0=สูงสุด) | {m3, m6} | ร้อยละ} · evidence {รหัสข้อ: ลิงก์} · process · result
CREATE TABLE IF NOT EXISTS pqa_entries (
  id INTEGER PRIMARY KEY, node_id INTEGER NOT NULL REFERENCES pqa_nodes(id) ON DELETE CASCADE, owner_id INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft', data TEXT NOT NULL DEFAULT '{}',
  updated_by INTEGER, updated_at TEXT, submitted_at TEXT, reviewed_by INTEGER, reviewed_at TEXT, review_note TEXT,
  UNIQUE (node_id, owner_id));
-- ประวัติการแก้ไข: ใคร ทำอะไร เมื่อไร
CREATE TABLE IF NOT EXISTS pqa_audit (
  id INTEGER PRIMARY KEY, at TEXT DEFAULT (datetime('now')), user_id INTEGER, action TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS pqa_settings (key TEXT PRIMARY KEY, value TEXT);
`);

export const getSetting = (k, d = '') => db.prepare('SELECT value FROM pqa_settings WHERE key=?').get(k)?.value ?? d;
export const setSetting = (k, v) => db.prepare('INSERT INTO pqa_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
export const schoolName = () => process.env.SCHOOL_NAME || 'โรงเรียนเบญจมานุสรณ์';

export function audit(userId, action, detail = '') {
  db.prepare('INSERT INTO pqa_audit (user_id, action, detail) VALUES (?,?,?)').run(userId || null, action, typeof detail === 'string' ? detail : JSON.stringify(detail));
}
export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ผู้ดูแลระบบประกันคุณภาพ (รองฯ วิชาการ / หัวหน้างานประกันคุณภาพ) แก้ไขได้ทุกอย่าง
db.exec(`CREATE TABLE IF NOT EXISTS pqa_admins (person_id INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE);
DROP VIEW IF EXISTS pqa_users;
CREATE VIEW pqa_users AS SELECT p.id, p.email, p.name, p.position, p.dept_id, p.role, p.active, p.last_login,
  EXISTS (SELECT 1 FROM pqa_admins a WHERE a.person_id=p.id) AS is_admin FROM people p;`);
