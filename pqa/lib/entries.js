// งานที่ส่ง (ประเมินตนเอง / ผลของประเด็นที่มอบหมาย) · ตรวจงาน · คำนวณผลและความคืบหน้า
import { db, audit, tx } from './db.js';
import { tree, units, leaves, criteria, levelOfAvg, levelOfPct, scoreOf, meets, flat } from './standards.js';

export const STATUS = { none: 'ยังไม่เริ่ม', draft: 'ร่าง', submitted: 'ส่งแล้ว รอตรวจ', returned: 'ส่งกลับแก้ไข', approved: 'ตรวจผ่าน' };
export const SELF_ROLES = ['teacher', 'dept_head']; // ผู้ที่ต้องประเมินตนเองในหน่วย fill=self
export const isExec = (u) => !!u && (u.is_admin || ['deputy', 'director'].includes(u.role));

export function getEntry(nodeId, ownerId) {
  const e = db.prepare('SELECT * FROM pqa_entries WHERE node_id=? AND owner_id=?').get(nodeId, ownerId);
  if (!e) return null;
  let data = {};
  try { data = JSON.parse(e.data); } catch { data = {}; }
  return { ...e, data: { values: {}, evidence: {}, process: '', result: '', ...data } };
}
export const entryById = (id) => {
  const e = db.prepare('SELECT node_id, owner_id FROM pqa_entries WHERE id=?').get(id);
  return e ? getEntry(e.node_id, e.owner_id) : null;
};
export const assignees = (nodeId) => db.prepare('SELECT u.* FROM pqa_assignments a JOIN pqa_users u ON u.id=a.user_id WHERE a.node_id=? ORDER BY u.name').all(nodeId);
export function setAssignees(nodeId, ids) {
  tx(() => {
    db.prepare('DELETE FROM pqa_assignments WHERE node_id=?').run(nodeId);
    for (const id of new Set(ids.map(Number).filter(Boolean))) {
      if (db.prepare('SELECT 1 FROM pqa_users WHERE id=?').get(id)) db.prepare('INSERT INTO pqa_assignments (node_id, user_id) VALUES (?,?)').run(nodeId, id);
    }
  });
}
// ช่องแนบหลักฐาน: ประเมินตนเอง → รายด้าน (ข้อลูกของหน่วย) · ประเด็นมอบหมาย → ช่องเดียวต่อหน่วย
export const evidenceNodes = (unit) => (unit.fill === 'self' && unit.children.length ? unit.children : [unit]);

export function canEdit(user, unit, ownerId, entry = getEntry(unit.id, ownerId)) {
  if (!user) return false;
  if (user.is_admin) return true;
  const st = entry?.status || 'none';
  if (!['none', 'draft', 'returned'].includes(st)) return false;
  if (unit.fill === 'self') return ownerId === user.id && SELF_ROLES.includes(user.role);
  return ownerId === 0 && !!db.prepare('SELECT 1 FROM pqa_assignments WHERE node_id=? AND user_id=?').get(unit.id, user.id);
}

const pctOf = (v, label) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`${label}: ร้อยละต้องเป็นตัวเลข 0–100`);
  return Math.round(n * 100) / 100;
};
const httpsLinks = (s, label) => {
  const lines = String(s || '').split(/\s+/).map((x) => x.trim()).filter(Boolean).slice(0, 20);
  for (const l of lines) {
    let ok = false; try { ok = new URL(l).protocol === 'https:'; } catch { ok = false; }
    if (!ok) throw new Error(`${label}: ลิงก์หลักฐานต้องขึ้นต้นด้วย https:// (เช่น ลิงก์ Google Drive)`);
  }
  return lines.join('\n');
};

// อ่านค่าจากฟอร์ม → ข้อมูลที่บันทึก (โยนข้อผิดพลาดเมื่อค่าไม่ถูกต้อง) · complete = กรอกครบทุกข้อ
export function parseForm(unit, body) {
  const values = {}, evidence = {};
  let complete = true;
  for (const l of leaves(unit)) {
    const label = `ข้อ ${l.code}`;
    if (l.input === 'percent2') {
      const m3 = pctOf(body[`m3_${l.id}`], `${label} ม.3`), m6 = pctOf(body[`m6_${l.id}`], `${label} ม.6`);
      if (m3 != null || m6 != null) values[l.id] = { m3, m6 };
      if (m3 == null && m6 == null) complete = false;
    } else if (l.input === 'percent') {
      const p = pctOf(body[`p_${l.id}`], label);
      if (p != null) values[l.id] = p; else complete = false;
    } else {
      const v = body[`v_${l.id}`];
      if (v === '' || v == null) { complete = false; continue; }
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error(`${label}: เลือกระดับคุณภาพไม่ถูกต้อง`);
      values[l.id] = n;
    }
  }
  for (const n of evidenceNodes(unit)) {
    const ev = httpsLinks(body[`ev_${n.id}`], `หลักฐาน ${n.code}`);
    if (ev) evidence[n.id] = ev;
  }
  const out = { values, evidence };
  if (unit.fill === 'assigned') {
    out.process = String(body.process || '').trim().slice(0, 8000);
    out.result = String(body.result || '').trim().slice(0, 8000);
  }
  return { data: out, complete };
}

