// บัญชีครูกลาง + เข้าสู่ระบบด้วย Google + SSO ให้ระบบย่อย (pqa / supervisor ฯลฯ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, mockGoogle, browser, field, ROOT } from './helpers.mjs';

const CB = 'http://127.0.0.1:9/auth/callback';
let S, G, peopleDb;

// ฐานข้อมูลระบบนิเทศจำลอง (โครงเดียวกับ Supervision/lib/db.js)
function fakeSupervisionDb(dir) {
  const file = path.join(dir, 'supervision.db');
  const d = new DatabaseSync(file);
  d.exec(`CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, sort INTEGER DEFAULT 0);
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE, name TEXT NOT NULL, position TEXT,
      dept_id INTEGER, role TEXT NOT NULL DEFAULT 'teacher', is_admin INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
    INSERT INTO departments VALUES (1,'คณิตศาสตร์',1),(2,'ภาษาไทย',2),(3,'ผู้บริหาร',9);
    INSERT INTO users (id,email,name,position,dept_id,role,is_admin,active) VALUES
      (1,'somchai@bms.ac.th','นายสมชาย ใจดี','ครู',1,'teacher',0,1),
      (2,'head@bms.ac.th','นางหัวหน้า คณิต','ครูชำนาญการพิเศษ',1,'dept_head',1,1),
      (3,'deputy@bms.ac.th','นายรอง วิชาการ','รองผู้อำนวยการ',3,'deputy',0,1),
      (4,NULL,'นางสาวยังไม่มี อีเมล','ครู',2,'teacher',0,1),
      (5,'old@bms.ac.th','นายลาออก แล้ว','ครู',2,'teacher',0,0),
      (6,'viewer@bms.ac.th','บัญชีทดลอง','',NULL,'viewer',0,1);`);
  d.close();
  return file;
}

