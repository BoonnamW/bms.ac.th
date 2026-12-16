// การส่งงาน ตรวจงาน และคำนวณผล/ความคืบหน้า
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pqa-unit-'));
process.env.DATA_PATH = dir;
const { db } = await import('../pqa/lib/db.js');
const S = await import('../pqa/lib/standards.js');
const E = await import('../pqa/lib/entries.js');

db.exec(`INSERT INTO departments (id, name, sort) VALUES (1,'คณิตศาสตร์',1),(2,'ภาษาไทย',2);
  INSERT INTO people (id, email, name, dept_id, role) VALUES
   (10,'a@bms.ac.th','ครูเอ',1,'teacher'),(11,'b@bms.ac.th','ครูบี',1,'teacher'),(12,'c@bms.ac.th','ครูซี',2,'dept_head'),
   (20,'qa@bms.ac.th','หัวหน้างานประกัน',2,'teacher'),(30,'dir@bms.ac.th','ผอ.',NULL,'director');
  INSERT INTO pqa_admins (person_id) VALUES (20);`);
const y = S.createYear(2569);
const t = S.tree(y.id);
const std2 = t[1];
const u11 = t[0].children[0]; // 1.1 ร้อยละ ม.3/ม.6
const u31 = t[2].children[0]; // 3.1 ข้อเดียว ระดับ
const user = (id) => db.prepare('SELECT * FROM pqa_users WHERE id=?').get(id);
const fullSelf = (lv) => {
  const b = {};
  for (const l of S.leaves(std2)) b[`v_${l.id}`] = String(lv);
  for (const n of std2.children) b[`ev_${n.id}`] = 'https://drive.google.com/drive/folders/abc';
  return b;
};

test('ครูบันทึกร่างได้แม้กรอกไม่ครบ แต่ส่งต้องครบทุกข้อ', () => {
  const a = user(10);
  E.saveEntry(a, std2, 10, { [`v_${S.leaves(std2)[0].id}`]: '1' }, false);
  assert.equal(E.getEntry(std2.id, 10).status, 'draft');
  assert.throws(() => E.saveEntry(a, std2, 10, { [`v_${S.leaves(std2)[0].id}`]: '1' }, true), /ยังไม่ครบ/);
  E.saveEntry(a, std2, 10, fullSelf(1), true);
  assert.equal(E.getEntry(std2.id, 10).status, 'submitted');
});

test('ส่งแล้วครูแก้ไม่ได้ จนกว่าจะถูกส่งกลับ · ผู้ดูแลแก้ได้เสมอ', () => {
  const a = user(10), qa = user(20);
  assert.throws(() => E.saveEntry(a, std2, 10, fullSelf(0), false), /แก้ไขไม่ได้/);
  E.saveEntry(qa, std2, 10, fullSelf(0), false); // ผู้ดูแลแก้ — สถานะคงเดิม
  assert.equal(E.getEntry(std2.id, 10).status, 'submitted');
  E.review(qa, E.getEntry(std2.id, 10).id, 'return', 'แนบหลักฐานข้อ 2.4 เพิ่ม');
  const e = E.getEntry(std2.id, 10);
  assert.equal(e.status, 'returned');
  assert.equal(e.review_note, 'แนบหลักฐานข้อ 2.4 เพิ่ม');
  E.saveEntry(a, std2, 10, fullSelf(1), true);
  assert.equal(E.getEntry(std2.id, 10).status, 'submitted');
});

test('ครูกรอกแทนคนอื่นไม่ได้ · ประเด็นมอบหมายต้องเป็นผู้รับผิดชอบ', () => {
  assert.throws(() => E.saveEntry(user(11), std2, 10, fullSelf(1), false), /ไม่มีสิทธิ์/);
  assert.throws(() => E.saveEntry(user(11), u31, 0, { [`v_${u31.id}`]: '0' }, false), /ไม่มีสิทธิ์/);
  E.setAssignees(u31.id, [11]);
  E.saveEntry(user(11), u31, 0, { [`v_${u31.id}`]: '0', process: 'กระบวนการ', result: 'ผล', [`ev_${u31.id}`]: 'https://x.example/y' }, true);
  assert.equal(E.getEntry(u31.id, 0).status, 'submitted');
});