export function saveEntry(user, unit, ownerId, body, submit) {
  const entry = getEntry(unit.id, ownerId);
  if (!canEdit(user, unit, ownerId, entry)) {
    throw new Error(entry && !['draft', 'returned'].includes(entry.status) && (unit.fill !== 'self' || ownerId === user?.id)
      ? 'ส่งงานแล้ว แก้ไขไม่ได้จนกว่าผู้ตรวจจะส่งกลับ' : 'ไม่มีสิทธิ์แก้ไขงานนี้');
  }
  const { data, complete } = parseForm(unit, body);
  if (submit && !complete) throw new Error('ยังไม่ครบทุกข้อ กรุณากรอกให้ครบก่อนส่ง (บันทึกร่างไว้ก่อนได้)');
  const old = entry?.status || 'none';
  // ผู้ดูแลแก้งานที่ส่ง/ตรวจแล้ว: สถานะคงเดิม · ส่ง → submitted · อื่น ๆ → draft
  const status = submit ? (old === 'approved' && user.is_admin ? 'approved' : 'submitted')
    : (user.is_admin && ['submitted', 'approved'].includes(old) ? old : 'draft');
  db.prepare(`INSERT INTO pqa_entries (node_id, owner_id, status, data, updated_by, updated_at, submitted_at) VALUES (?,?,?,?,?,datetime('now'),?)
    ON CONFLICT(node_id, owner_id) DO UPDATE SET status=excluded.status, data=excluded.data, updated_by=excluded.updated_by,
      updated_at=excluded.updated_at, submitted_at=COALESCE(excluded.submitted_at, pqa_entries.submitted_at)`)
    .run(unit.id, ownerId, status, JSON.stringify(data), user.id, submit ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null);
  audit(user.id, 'entry.save', { node: unit.code, node_id: unit.id, owner: ownerId, from: old, to: status });
  return getEntry(unit.id, ownerId);
}

export function review(user, entryId, action, note = '') {
  if (!user?.is_admin) throw new Error('เฉพาะผู้ดูแลระบบประกันคุณภาพ');
  const e = entryById(entryId);
  if (!e) throw new Error('ไม่พบงานนี้');
  const to = { approve: 'approved', return: 'returned', reopen: 'draft' }[action];
  if (!to) throw new Error('คำสั่งไม่ถูกต้อง');
  if (action === 'return' && !String(note).trim()) throw new Error('กรุณาระบุสิ่งที่ต้องแก้ไข');
  db.prepare("UPDATE pqa_entries SET status=?, reviewed_by=?, reviewed_at=datetime('now'), review_note=? WHERE id=?").run(to, user.id, String(note).trim().slice(0, 2000) || null, entryId);
  audit(user.id, `entry.${action}`, { entry: entryId, node_id: e.node_id, owner: e.owner_id, note: String(note).slice(0, 200) });
}

// ---------- ผล ----------
// Map: รหัสข้อ → { avg, level, n } (ประเมินตนเอง/ข้อแม่) · { level } · { m3, m6, pct, level } · { pct, level } พร้อม meets (เทียบเป้าหมาย)
export function results(yearId) {
  const t = tree(yearId);
  const c = criteria(yearId);
  const out = new Map();
  for (const u of units(yearId, t)) {
    const rows = db.prepare("SELECT data FROM pqa_entries WHERE node_id=? AND status='approved'").all(u.id).map((r) => JSON.parse(r.data).values || {});
    for (const l of leaves(u)) {
      let r = null;
      if (u.fill === 'self') {
        const scores = rows.map((v) => v[l.id]).filter((v) => Number.isInteger(v)).map(scoreOf);
        if (scores.length) { const avg = scores.reduce((a, b) => a + b, 0) / scores.length; r = { avg: Math.round(avg * 100) / 100, level: levelOfAvg(avg, c), n: scores.length }; }
      } else if (rows.length) {
        const v = rows[0][l.id];
        if (l.input === 'percent2' && v) {
          const ps = [v.m3, v.m6].filter((x) => x != null);
          if (ps.length) { const pct = Math.round((ps.reduce((a, b) => a + b, 0) / ps.length) * 100) / 100; r = { m3: v.m3 ?? null, m6: v.m6 ?? null, pct, level: levelOfPct(pct, c) }; }
        } else if (l.input === 'percent' && Number.isFinite(v)) r = { pct: v, level: levelOfPct(v, c) };
        else if (Number.isInteger(v)) r = { level: v };
      }
      if (r) { r.meets = meets(l, r, c); out.set(l.id, r); }
    }
  }
  // ข้อแม่: เฉลี่ยคะแนนของข้อลูกที่มีผล
  const up = (n) => {
    if (!n.children.length) return out.get(n.id);
    const kids = n.children.map(up).filter(Boolean);
    if (!kids.length) return null;
    const avg = kids.reduce((a, k) => a + (k.avg ?? scoreOf(k.level)), 0) / kids.length;
    const r = { avg: Math.round(avg * 100) / 100, level: levelOfAvg(avg, c), n: kids.length };
    r.meets = meets(n, r, c);
    out.set(n.id, r);
    return r;
  };
  t.forEach(up);
  return out;
}

