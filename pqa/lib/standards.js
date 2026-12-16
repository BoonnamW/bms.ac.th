// โครงมาตรฐานการศึกษา (ตามมาตรฐานการศึกษาระดับการศึกษาขั้นพื้นฐาน สพม.จันทบุรี ตราด · พื้นที่นวัตกรรมการศึกษาจังหวัดจันทบุรี)
// และเกณฑ์ระดับคุณภาพ — ผู้ดูแลระบบแก้ไข เพิ่ม ลบ ได้ทุกปีการศึกษา
import { db, tx } from './db.js';

export const DEFAULT_CRITERIA = Object.freeze({
  levels: ['ยอดเยี่ยม', 'ดีเลิศ', 'ดี', 'ปานกลาง', 'กำลังพัฒนา'], // ระดับ 0 = สูงสุด (คะแนน 5) … 4 = ต่ำสุด (คะแนน 1)
  avg_cuts: [4.51, 3.51, 2.51, 1.51], // ค่าเฉลี่ยคะแนน ≥ ค่านี้ → ระดับ 0, 1, 2, 3 (ต่ำกว่าทั้งหมด → ระดับ 4)
  pct_cuts: [80, 70, 60, 50], // ร้อยละ ≥ ค่านี้ → ระดับ 0, 1, 2, 3
});
export const INPUTS = { level: 'ระดับคุณภาพ', percent2: 'ร้อยละ ม.3 และ ม.6', percent: 'ร้อยละ' };
export const FILLS = { '': 'ตามข้อแม่', self: 'ครูทุกคนประเมินตนเอง', assigned: 'ผู้รับผิดชอบที่มอบหมาย' };

