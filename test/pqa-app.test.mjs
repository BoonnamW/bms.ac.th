// ระบบประกันคุณภาพ (pqa.<โดเมน>) ทั้งระบบผ่าน HTTP: เข้าสู่ระบบด้วยบัญชีบุคลากรกลางของเว็บโรงเรียน (Google จำลอง)
//   → ครูประเมินตนเอง → ตรวจงาน → แดชบอร์ด → ผู้ดูแลแก้โครง/เกณฑ์/ผู้รับผิดชอบ
// เว็บโรงเรียน = http://127.0.0.1:<port> · ระบบประกันคุณภาพ = http://localhost:<port> (แอปเดียวกัน แยกตามชื่อโดเมน)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { startServer, mockGoogle, browser, field } from './helpers.mjs';

let G, S, dbh, PQA;
const q = (sql, ...a) => dbh.prepare(sql).get(...a);

before(async () => {
  G = await mockGoogle();
  S = await startServer((port) => ({
    SITE_URL: `http://127.0.0.1:${port}`, PQA_URL: `http://localhost:${port}`, PQA_ADMIN_EMAILS: 'qa@bms.ac.th',
    GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', GOOGLE_AUTH_URL: `${G.url}/auth`, GOOGLE_TOKEN_URL: `${G.url}/token`,
  }));
  PQA = `http://localhost:${S.port}`;
  dbh = new DatabaseSync(path.join(S.dir, 'data', 'school.db'));
  // รายชื่อบุคลากรกลาง (ชุดเดียวกับเว็บโรงเรียน)
  dbh.exec(`INSERT INTO departments (id, name, sort) VALUES (1,'คณิตศาสตร์',1),(2,'ภาษาไทย',2),(3,'บริหารวิชาการ',3);
    INSERT INTO people (id, email, name, position, dept_id, role) VALUES
      (101,'a@bms.ac.th','ครูเอ ใจดี','ครู',1,'teacher'),(102,'b@bms.ac.th','ครูบี ขยัน','ครู',1,'teacher'),
      (103,'c@bms.ac.th','ครูซี ตั้งใจ','ครู',2,'dept_head'),(201,'qa@bms.ac.th','หัวหน้างานประกันคุณภาพ','ครู',3,'teacher'),
      (202,'deputy@bms.ac.th','รองผู้อำนวยการฝ่ายวิชาการ','รองผู้อำนวยการ',3,'deputy'),(203,'director@bms.ac.th','ผู้อำนวยการ','ผู้อำนวยการ',3,'director');`);
});
after(() => { dbh?.close(); S?.stop(); G?.close(); });

// เข้าสู่ระบบ: pqa /auth/start → เว็บโรงเรียน /account/go/pqa → Google → กลับ /account/go/pqa → pqa /auth/handoff
async function login(email, next = '/') {
  const w = browser(S.base), b = browser(PQA);
  const start = await b.go(`/auth/start?next=${encodeURIComponent(next)}`);
  assert.equal(start.status, 302);
  assert.ok(start.location.startsWith(`${S.base}/account/go/pqa?to=`), start.location);
  const go1 = await w.go(start.location);
  assert.match(go1.location, /^\/account\/login\?next=/);
  const g = await w.go(`/account/google?next=${encodeURIComponent(new URL(go1.location, S.base).searchParams.get('next'))}`);
  const st = new URL(g.location).searchParams.get('state');
  const cb = await w.go(`/account/google/callback?code=${encodeURIComponent(email)}&state=${st}`);
  assert.match(cb.location, /^\/account\/go\/pqa/);
  const go2 = await w.go(cb.location);
  assert.ok(go2.location.startsWith(`${PQA}/auth/handoff?t=`), go2.location);
  const h = await b.go(go2.location);
  assert.equal(h.status, 302);
  assert.equal(h.location, next);
  b.www = w;
  return b;
}