async function googleLogin(b, code, next = '') {
  const start = await b.go(`/account/google${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  assert.equal(start.status, 302);
  const u = new URL(start.location);
  assert.equal(u.origin, G.url);
  assert.equal(u.searchParams.get('hd'), 'bms.ac.th');
  return b.go(`/account/google/callback?code=${encodeURIComponent(code)}&state=${u.searchParams.get('state')}`);
}

async function adminBrowser() {
  const a = browser(S.base);
  const page = await a.go('/admin/login');
  const r = await a.go('/admin/login', { body: { _lt: field(page.text, '_lt'), username: 'admin', password: 'admin-pass-123' } });
  assert.equal(r.status, 302);
  return a;
}

before(async () => {
  G = await mockGoogle();
  S = await startServer({
    GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', GOOGLE_AUTH_URL: `${G.url}/auth`, GOOGLE_TOKEN_URL: `${G.url}/token`,
    SSO_CLIENTS: `pqa|${CB}|pqa-secret-0123456789`,
  });
  const src = fakeSupervisionDb(S.dir);
  for (let i = 0; i < 2; i++) { // รันซ้ำต้องไม่เกิดชื่อซ้ำ
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/import-supervision-users.mjs', src],
      { cwd: ROOT, env: { ...process.env, DATA_PATH: S.dir }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  peopleDb = new DatabaseSync(path.join(S.dir, 'data', 'school.db'));
});
after(() => { peopleDb?.close(); S?.stop(); G?.close(); });

test('นำเข้ารายชื่อจากระบบนิเทศ: ครบ ไม่ซ้ำ กลุ่มสาระและบทบาทตรงต้นทาง ไม่เอาบัญชีทดลอง', () => {
  const rows = peopleDb.prepare('SELECT p.email, p.name, p.role, p.active, d.name dept FROM people p LEFT JOIN departments d ON d.id=p.dept_id ORDER BY p.name').all();
  assert.equal(rows.length, 5);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by['นายสมชาย ใจดี'].email, 'somchai@bms.ac.th');
  assert.equal(by['นายสมชาย ใจดี'].dept, 'คณิตศาสตร์');
  assert.equal(by['นางหัวหน้า คณิต'].role, 'dept_head');
  assert.equal(by['นายรอง วิชาการ'].role, 'deputy');
  assert.equal(by['นางสาวยังไม่มี อีเมล'].email, null);
  assert.equal(by['นายลาออก แล้ว'].active, 0);
  assert.ok(!by['บัญชีทดลอง']);
});

test('ครูที่มีชื่อในระบบเข้าสู่ระบบด้วย Google แล้วกลับไปหน้าที่ต้องการ', async () => {
  const b = browser(S.base);
  const r = await googleLogin(b, 'somchai@bms.ac.th', '/account');
  assert.equal(r.status, 302);
  assert.equal(r.location, '/account');
  const me = await b.go('/account');
  assert.equal(me.status, 200);
  assert.match(me.text, /นายสมชาย ใจดี/);
  assert.match(me.text, /คณิตศาสตร์/);
});

test('ปลายทางหลังเข้าสู่ระบบต้องเป็นลิงก์ภายในเว็บเท่านั้น', async () => {
  const b = browser(S.base);
  const r = await googleLogin(b, 'somchai@bms.ac.th', '//evil.example/x');
  assert.equal(r.status, 302);
  assert.equal(r.location, '/account');
});

test('ปฏิเสธอีเมลนอกโรงเรียน บัญชี @bms ที่ไม่ได้มาจาก Workspace state ผิด และบัญชีที่ปิดแล้ว', async () => {
  let r = await googleLogin(browser(S.base), 'someone@gmail.com');
  assert.equal(r.status, 403);
  r = await googleLogin(browser(S.base), 'nohd:somchai@bms.ac.th');
  assert.equal(r.status, 403);
  r = await googleLogin(browser(S.base), 'old@bms.ac.th');
  assert.equal(r.status, 403);
  const b = browser(S.base);
  await b.go('/account/google');
  r = await b.go('/account/google/callback?code=somchai@bms.ac.th&state=wrong');
  assert.equal(r.status, 403);
  assert.equal((await b.go('/account')).status, 302);
});

test('ครูที่ยังไม่มีอีเมลในระบบ: ขอเข้าใช้ → ผู้ดูแลอนุมัติ → เข้าสู่ระบบได้', async () => {
  const b = browser(S.base);
  const r = await googleLogin(b, 'newbie@bms.ac.th');
  assert.equal(r.status, 200);
  assert.match(r.text, /นางสาวยังไม่มี อีเมล/); // เลือกชื่อตัวเองได้
  assert.doesNotMatch(r.text, /นายสมชาย ใจดี/); // ชื่อที่มีอีเมลแล้วเลือกไม่ได้
  const pid = peopleDb.prepare("SELECT id FROM people WHERE name='นางสาวยังไม่มี อีเมล'").get().id;
  const sent = await b.go('/account/request', { body: { t: field(r.text, 't'), person: String(pid) } });
  assert.equal(sent.status, 200);
  assert.equal((await googleLogin(browser(S.base), 'newbie@bms.ac.th')).status, 200); // ยังรออนุมัติ
  const req = peopleDb.prepare("SELECT id FROM access_requests WHERE email='newbie@bms.ac.th'").get();
  assert.ok(req);

  const a = await adminBrowser();
  const page = await a.go('/admin/people');
  assert.equal(page.status, 200);
  assert.match(page.text, /newbie@bms\.ac\.th/);
  const ok = await a.go(`/admin/people/requests/${req.id}/approve`, { body: { _csrf: field(page.text, '_csrf') } });
  assert.equal(ok.status, 302);
  assert.equal(peopleDb.prepare('SELECT email FROM people WHERE id=?').get(pid).email, 'newbie@bms.ac.th');

  const again = await googleLogin(browser(S.base), 'newbie@bms.ac.th');
  assert.equal(again.status, 302);
});

test('หน้าจัดการรายชื่อครูต้องเข้าสู่ระบบหลังบ้านก่อน', async () => {
  const r = await browser(S.base).go('/admin/people');
  assert.equal(r.status, 302);
  assert.match(r.location, /\/admin\/login/);
});

test('ผู้ดูแลแก้บทบาทและกลุ่มสาระของครูได้', async () => {
  const a = await adminBrowser();
  const page = await a.go('/admin/people');
  const p = peopleDb.prepare("SELECT id FROM people WHERE email='somchai@bms.ac.th'").get();
  const d = peopleDb.prepare("SELECT id FROM departments WHERE name='ภาษาไทย'").get();
  const r = await a.go(`/admin/people/${p.id}`, { body: { _csrf: field(page.text, '_csrf'), name: 'นายสมชาย ใจดี', email: 'somchai@bms.ac.th', position: 'ครู', dept_id: String(d.id), role: 'dept_head', active: '1' } });
  assert.equal(r.status, 302);
  const row = peopleDb.prepare('SELECT role, dept_id FROM people WHERE id=?').get(p.id);
  assert.equal(row.role, 'dept_head');
  assert.equal(row.dept_id, d.id);
});

test('SSO: ปฏิเสธระบบที่ไม่ได้ลงทะเบียนและลิงก์ส่งกลับที่ไม่ตรง', async () => {
  const b = browser(S.base);
  assert.equal((await b.go(`/sso/authorize?client_id=nope&redirect_uri=${encodeURIComponent(CB)}&state=s`)).status, 400);
  assert.equal((await b.go(`/sso/authorize?client_id=pqa&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&state=s`)).status, 400);
});

test('SSO: ยังไม่เข้าสู่ระบบ → ไปหน้าเข้าสู่ระบบกลาง แล้วกลับมาออกรหัส → แลกเป็นข้อมูลครูได้ครั้งเดียว', async () => {
  const b = browser(S.base);
  const auth = `/sso/authorize?client_id=pqa&redirect_uri=${encodeURIComponent(CB)}&state=xyz`;
  const first = await b.go(auth);
  assert.equal(first.status, 302);
  assert.match(first.location, /^\/account\/login\?next=/);
  const login = await googleLogin(b, 'head@bms.ac.th', auth);
  assert.equal(login.location, auth);
  const back = await b.go(auth);
  assert.equal(back.status, 302);
  const u = new URL(back.location);
  assert.equal(`${u.origin}${u.pathname}`, CB);
  assert.equal(u.searchParams.get('state'), 'xyz');
  const code = u.searchParams.get('code');
  assert.ok(code && code.length >= 32);

  const tokenReq = (secret, c = code, redirect = CB) => fetch(`${S.base}/sso/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: 'pqa', client_secret: secret, code: c, redirect_uri: redirect }),
  });
  assert.equal((await tokenReq('wrong')).status, 401);
  assert.equal((await tokenReq('pqa-secret-0123456789', code, 'http://127.0.0.1:9/other')).status, 400);
  const ok = await tokenReq('pqa-secret-0123456789');
  assert.equal(ok.status, 200);
  const user = await ok.json();
  assert.equal(user.email, 'head@bms.ac.th');
  assert.equal(user.name, 'นางหัวหน้า คณิต');
  assert.equal(user.role, 'dept_head');
  assert.equal(user.dept, 'คณิตศาสตร์');
  assert.ok(Number.isInteger(user.id));
  assert.equal((await tokenReq('pqa-secret-0123456789')).status, 400); // ใช้ซ้ำไม่ได้
});

test('SSO: รายชื่อครูทั้งหมดสำหรับระบบย่อย (ต้องใช้รหัสลับ)', async () => {
  const basic = (s) => `Basic ${Buffer.from(`pqa:${s}`).toString('base64')}`;
  assert.equal((await fetch(`${S.base}/sso/people`, { headers: { authorization: basic('wrong') } })).status, 401);
  assert.equal((await fetch(`${S.base}/sso/people`)).status, 401);
  const r = await fetch(`${S.base}/sso/people`, { headers: { authorization: basic('pqa-secret-0123456789') } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(Array.isArray(j.people) && Array.isArray(j.departments));
  assert.ok(j.people.some((p) => p.email === 'deputy@bms.ac.th' && p.role === 'deputy'));
  assert.ok(j.people.every((p) => p.active === 1));
});

test('ออกจากระบบบัญชีกลาง', async () => {
  const b = browser(S.base);
  await googleLogin(b, 'deputy@bms.ac.th');
  assert.equal((await b.go('/account')).status, 200);
  await b.go('/account/logout');
  assert.equal((await b.go('/account')).status, 302);
});