// [รหัส, ชื่อ, { fill, input, target }, ข้อย่อย]
const L = (code, title, extra = {}) => [code, title, { input: 'level', ...extra }, []];
const P2 = (code, title, target = '') => [code, title, { input: 'percent2', target }, []];
export const SEED = [
  ['1', 'คุณภาพผู้เรียน', {}, [
    ['1.1', 'สมรรถนะพื้นฐาน', { fill: 'assigned' }, [
      P2('1.1.1', 'ด้านภาษาไทย', '50'), P2('1.1.2', 'ด้านคณิตศาสตร์', '50'), P2('1.1.3', 'ด้านวิทยาศาสตร์', '50'), P2('1.1.4', 'ด้านภาษาอังกฤษ', '50')]],
    ['1.2', 'สมรรถนะหลัก', { fill: 'assigned' }, [
      P2('1.2.1', 'การจัดการตนเอง', 'สามารถ'), P2('1.2.2', 'การคิดขั้นสูง', 'สามารถ'), P2('1.2.3', 'การสื่อสาร', 'สามารถ'),
      P2('1.2.4', 'การรวมพลังทำงานเป็นทีม', 'สามารถ'), P2('1.2.5', 'การเป็นพลเมืองที่เข้มแข็ง', 'สามารถ'),
      P2('1.2.6', 'การอยู่ร่วมกับธรรมชาติและวิทยาการอย่างยั่งยืน', 'สามารถ')]],
    ['1.3', 'คุณลักษณะที่พึงประสงค์ของผู้เรียน', { fill: 'assigned' }, [
      L('1.3.1', 'การมีคุณลักษณะและค่านิยมที่ดีตามที่สถานศึกษากำหนด โดยไม่ขัดกับกฎหมายและวัฒนธรรมอันดีของสังคม'),
      L('1.3.2', 'ความภูมิใจในท้องถิ่นและความเป็นไทย'), L('1.3.3', 'การยอมรับที่จะอยู่ร่วมกันบนความแตกต่างและหลากหลาย'),
      L('1.3.4', 'สุขภาวะทางร่างกายและลักษณะจิตสังคม')]],
  ]],
  ['2', 'คุณภาพการปฏิบัติงานของครู', { fill: 'self' }, [
    ['2.1', 'ด้านการจัดการเรียนรู้', {}, [
      L('2.1.1', 'การสร้างและหรือพัฒนาหลักสูตร'), L('2.1.2', 'การออกแบบการจัดการเรียนรู้'), L('2.1.3', 'การจัดกิจกรรมการเรียนรู้'),
      L('2.1.4', 'สร้างและหรือพัฒนาสื่อ นวัตกรรม เทคโนโลยี และแหล่งเรียนรู้'), L('2.1.5', 'การวัดและประเมินผลการเรียนรู้'),
      L('2.1.6', 'ศึกษา วิเคราะห์ และสังเคราะห์ เพื่อแก้ปัญหาหรือพัฒนาการเรียนรู้'), L('2.1.7', 'จัดบรรยากาศที่ส่งเสริมและพัฒนาผู้เรียน'),
      L('2.1.8', 'อบรมและพัฒนาคุณลักษณะที่ดีของผู้เรียน')]],
    ['2.2', 'ด้านการส่งเสริมและสนับสนุนการจัดการเรียนรู้', {}, [
      L('2.2.1', 'จัดทำข้อมูลสารสนเทศของผู้เรียนและรายวิชา'), L('2.2.2', 'ดำเนินการตามระบบดูแลช่วยเหลือผู้เรียน'),
      L('2.2.3', 'ปฏิบัติงานวิชาการและงานอื่น ๆ ของสถานศึกษา'), L('2.2.4', 'ประสานความร่วมมือกับผู้ปกครอง ภาคีเครือข่าย และหรือสถานประกอบการ')]],
    ['2.3', 'ด้านการพัฒนาตนเองและวิชาชีพ', {}, [
      L('2.3.1', 'พัฒนาตนเองอย่างเป็นระบบและต่อเนื่อง'), L('2.3.2', 'มีส่วนร่วมในการแลกเปลี่ยนเรียนรู้ทางวิชาชีพ'),
      L('2.3.3', 'นำความรู้ ความสามารถ ทักษะที่ได้จากการพัฒนาตนเองและวิชาชีพมาใช้พัฒนาการจัดการเรียนรู้')]],
    L('2.4', 'ด้านผลลัพธ์ที่เกิดขึ้นที่ส่งผลต่อคุณภาพผู้เรียนและนวัตกรรมจากการจัดกระบวนการเรียนรู้ของครู'),
  ]],
  ['3', 'คุณภาพกระบวนการบริหารและการจัดการ', {}, [
    L('3.1', 'การมีเป้าหมาย วิสัยทัศน์ และพันธกิจที่สถานศึกษากำหนดชัดเจน', { fill: 'assigned' }),
    ['3.2', 'การวางแผนพัฒนาคุณภาพการจัดการศึกษาของสถานศึกษา', { fill: 'assigned' }, [
      L('3.2.1', 'การวางแผนและดำเนินงานพัฒนาวิชาการที่เน้นคุณภาพของผู้เรียนรอบด้านทุกกลุ่มเป้าหมาย และดำเนินการอย่างเป็นรูปธรรม'),
      L('3.2.2', 'การวางแผนและดำเนินงานพัฒนาครูและบุคลากรให้มีความเชี่ยวชาญทางวิชาชีพ'),
      L('3.2.3', 'การวางแผนการบริหารและการจัดการข้อมูลสารสนเทศอย่างเป็นระบบ'),
      L('3.2.4', 'การวางแผนและจัดสภาพแวดล้อมทางกายภาพและสังคมที่เอื้อต่อการจัดการเรียนรู้อย่างมีคุณภาพ')]],
    L('3.3', 'การมีส่วนร่วมของผู้เกี่ยวข้องทุกฝ่าย และการร่วมรับผิดชอบต่อผลการจัดการศึกษาให้มีคุณภาพและได้มาตรฐาน', { fill: 'assigned' }),
    L('3.4', 'การกำกับ ติดตาม ประเมินผลการบริหารและการจัดการศึกษา', { fill: 'assigned' }),
    L('3.5', 'ด้านผลลัพธ์ที่เกิดขึ้นจากการบริหารจัดการและนวัตกรรมทางการบริหารจัดการ', { fill: 'assigned' }),
  ]],
];

// ---------- ปีการศึกษา ----------
export const years = () => db.prepare('SELECT * FROM pqa_years ORDER BY year DESC').all();
export const yearOf = (year) => db.prepare('SELECT * FROM pqa_years WHERE year=?').get(Number(year));
export const yearById = (id) => db.prepare('SELECT * FROM pqa_years WHERE id=?').get(id);
export const currentYear = () => db.prepare('SELECT * FROM pqa_years ORDER BY year DESC LIMIT 1').get();