// ---------- ความคืบหน้า ----------
export function progress(yearId) {
  const t = tree(yearId);
  const us = units(yearId, t);
  const selfUnits = us.filter((u) => u.fill === 'self');
  const people = db.prepare(`SELECT u.*, d.name dept, d.sort dsort FROM pqa_users u LEFT JOIN departments d ON d.id=u.dept_id
    WHERE u.active=1 AND u.role IN (${SELF_ROLES.map(() => '?').join(',')}) ORDER BY d.sort, d.name, u.name`).all(...SELF_ROLES);
  const st = (unitId, ownerId) => db.prepare('SELECT status FROM pqa_entries WHERE node_id=? AND owner_id=?').get(unitId, ownerId)?.status || 'none';
  const self = { units: selfUnits, expected: 0, submitted: 0, approved: 0, returned: 0, draft: 0, none: 0, missing: [], people: [], byDept: [] };
  const depts = new Map();
  for (const p of people) {
    const sts = selfUnits.map((u) => st(u.id, p.id));
    // สถานะรวมของครู: ทุกหน่วยตรวจผ่าน → approved · ทุกหน่วยส่งแล้ว → submitted · มีส่งกลับ → returned · อื่น ๆ ตามหน่วยแรก
    const all = (s) => sts.length && sts.every((x) => x === s);
    const overall = !sts.length ? 'none' : all('approved') ? 'approved' : sts.every((x) => ['submitted', 'approved'].includes(x)) ? 'submitted'
      : sts.includes('returned') ? 'returned' : sts.includes('draft') ? 'draft' : 'none';
    self.expected++; self[overall]++;
    const done = ['submitted', 'approved'].includes(overall);
    if (!done) self.missing.push(p);
    self.people.push({ ...p, status: overall });
    const key = p.dept || 'ไม่ระบุกลุ่มสาระ';
    if (!depts.has(key)) depts.set(key, { name: key, expected: 0, done: 0, approved: 0 });
    const d = depts.get(key); d.expected++; if (done) d.done++; if (overall === 'approved') d.approved++;
  }
  self.byDept = [...depts.values()];
  const assigned = us.filter((u) => u.fill === 'assigned').map((u) => ({ unit: u, status: st(u.id, 0), owners: assignees(u.id), entry: getEntry(u.id, 0) }));
  const aDone = assigned.filter((a) => ['submitted', 'approved'].includes(a.status)).length;
  const totalUnits = self.expected + assigned.length;
  return {
    self, assigned, assignedDone: aDone,
    overallPct: totalUnits ? Math.round(((self.submitted + self.approved + aDone) / totalUnits) * 100) : 0,
    pendingReview: db.prepare("SELECT COUNT(*) n FROM pqa_entries e JOIN pqa_nodes n ON n.id=e.node_id WHERE n.year_id=? AND e.status='submitted'").get(yearId).n,
  };
}

// งานของฉัน: หน่วยประเมินตนเอง + ประเด็นที่ได้รับมอบหมาย
export function myTasks(user, yearId) {
  const us = units(yearId);
  const out = [];
  for (const u of us) {
    if (u.fill === 'self' && SELF_ROLES.includes(user.role)) out.push({ unit: u, owner: user.id, entry: getEntry(u.id, user.id) });
    if (u.fill === 'assigned' && db.prepare('SELECT 1 FROM pqa_assignments WHERE node_id=? AND user_id=?').get(u.id, user.id)) out.push({ unit: u, owner: 0, entry: getEntry(u.id, 0) });
  }
  return out;
}
export const reviewQueue = (yearId) => db.prepare(`SELECT e.id, e.node_id, e.owner_id, e.status, e.submitted_at, e.updated_at, n.code, n.title, u.name owner_name, d.name dept
  FROM pqa_entries e JOIN pqa_nodes n ON n.id=e.node_id LEFT JOIN pqa_users u ON u.id=e.owner_id LEFT JOIN departments d ON d.id=u.dept_id
  WHERE n.year_id=? AND e.status='submitted' ORDER BY e.submitted_at`).all(yearId);
export { flat };
