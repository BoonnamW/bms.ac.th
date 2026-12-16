// โครงมาตรฐาน เกณฑ์ระดับคุณภาพ และการคำนวณผล (ทดสอบในตัว ไม่ต้องเปิดเซิร์ฟเวอร์)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pqa-unit-'));
process.env.DATA_PATH = dir;
const { db } = await import('../pqa/lib/db.js');
const S = await import('../pqa/lib/standards.js');

test('สร้างปีการศึกษาใหม่: โครง 3 มาตรฐานตามเอกสาร PQA ครบทุกข้อ', () => {
  const y = S.createYear(2569);
  const tree = S.tree(y.id);
  assert.deepEqual(tree.map((n) => n.code), ['1', '2', '3']);
  const [s1, s2, s3] = tree;
  assert.deepEqual(s1.children.map((n) => n.code), ['1.1', '1.2', '1.3']);
  assert.equal(s1.children[0].children.length, 4);
  assert.equal(s1.children[1].children.length, 6);
  assert.equal(s1.children[2].children.length, 4);
  assert.deepEqual(s2.children.map((n) => n.children.length), [8, 4, 3, 0]);
  assert.equal(S.leaves(s2).length, 16);
  assert.deepEqual(s3.children.map((n) => n.code), ['3.1', '3.2', '3.3', '3.4', '3.5']);
  assert.equal(s3.children[1].children.length, 4);
  assert.equal(s1.children[0].children[0].target, '50');
  assert.equal(s1.children[0].children[0].input, 'percent2');
  assert.equal(s2.fill, 'self');
  assert.equal(s1.children[0].fill, 'assigned');
});

test('หน่วยส่งงาน: มฐ.2 ครูทุกคน · 1.1–1.3 และ 3.1–3.5 ผู้รับผิดชอบ', () => {
  const y = S.yearOf(2569);
  const units = S.units(y.id);
  assert.deepEqual(units.filter((u) => u.fill === 'self').map((u) => u.code), ['2']);
  assert.deepEqual(units.filter((u) => u.fill === 'assigned').map((u) => u.code), ['1.1', '1.2', '1.3', '3.1', '3.2', '3.3', '3.4', '3.5']);
});

test('สร้างปีใหม่จากปีก่อน: คัดลอกโครงที่แก้ไขแล้วและเกณฑ์', () => {
  const y = S.yearOf(2569);
  const s3 = S.tree(y.id)[2];
  S.addNode(y.id, s3.id, { code: '3.6', title: 'ตัวชี้วัดเพิ่มของโรงเรียน', input: 'level', fill: 'assigned' });
  S.saveCriteria(y.id, { levels: ['ยอดเยี่ยม', 'ดีเลิศ', 'ดี', 'ปานกลาง', 'กำลังพัฒนา'], avg_cuts: [4.5, 3.5, 2.5, 1.5], pct_cuts: [85, 70, 60, 50] });
  const y2 = S.createYear(2570, 2569);
  const t2 = S.tree(y2.id);
  assert.deepEqual(t2[2].children.map((n) => n.code), ['3.1', '3.2', '3.3', '3.4', '3.5', '3.6']);
  assert.deepEqual(S.criteria(y2.id).pct_cuts, [85, 70, 60, 50]);
  assert.throws(() => S.createYear(2570), /มีแล้ว/);
});

test('เกณฑ์: ค่าเฉลี่ย 5 ระดับ และร้อยละ → ระดับคุณภาพ (ตั้งต้น)', () => {
  const c = S.DEFAULT_CRITERIA;
  assert.deepEqual(c.levels, ['ยอดเยี่ยม', 'ดีเลิศ', 'ดี', 'ปานกลาง', 'กำลังพัฒนา']);
  assert.equal(S.levelOfAvg(4.51, c), 0);
  assert.equal(S.levelOfAvg(4.5, c), 1);
  assert.equal(S.levelOfAvg(3.51, c), 1);
  assert.equal(S.levelOfAvg(1.0, c), 4);
  assert.equal(S.levelOfPct(80, c), 0);
  assert.equal(S.levelOfPct(79.99, c), 1);
  assert.equal(S.levelOfPct(10, c), 4);
  assert.equal(S.scoreOf(0), 5);
  assert.equal(S.scoreOf(4), 1);
});

test('เกณฑ์ที่ไม่ถูกต้องถูกปฏิเสธ', () => {
  const y = S.yearOf(2569);
  assert.throws(() => S.saveCriteria(y.id, { levels: ['a', 'b'], avg_cuts: [4, 3, 2, 1], pct_cuts: [80, 70, 60, 50] }), /5 ระดับ/);
  assert.throws(() => S.saveCriteria(y.id, { levels: ['a', 'b', 'c', 'd', 'e'], avg_cuts: [1, 2, 3, 4], pct_cuts: [80, 70, 60, 50] }), /เรียงจากมากไปน้อย/);
});

test('ค่าเป้าหมาย: ร้อยละ/ระดับ/ข้อความ', () => {
  const c = S.DEFAULT_CRITERIA;
  assert.equal(S.meets({ input: 'percent2', target: '50' }, { pct: 65 }, c), true);
  assert.equal(S.meets({ input: 'percent2', target: '50' }, { pct: 49.9 }, c), false);
  assert.equal(S.meets({ input: 'level', target: 'ดีเลิศ' }, { level: 0 }, c), true);
  assert.equal(S.meets({ input: 'level', target: 'ดีเลิศ' }, { level: 2 }, c), false);
  assert.equal(S.meets({ input: 'level', target: 'สามารถ' }, { level: 0 }, c), null); // เทียบอัตโนมัติไม่ได้
  assert.equal(S.meets({ input: 'level', target: '' }, { level: 0 }, c), null);
});

test('ลบข้อ: ลบข้อย่อยทั้งหมดตามไปด้วย', () => {
  const y = S.yearOf(2570);
  const s3 = S.tree(y.id)[2];
  const n36 = s3.children.find((n) => n.code === '3.6');
  S.addNode(y.id, n36.id, { code: '3.6.1', title: 'ย่อย', input: 'level' });
  S.deleteNode(n36.id);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pqa_nodes WHERE year_id=? AND code LIKE '3.6%'").get(y.id).n, 0);
});

test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
