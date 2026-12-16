// จัดการระบบ — ผู้ดูแลระบบประกันคุณภาพ (รองผู้อำนวยการฝ่ายวิชาการ / หัวหน้างานประกันคุณภาพ) แก้ไขได้ทุกอย่าง ทุกการแก้ไขมีประวัติ
import { Router } from 'express';
import { db, audit } from '../lib/db.js';
import { requireLogin, requireAdmin, csrfCheck } from '../lib/auth.js';
import { tree, flat, units, nodeById, addNode, updateNode, deleteNode, saveCriteria, createYear, yearById } from '../lib/standards.js';
import { review, reviewQueue, progress, assignees, setAssignees } from '../lib/entries.js';

const r = Router();
r.use(requireLogin, requireAdmin);

const back = (req, path) => `${path}${req.year && req.query.y ? `${path.includes('?') ? '&' : '?'}y=${req.year.year}` : ''}`;
const oops = (res, msg, status = 400) => res.status(status).render('message', { title: 'บันทึกไม่สำเร็จ', msg, back: '/manage' });
const users = () => db.prepare('SELECT u.*, d.name dept FROM pqa_users u LEFT JOIN departments d ON d.id=u.dept_id ORDER BY u.active DESC, d.sort, d.name, u.name').all();

r.get('/', (req, res) => {
  res.render('manage/index', { title: 'จัดการระบบ', p: progress(req.year.id), queue: reviewQueue(req.year.id), notice: req.query.ok || '' });
});

// ---------- ตรวจงาน ----------
r.get('/review', (req, res) => res.render('manage/review', { title: 'ตรวจงาน', queue: reviewQueue(req.year.id) }));
r.post('/review/:id', csrfCheck, (req, res) => {
  try { review(req.user, Number(req.params.id), String(req.body.action || ''), req.body.note || ''); } catch (e) { return oops(res, e.message); }
  res.redirect(String(req.body.back || '').startsWith('/entry/') ? req.body.back : back(req, '/manage/review'));
});

// ---------- ปีการศึกษา ----------
r.get('/years', (req, res) => res.render('manage/years', { title: 'ปีการศึกษา' }));
r.post('/years', csrfCheck, (req, res) => {
  let y;
  try { y = createYear(req.body.year, Number(req.body.copy_from) || undefined); } catch (e) { return oops(res, e.message); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.body.due_date || '')) db.prepare('UPDATE pqa_years SET due_date=? WHERE id=?').run(req.body.due_date, y.id);
  audit(req.user.id, 'year.create', { year: y.year, copy_from: req.body.copy_from || '' });
  res.redirect(`/manage/years?y=${y.year}`);
});
r.post('/years/:id', csrfCheck, (req, res) => {
  const y = yearById(Number(req.params.id));
  if (!y) return oops(res, 'ไม่พบปีการศึกษา', 404);
  const due = /^\d{4}-\d{2}-\d{2}$/.test(req.body.due_date || '') ? req.body.due_date : null;
  db.prepare('UPDATE pqa_years SET due_date=? WHERE id=?').run(due, y.id);
  audit(req.user.id, 'year.due', { year: y.year, due });
  res.redirect(`/manage/years?y=${y.year}`);
});