test('ตรวจค่าที่กรอก: ระดับ 0–4 ร้อยละ 0–100 ลิงก์ต้องเป็น https', () => {
  const qa = user(20);
  const [l1] = S.leaves(u11);
  assert.throws(() => E.saveEntry(qa, u11, 0, { [`m3_${l1.id}`]: '120' }, false), /0–100/);
  assert.throws(() => E.saveEntry(qa, std2, 11, { [`v_${S.leaves(std2)[0].id}`]: '7' }, false), /ระดับ/);
  assert.throws(() => E.saveEntry(qa, u31, 0, { [`ev_${u31.id}`]: 'javascript:alert(1)' }, false), /https/);
});

test('ผล: มฐ.2 เฉลี่ยเฉพาะงานที่ตรวจผ่าน · ร้อยละ ม.3/ม.6 → เทียบเป้าหมาย · ข้อแม่เฉลี่ยจากข้อลูก', () => {
  const qa = user(20);
  E.saveEntry(user(12), std2, 12, fullSelf(0), true); // ส่งแล้วแต่ยังไม่ตรวจ → ยังไม่นับ
  let r = E.results(y.id);
  assert.equal(r.get(S.leaves(std2)[0].id), undefined);
  E.review(qa, E.getEntry(std2.id, 10).id, 'approve');
  E.review(qa, E.getEntry(std2.id, 12).id, 'approve');
  r = E.results(y.id);
  const l0 = r.get(S.leaves(std2)[0].id);
  assert.equal(l0.n, 2);
  assert.equal(l0.avg, 4.5); // (4 + 5) / 2
  assert.equal(l0.level, 1); // 4.50 < 4.51 → ดีเลิศ
  assert.equal(r.get(std2.id).avg, 4.5);

  const ls = S.leaves(u11);
  const b = {};
  ls.forEach((l, i) => { b[`m3_${l.id}`] = String(60 + i * 10); b[`m6_${l.id}`] = String(70 + i * 10); });
  b.process = 'p'; b.result = 'r'; b[`ev_${u11.id}`] = 'https://drive.google.com/x';
  E.saveEntry(qa, u11, 0, b, true);
  E.review(qa, E.getEntry(u11.id, 0).id, 'approve');
  r = E.results(y.id);
  assert.deepEqual({ ...r.get(ls[0].id) }, { m3: 60, m6: 70, pct: 65, level: 2, meets: true });
  assert.equal(r.get(ls[3].id).level, 0); // (90+100)/2 = 95
  assert.equal(r.get(u11.id).avg, (3 + 4 + 5 + 5) / 4);
});

test('ความคืบหน้า: ครูที่ต้องประเมินตนเอง ส่งแล้ว/ยังไม่ส่ง รายกลุ่มสาระ และประเด็นที่มอบหมาย', () => {
  const p = E.progress(y.id);
  // ต้องประเมินตนเอง: ครู + หัวหน้ากลุ่มสาระ (ไม่รวมผู้อำนวยการ) = 10, 11, 12, 20
  assert.equal(p.self.expected, 4);
  assert.equal(p.self.approved, 2);
  assert.deepEqual(p.self.missing.map((u) => u.id).sort(), [11, 20]);
  const math = p.self.byDept.find((d) => d.name === 'คณิตศาสตร์');
  assert.deepEqual([math.expected, math.done], [2, 1]);
  const a31 = p.assigned.find((x) => x.unit.id === u31.id);
  assert.equal(a31.status, 'submitted');
  assert.deepEqual(a31.owners.map((u) => u.id), [11]);
  assert.equal(p.assigned.find((x) => x.unit.code === '1.2').status, 'none');
});

test('ผู้ดูแลแก้ผลที่ตรวจผ่านแล้วได้ และมีประวัติการแก้ไข', () => {
  const qa = user(20);
  E.saveEntry(qa, std2, 12, fullSelf(2), false);
  assert.equal(E.getEntry(std2.id, 12).status, 'approved');
  const log = db.prepare("SELECT * FROM pqa_audit WHERE action='entry.save' AND user_id=20").all();
  assert.ok(log.length >= 2);
});

test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