const std2 = () => q("SELECT n.* FROM pqa_nodes n JOIN pqa_years y ON y.id=n.year_id WHERE y.year=2569 AND n.code='2' AND n.parent_id IS NULL");
const node = (code) => q("SELECT n.* FROM pqa_nodes n JOIN pqa_years y ON y.id=n.year_id WHERE y.year=2569 AND n.code=?", code);
const leafIds = (rootId) => dbh.prepare(`WITH RECURSIVE t(id) AS (SELECT id FROM pqa_nodes WHERE id=? UNION ALL SELECT n.id FROM pqa_nodes n JOIN t ON n.parent_id=t.id)
  SELECT id FROM pqa_nodes WHERE id IN (SELECT id FROM t) AND NOT EXISTS (SELECT 1 FROM pqa_nodes c WHERE c.parent_id=pqa_nodes.id)`).all(rootId).map((r) => r.id);
const kids = (id) => dbh.prepare('SELECT id FROM pqa_nodes WHERE parent_id=? ORDER BY sort').all(id).map((r) => r.id);
function selfForm(csrf, level, action = 'submit') {
  const s = std2();
  const b = { _csrf: csrf, action };
  for (const id of leafIds(s.id)) b[`v_${id}`] = String(level);
  for (const id of kids(s.id)) b[`ev_${id}`] = 'https://drive.google.com/drive/folders/x';
  return b;
}

test('ยังไม่เข้าสู่ระบบ → หน้าเข้าสู่ระบบ · ลิงก์เข้าสู่ระบบปลอม/ใช้ซ้ำถูกปฏิเสธ', async () => {
  const b = browser(PQA);
  const r = await b.go('/manage/tree');
  assert.equal(r.status, 302);
  assert.equal(r.location, '/login?next=%2Fmanage%2Ftree');
  assert.equal((await b.go('/auth/handoff?t=fake-token-0123456789')).status, 403);
  const a = await login('c@bms.ac.th');
  const w = browser(S.base);
  for (const [k, v] of a.www.jar) w.jar.set(k, v);
  const go = await w.go('/account/go/pqa?to=/');
  assert.equal((await browser(PQA).go(go.location)).status, 302);
  assert.equal((await browser(PQA).go(go.location)).status, 403); // ใช้ได้ครั้งเดียว
  assert.equal((await w.go('/account/go/nope')).status, 404);
  // หน้าเว็บโรงเรียนไม่ปนกับระบบประกันคุณภาพ
  assert.equal((await browser(S.base).go('/manage/tree')).status, 404);
});

test('ครูเข้าสู่ระบบด้วยบัญชีกลาง → ได้ข้อมูลกลุ่มสาระ และเห็นงานประเมินตนเองมาตรฐานที่ 2', async () => {
  const b = await login('a@bms.ac.th');
  const home = await b.go('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /ครูเอ ใจดี/);
  assert.match(home.text, /คุณภาพการปฏิบัติงานของครู/);
  assert.equal(q('SELECT dept_id FROM pqa_users WHERE id=101').dept_id, 1);
  assert.equal(q('SELECT is_admin FROM pqa_users WHERE id=101').is_admin, 0);
});

test('ครู: บันทึกร่าง → ส่งไม่ครบถูกปฏิเสธ → ส่งครบ → แก้ไม่ได้', async () => {
  const b = await login('a@bms.ac.th');
  const url = `/entry/${std2().id}/101`;
  const form = await b.go(url);
  assert.equal(form.status, 200);
  const csrf = field(form.text, '_csrf');
  const first = leafIds(std2().id)[0];
  const draft = await b.go(url, { body: { _csrf: csrf, action: 'draft', [`v_${first}`]: '1' } });
  assert.equal(draft.status, 302);
  assert.equal(q('SELECT status FROM pqa_entries WHERE node_id=? AND owner_id=101', std2().id).status, 'draft');
  const bad = await b.go(url, { body: { _csrf: csrf, action: 'submit', [`v_${first}`]: '1' } });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /ยังไม่ครบ/);
  const ok = await b.go(url, { body: selfForm(csrf, 1) });
  assert.equal(ok.status, 302);
  assert.equal(q('SELECT status FROM pqa_entries WHERE node_id=? AND owner_id=101', std2().id).status, 'submitted');
  const again = await b.go(url, { body: selfForm(csrf, 0) });
  assert.equal(again.status, 400);
  assert.match(again.text, /แก้ไขไม่ได้/);
});