const insertNode = db.prepare('INSERT INTO pqa_nodes (year_id, parent_id, code, title, fill, input, target, sort) VALUES (?,?,?,?,?,?,?,?)');
function seedTree(yearId, list, parentId = null) {
  list.forEach(([code, title, o, kids], i) => {
    const id = Number(insertNode.run(yearId, parentId, code, title, o.fill || '', kids.length ? '' : (o.input || 'level'), o.target || '', i + 1).lastInsertRowid);
    seedTree(yearId, kids, id);
  });
}
function copyTree(fromYear, toYear) {
  const map = new Map();
  const rows = db.prepare('SELECT * FROM pqa_nodes WHERE year_id=? ORDER BY parent_id IS NOT NULL, id').all(fromYear);
  const pending = [...rows];
  while (pending.length) { // ข้อแม่ก่อนข้อลูกเสมอ
    const n = pending.shift();
    if (n.parent_id && !map.has(n.parent_id)) { pending.push(n); continue; }
    map.set(n.id, Number(insertNode.run(toYear, n.parent_id ? map.get(n.parent_id) : null, n.code, n.title, n.fill, n.input, n.target, n.sort).lastInsertRowid));
  }
  for (const a of db.prepare('SELECT a.* FROM pqa_assignments a JOIN pqa_nodes n ON n.id=a.node_id WHERE n.year_id=?').all(fromYear)) {
    db.prepare('INSERT OR IGNORE INTO pqa_assignments (node_id, user_id) VALUES (?,?)').run(map.get(a.node_id), a.user_id);
  }
}

// สร้างปีการศึกษา: คัดลอกโครง เกณฑ์ และผู้รับผิดชอบจากปีที่ระบุ (หรือปีล่าสุด) · ไม่มีปีก่อนหน้า → ใช้โครงตามเอกสาร
export function createYear(year, copyFrom) {
  year = Number(year);
  if (!Number.isInteger(year) || year < 2500 || year > 2700) throw new Error('ปีการศึกษาไม่ถูกต้อง (เช่น 2569)');
  if (yearOf(year)) throw new Error(`ปีการศึกษา ${year} มีแล้ว`);
  const src = copyFrom ? yearOf(copyFrom) : currentYear();
  return tx(() => {
    const id = Number(db.prepare('INSERT INTO pqa_years (year, criteria) VALUES (?, ?)').run(year, src ? src.criteria : JSON.stringify(DEFAULT_CRITERIA)).lastInsertRowid);
    if (src) copyTree(src.id, id); else seedTree(id, SEED);
    return yearById(id);
  });
}

// ---------- เกณฑ์ระดับคุณภาพ ----------
export function criteria(yearId) {
  let c = {};
  try { c = JSON.parse(yearById(yearId)?.criteria || '{}'); } catch { c = {}; }
  return { ...DEFAULT_CRITERIA, ...c };
}
export function saveCriteria(yearId, c) {
  const levels = (c.levels || []).map((s) => String(s || '').trim().slice(0, 40));
  const nums = (a) => (a || []).map(Number);
  const avg = nums(c.avg_cuts), pct = nums(c.pct_cuts);
  if (levels.length !== 5 || levels.some((s) => !s) || new Set(levels).size !== 5) throw new Error('ต้องมีชื่อระดับคุณภาพ 5 ระดับ ไม่ซ้ำกัน');
  const desc = (a, lo, hi) => a.length === 4 && a.every((x, i) => Number.isFinite(x) && x >= lo && x <= hi && (i === 0 || x < a[i - 1]));
  if (!desc(avg, 1, 5) || !desc(pct, 0, 100)) throw new Error('เกณฑ์ต้องเป็นตัวเลข 4 ค่า เรียงจากมากไปน้อย (ค่าเฉลี่ย 1–5 · ร้อยละ 0–100)');
  db.prepare('UPDATE pqa_years SET criteria=? WHERE id=?').run(JSON.stringify({ levels, avg_cuts: avg, pct_cuts: pct }), yearId);
}
export const scoreOf = (level) => 5 - level;
const cut = (v, cuts) => { const i = cuts.findIndex((c) => v >= c); return i === -1 ? 4 : i; };
export const levelOfAvg = (avg, c = DEFAULT_CRITERIA) => cut(avg, c.avg_cuts);
export const levelOfPct = (pct, c = DEFAULT_CRITERIA) => cut(pct, c.pct_cuts);

