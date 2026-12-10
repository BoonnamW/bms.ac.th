// นำเข้ารายชื่อครูจากระบบนิเทศ (supervisor.bms.ac.th) เป็นบัญชีบุคลากรกลาง — ใช้ครั้งแรกครั้งเดียว (รันซ้ำได้ ไม่เกิดชื่อซ้ำ)
//   npm run import-supervision -- /path/to/supervision-data/data/supervision.db
// จับคู่ด้วยอีเมลก่อน ไม่มีอีเมลจับด้วยชื่อ · อัปเดตชื่อ ตำแหน่ง กลุ่มสาระ บทบาท สถานะ · ไม่ลบอีเมลที่มีอยู่แล้ว · ข้ามบัญชีทดลอง (viewer)
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { db } from '../lib/db.js';
import { deptId, PEOPLE_ROLES } from '../lib/accounts.js';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('ระบุไฟล์ฐานข้อมูลระบบนิเทศ เช่น  npm run import-supervision -- ~/supervision-data/data/supervision.db');
  process.exit(1);
}
const src = new DatabaseSync(file, { readOnly: true });
const depts = src.prepare('SELECT id, name, sort FROM departments ORDER BY sort, name').all();
const users = src.prepare("SELECT u.*, d.name dept FROM users u LEFT JOIN departments d ON d.id=u.dept_id WHERE u.role <> 'viewer'").all();
src.close();

let added = 0, updated = 0;
db.exec('BEGIN');
try {
  for (const d of depts) {
    const id = deptId(d.name);
    db.prepare('UPDATE departments SET sort=? WHERE id=?').run(d.sort || 0, id);
  }
  for (const u of users) {
    const email = String(u.email || '').trim().toLowerCase() || null;
    const role = Object.hasOwn(PEOPLE_ROLES, u.role) ? u.role : 'teacher';
    const dept = u.dept ? deptId(u.dept) : null;
    const found = (email && db.prepare('SELECT id FROM people WHERE email=?').get(email))
      || db.prepare("SELECT id FROM people WHERE name=? AND (email IS NULL OR email='' OR email=?)").get(u.name, email || '');
    if (found) {
      db.prepare('UPDATE people SET name=?, position=?, dept_id=?, role=?, active=?, email=COALESCE(?, email) WHERE id=?')
        .run(u.name, u.position || null, dept, role, u.active ? 1 : 0, email, found.id);
      updated++;
    } else {
      db.prepare('INSERT INTO people (name, position, email, dept_id, role, active) VALUES (?,?,?,?,?,?)')
        .run(u.name, u.position || null, email, dept, role, u.active ? 1 : 0);
      added++;
    }
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}
console.log(`นำเข้าจากระบบนิเทศแล้ว: เพิ่มใหม่ ${added} คน · อัปเดต ${updated} คน · กลุ่มสาระ ${depts.length} กลุ่ม`);
