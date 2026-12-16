import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireLogin, csrfCheck, authStart, handoff, logout } from '../lib/auth.js';
import { tree, flat, leaves, nodeById, yearById, criteria } from '../lib/standards.js';
import {
  getEntry, canEdit, saveEntry, myTasks, results, progress, evidenceNodes, assignees, isExec, SELF_ROLES,
} from '../lib/entries.js';

const r = Router();

r.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'เข้าสู่ระบบ', out: req.query.out === '1', next: String(req.query.next || '') });
});
r.get('/auth/start', authStart);
r.get('/auth/handoff', handoff);
r.post('/logout', requireLogin, csrfCheck, logout);

r.get('/', requireLogin, (req, res) => {
  const tasks = myTasks(req.user, req.year.id);
  const p = isExec(req.user) ? progress(req.year.id) : null;
  res.render('home', { title: 'หน้าหลัก', tasks, p });
});

// ---------- ฟอร์มส่งงาน ----------
// unit = ข้อที่ตั้ง fill · owner = ครูเจ้าของงาน (ประเมินตนเอง) หรือ 0 (ประเด็นที่มอบหมาย)
function loadUnit(req, res) {
  const n = nodeById(Number(req.params.unit));
  const unit = n && flat(tree(n.year_id)).find((x) => x.id === n.id);
  const owner = Number(req.params.owner);
  const ownerUser = owner ? db.prepare('SELECT u.*, d.name dept FROM pqa_users u LEFT JOIN departments d ON d.id=u.dept_id WHERE u.id=?').get(owner) : null;
  if (!unit || !unit.fill || !Number.isInteger(owner) || (unit.fill === 'self' ? !ownerUser || !SELF_ROLES.includes(ownerUser.role) : owner !== 0)) {
    res.status(404).render('message', { title: 'ไม่พบงานนี้', msg: 'ไม่พบงานที่ต้องการ' });
    return null;
  }
  const me = req.user;
  const isAssignee = unit.fill === 'assigned' && assignees(unit.id).some((u) => u.id === me.id);
  const sameDeptHead = unit.fill === 'self' && me.role === 'dept_head' && me.dept_id && ownerUser.dept_id === me.dept_id;
  const canView = isExec(me) || (unit.fill === 'self' ? owner === me.id || sameDeptHead : isAssignee);
  if (!canView) {
    res.status(403).render('message', { title: 'ไม่มีสิทธิ์', msg: 'งานนี้เป็นของผู้อื่น' });
    return null;
  }
  return { unit, owner, ownerUser, year: yearById(unit.year_id) };
}

function renderEntry(req, res, ctx, extra = {}, status = 200) {
  const entry = getEntry(ctx.unit.id, ctx.owner);
  res.status(status).render('entry', {
    title: `${ctx.unit.code} ${ctx.unit.title}`, ...ctx, entry, leaves: leaves(ctx.unit), evNodes: evidenceNodes(ctx.unit),
    editable: canEdit(req.user, ctx.unit, ctx.owner, entry), owners: assignees(ctx.unit.id), C: criteria(ctx.unit.year_id),
    posted: null, error: '', saved: req.query.saved || '', ...extra,
  });
}

r.get('/entry/:unit/:owner', requireLogin, (req, res) => {
  const ctx = loadUnit(req, res);
  if (ctx) renderEntry(req, res, ctx);
});
r.post('/entry/:unit/:owner', requireLogin, csrfCheck, (req, res) => {
  const ctx = loadUnit(req, res);
  if (!ctx) return;
  const submit = req.body.action === 'submit';
  try {
    saveEntry(req.user, ctx.unit, ctx.owner, req.body, submit);
    res.redirect(`/entry/${ctx.unit.id}/${ctx.owner}?saved=${submit ? 'submit' : 'draft'}`);
  } catch (e) {
    renderEntry(req, res, ctx, { error: e.message, posted: req.body }, 400);
  }
});

// ---------- แดชบอร์ด ----------
r.get('/dashboard', requireLogin, (req, res) => {
  const t = tree(req.year.id);
  const p = progress(req.year.id);
  const me = req.user;
  // รายชื่อรายคน: ผู้บริหาร/ผู้ดูแลเห็นทั้งหมด · หัวหน้ากลุ่มสาระเห็นกลุ่มตน · ครูเห็นเฉพาะภาพรวม
  const people = isExec(me) ? p.self.people : me.role === 'dept_head' ? p.self.people.filter((x) => x.dept_id === me.dept_id) : [];
  res.render('dashboard', { title: 'แดชบอร์ด', t, R: results(req.year.id), p, people, all: isExec(me) });
});

r.get('/standards', requireLogin, (req, res) => {
  res.render('standards', { title: 'มาตรฐานและเกณฑ์', t: tree(req.year.id) });
});

export default r;