// ผลเทียบค่าเป้าหมาย: true/false · null = เทียบอัตโนมัติไม่ได้ (ไม่มีเป้าหมาย เป้าหมายเป็นข้อความ หรือยังไม่มีผล)
export function meets(node, r, c = DEFAULT_CRITERIA) {
  const t = String(node.target || '').trim();
  if (!t || !r) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return r.pct == null ? null : r.pct >= Number(t);
  const ti = c.levels.indexOf(t);
  if (ti === -1) return null;
  const lv = r.level ?? (r.pct != null ? levelOfPct(r.pct, c) : null);
  return lv == null ? null : lv <= ti;
}

// ---------- โครงต้นไม้ ----------
const natural = (a, b) => a.sort - b.sort || a.code.localeCompare(b.code, 'th', { numeric: true }) || a.id - b.id;
export function tree(yearId) {
  const rows = db.prepare('SELECT * FROM pqa_nodes WHERE year_id=?').all(yearId).map((n) => ({ ...n, children: [] }));
  const byId = new Map(rows.map((n) => [n.id, n]));
  const roots = [];
  for (const n of rows) (n.parent_id ? byId.get(n.parent_id)?.children : roots)?.push(n);
  const walk = (list, parent) => { list.sort(natural); for (const n of list) { n.parent = parent; walk(n.children, n); } };
  walk(roots, null);
  return roots;
}
export const flat = (list, out = []) => { for (const n of list) { out.push(n); flat(n.children, out); } return out; };
export const leaves = (n) => (n.children.length ? n.children.flatMap(leaves) : [n]);
// หน่วยส่งงาน = ข้อที่ตั้ง fill ไว้ (ข้อบนสุดในสาย)
export function units(yearId, t = tree(yearId)) {
  const out = [];
  const walk = (list) => { for (const n of list) { if (n.fill) out.push(n); else walk(n.children); } };
  walk(t);
  return out;
}
export const nodeById = (id) => db.prepare('SELECT * FROM pqa_nodes WHERE id=?').get(id);
export function findNode(yearId, id) { return flat(tree(yearId)).find((n) => n.id === id); }
export const unitOf = (n) => { let u = null; for (let x = n; x; x = x.parent) if (x.fill) u = x; return u; };

export function cleanNode(b) {
  const out = {
    code: String(b.code || '').trim().slice(0, 20), title: String(b.title || '').trim().slice(0, 400),
    fill: Object.hasOwn(FILLS, b.fill || '') ? (b.fill || '') : '', input: Object.hasOwn(INPUTS, b.input) ? b.input : 'level',
    target: String(b.target || '').trim().slice(0, 60), sort: Number.isFinite(Number(b.sort)) && b.sort !== '' && b.sort != null ? Number(b.sort) : null,
  };
  if (!out.title) throw new Error('กรุณากรอกชื่อข้อ');
  return out;
}
export function addNode(yearId, parentId, b) {
  const n = cleanNode(b);
  if (parentId && nodeById(parentId)?.year_id !== yearId) throw new Error('ไม่พบข้อแม่');
  const sort = n.sort ?? (db.prepare('SELECT COALESCE(MAX(sort),0)+1 s FROM pqa_nodes WHERE year_id=? AND parent_id IS ?').get(yearId, parentId || null).s);
  return Number(insertNode.run(yearId, parentId || null, n.code, n.title, n.fill, n.input, n.target, sort).lastInsertRowid);
}
export function updateNode(id, b) {
  const old = nodeById(id);
  if (!old) throw new Error('ไม่พบข้อนี้');
  const n = cleanNode(b);
  db.prepare('UPDATE pqa_nodes SET code=?, title=?, fill=?, input=?, target=?, sort=? WHERE id=?').run(n.code, n.title, n.fill, n.input, n.target, n.sort ?? old.sort, id);
  return old;
}
export const deleteNode = (id) => db.prepare('DELETE FROM pqa_nodes WHERE id=?').run(id);