test('ไม่มีโทเค็น CSRF → ปฏิเสธ', async () => {
  const b = await login('b@bms.ac.th');
  const r = await b.go(`/entry/${std2().id}/102`, { body: { action: 'draft' } });
  assert.equal(r.status, 403);
});

test('ครูดูงานของคนอื่นและหน้าจัดการไม่ได้', async () => {
  const b = await login('b@bms.ac.th');
  assert.equal((await b.go(`/entry/${std2().id}/101`)).status, 403);
  assert.equal((await b.go('/manage')).status, 403);
});

test('ผู้ดูแล: ส่งกลับพร้อมเหตุผล → ครูเห็นเหตุผล ส่งใหม่ → ตรวจผ่าน → แดชบอร์ดแสดงระดับ', async () => {
  const qa = await login('qa@bms.ac.th');
  assert.equal(q('SELECT is_admin FROM pqa_users WHERE id=201').is_admin, 1);
  const m = await qa.go('/manage');
  assert.equal(m.status, 200);
  const csrf = field(m.text, '_csrf');
  const queue = await qa.go('/manage/review');
  assert.match(queue.text, /ครูเอ ใจดี/);
  const e = q('SELECT id FROM pqa_entries WHERE node_id=? AND owner_id=101', std2().id);
  const noNote = await qa.go(`/manage/review/${e.id}`, { body: { _csrf: csrf, action: 'return', note: '' } });
  assert.equal(noNote.status, 400);
  assert.equal((await qa.go(`/manage/review/${e.id}`, { body: { _csrf: csrf, action: 'return', note: 'เพิ่มหลักฐานด้าน 2.4' } })).status, 302);

  const a = await login('a@bms.ac.th');
  const form = await a.go(`/entry/${std2().id}/101`);
  assert.match(form.text, /เพิ่มหลักฐานด้าน 2\.4/);
  assert.equal((await a.go(`/entry/${std2().id}/101`, { body: selfForm(field(form.text, '_csrf'), 0) })).status, 302);

  assert.equal((await qa.go(`/manage/review/${e.id}`, { body: { _csrf: csrf, action: 'approve' } })).status, 302);
  const dash = await qa.go('/dashboard');
  assert.equal(dash.status, 200);
  assert.match(dash.text, /มาตรฐานที่ 2 คุณภาพการปฏิบัติงานของครู<\/b> <span class="lvb lv0">ยอดเยี่ยม<\/span>/);
  assert.match(dash.text, /ครูบี ขยัน/); // ผู้ดูแลเห็นรายชื่อคนที่ยังไม่ส่ง
});

test('ครูเห็นภาพรวมแต่ไม่เห็นรายชื่อรายคน · ผู้บริหารเห็น', async () => {
  const b = await login('b@bms.ac.th');
  const d = await b.go('/dashboard');
  assert.equal(d.status, 200);
  assert.doesNotMatch(d.text, /ครูเอ ใจดี/);
  const dir = await login('director@bms.ac.th');
  const dd = await dir.go('/dashboard');
  assert.match(dd.text, /ครูเอ ใจดี/);
  assert.equal((await dir.go('/manage')).status, 403); // ผู้อำนวยการดูได้ แต่แก้ไขระบบไม่ได้ (เว้นแต่ตั้งเป็นผู้ดูแล)
});