// ---------- โครงมาตรฐาน / ตัวชี้วัด ----------
r.get('/tree', (req, res) => res.render('manage/tree', { title: 'มาตรฐาน ประเด็น และตัวชี้วัด', t: tree(req.year.id) }));
r.post('/nodes', csrfCheck, (req, res) => {
  const parent = Number(req.body.parent_id) || null;
  const yearId = parent ? nodeById(parent)?.year_id : req.year.id;
  if (!yearId) return oops(res, 'ไม่พบข้อแม่', 404);
  let id;
  try { id = addNode(yearId, parent, req.body); } catch (e) { return oops(res, e.message); }
  audit(req.user.id, 'node.add', { id, code: req.body.code, title: req.body.title });
  res.redirect(`${back(req, '/manage/tree')}#n${id}`);
});
r.post('/nodes/:id', csrfCheck, (req, res) => {
  let old;
  try { old = updateNode(Number(req.params.id), req.body); } catch (e) { return oops(res, e.message); }
  audit(req.user.id, 'node.edit', { id: old.id, from: { code: old.code, title: old.title, target: old.target, fill: old.fill, input: old.input }, to: { code: req.body.code, title: req.body.title, target: req.body.target } });
  res.redirect(`${back(req, '/manage/tree')}#n${old.id}`);
});
r.post('/nodes/:id/delete', csrfCheck, (req, res) => {
  const n = nodeById(Number(req.params.id));
  if (!n) return oops(res, 'ไม่พบข้อนี้', 404);
  const used = db.prepare(`WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT x.id FROM pqa_nodes x JOIN t ON x.parent_id=t.id)
    SELECT COUNT(*) c FROM pqa_entries WHERE node_id IN (SELECT id FROM t)`).get(n.id).c;
  deleteNode(n.id);
  audit(req.user.id, 'node.delete', { id: n.id, code: n.code, title: n.title, entries_removed: used });
  res.redirect(back(req, '/manage/tree'));
});

// ---------- เกณฑ์ระดับคุณภาพ ----------
r.get('/criteria', (req, res) => res.render('manage/criteria', { title: 'เกณฑ์ระดับคุณภาพ' }));
r.post('/criteria', csrfCheck, (req, res) => {
  const arr = (v) => [].concat(v ?? []);
  try { saveCriteria(req.year.id, { levels: arr(req.body.levels), avg_cuts: arr(req.body.avg_cuts), pct_cuts: arr(req.body.pct_cuts) }); } catch (e) { return oops(res, e.message); }
  audit(req.user.id, 'criteria.save', { year: req.year.year, levels: arr(req.body.levels), avg_cuts: arr(req.body.avg_cuts), pct_cuts: arr(req.body.pct_cuts) });
  res.redirect(back(req, '/manage/criteria?ok=1'));
});

// ---------- ผู้รับผิดชอบประเด็น ----------
r.get('/assign', (req, res) => {
  const list = units(req.year.id).filter((u) => u.fill === 'assigned').map((u) => ({ unit: u, owners: assignees(u.id) }));
  res.render('manage/assign', { title: 'ผู้รับผิดชอบประเด็น', list, users: users().filter((u) => u.active) });
});
r.post('/assign/:id', csrfCheck, (req, res) => {
  const n = nodeById(Number(req.params.id));
  if (!n) return oops(res, 'ไม่พบข้อนี้', 404);
  const ids = [].concat(req.body.users ?? []).map(Number).filter(Boolean);
  setAssignees(n.id, ids);
  audit(req.user.id, 'assign', { node: n.code, users: ids });
  res.redirect(`${back(req, '/manage/assign')}#n${n.id}`);
});

// ---------- ผู้ใช้ / ผู้ดูแลระบบ ----------
r.get('/users', (req, res) => res.render('manage/users', { title: 'ผู้ใช้และผู้ดูแลระบบ', users: users() }));
r.post('/users/:id/admin', csrfCheck, (req, res) => {
  const id = Number(req.params.id);
  const on = req.body.is_admin === '1' ? 1 : 0;
  if (!on && id === req.user.id && db.prepare('SELECT COUNT(*) c FROM pqa_users WHERE is_admin=1 AND active=1').get().c <= 1) return oops(res, 'ต้องมีผู้ดูแลระบบอย่างน้อย 1 คน');
  if (on) db.prepare('INSERT OR IGNORE INTO pqa_admins (person_id) SELECT id FROM people WHERE id=?').run(id);
  else db.prepare('DELETE FROM pqa_admins WHERE person_id=?').run(id);
  audit(req.user.id, on ? 'admin.grant' : 'admin.revoke', { user: id });
  res.redirect('/manage/users');
});

// ---------- ประวัติการแก้ไข ----------
r.get('/audit', (req, res) => {
  const rows = db.prepare('SELECT a.*, u.name FROM pqa_audit a LEFT JOIN pqa_users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 500').all();
  res.render('manage/audit', { title: 'ประวัติการแก้ไข', rows });
});

export { flat };
export default r;