test('ผู้ดูแลตั้งรองฯ วิชาการเป็นผู้ดูแลได้ · แก้โครง เพิ่ม/แก้/ลบข้อ · แก้เกณฑ์ · มอบหมายผู้รับผิดชอบ', async () => {
  const qa = await login('qa@bms.ac.th');
  const page = await qa.go('/manage/users');
  const csrf = field(page.text, '_csrf');
  assert.equal((await qa.go('/manage/users/202/admin', { body: { _csrf: csrf, is_admin: '1' } })).status, 302);
  assert.equal(q('SELECT is_admin FROM pqa_users WHERE id=202').is_admin, 1);

  const dep = await login('deputy@bms.ac.th');
  const tree = await dep.go('/manage/tree');
  assert.equal(tree.status, 200);
  const c2 = field(tree.text, '_csrf');
  const s3 = node('3');
  assert.equal((await dep.go('/manage/nodes', { body: { _csrf: c2, parent_id: String(s3.id), code: '3.6', title: 'ตัวชี้วัดของโรงเรียน', fill: 'assigned', input: 'level', target: 'ดีเลิศ' } })).status, 302);
  const n36 = node('3.6');
  assert.equal(n36.target, 'ดีเลิศ');
  assert.equal((await dep.go(`/manage/nodes/${n36.id}`, { body: { _csrf: c2, code: '3.6', title: 'ตัวชี้วัดเพิ่มเติมของโรงเรียน', fill: 'assigned', input: 'level', target: 'ยอดเยี่ยม' } })).status, 302);
  assert.equal(node('3.6').title, 'ตัวชี้วัดเพิ่มเติมของโรงเรียน');
  assert.equal((await dep.go(`/manage/nodes/${n36.id}/delete`, { body: { _csrf: c2 } })).status, 302);
  assert.equal(node('3.6'), undefined);

  const bad = await dep.go('/manage/criteria', { body: { _csrf: c2, levels: ['a', 'b', 'c', 'd', 'e'], avg_cuts: ['1', '2', '3', '4'], pct_cuts: ['80', '70', '60', '50'] } });
  assert.equal(bad.status, 400);
  assert.equal((await dep.go('/manage/criteria', { body: { _csrf: c2, levels: ['ยอดเยี่ยม', 'ดีเลิศ', 'ดี', 'ปานกลาง', 'กำลังพัฒนา'], avg_cuts: ['4.5', '3.5', '2.5', '1.5'], pct_cuts: ['85', '75', '65', '50'] } })).status, 302);
  assert.match(q('SELECT criteria FROM pqa_years WHERE year=2569').criteria, /85/);

  const n31 = node('3.1');
  assert.equal((await dep.go(`/manage/assign/${n31.id}`, { body: { _csrf: c2, users: ['102'] } })).status, 302);
  const b = await login('b@bms.ac.th');
  const home = await b.go('/');
  assert.match(home.text, /การมีเป้าหมาย วิสัยทัศน์/);
  const form = await b.go(`/entry/${n31.id}/0`);
  assert.equal(form.status, 200);
  const r = await b.go(`/entry/${n31.id}/0`, { body: { _csrf: field(form.text, '_csrf'), action: 'submit', [`v_${n31.id}`]: '1', process: 'ประชุมกำหนดวิสัยทัศน์', result: 'ทุกฝ่ายรับทราบ', [`ev_${n31.id}`]: 'https://drive.google.com/x' } });
  assert.equal(r.status, 302);
});

test('ผู้ดูแลแก้ผลคะแนนของครูได้ และมีประวัติการแก้ไข', async () => {
  const qa = await login('qa@bms.ac.th');
  const form = await qa.go(`/entry/${std2().id}/101`);
  assert.equal(form.status, 200);
  const r = await qa.go(`/entry/${std2().id}/101`, { body: selfForm(field(form.text, '_csrf'), 2, 'draft') });
  assert.equal(r.status, 302);
  assert.equal(q('SELECT status FROM pqa_entries WHERE node_id=? AND owner_id=101', std2().id).status, 'approved');
  const log = await qa.go('/manage/audit');
  assert.equal(log.status, 200);
  assert.match(log.text, /entry\.approve/);
  assert.match(log.text, /node\.add/);
});

test('สร้างปีการศึกษาใหม่จากปีก่อน', async () => {
  const qa = await login('qa@bms.ac.th');
  const page = await qa.go('/manage/years');
  const r = await qa.go('/manage/years', { body: { _csrf: field(page.text, '_csrf'), year: '2570', copy_from: '2569', due_date: '2027-03-31' } });
  assert.equal(r.status, 302);
  assert.equal(q('SELECT due_date FROM pqa_years WHERE year=2570').due_date, '2027-03-31');
  assert.ok(q("SELECT COUNT(*) n FROM pqa_nodes n JOIN pqa_years y ON y.id=n.year_id WHERE y.year=2570").n > 40);
});
