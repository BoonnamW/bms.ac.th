// เข้าสู่ระบบบัญชีครูกลางด้วย Google (@โรงเรียน) และ SSO ให้ระบบย่อยบน subdomain
//   /account                    ข้อมูลบัญชีของฉัน
//   /account/login?next=        หน้าเข้าสู่ระบบ → /account/google → Google → /account/google/callback
//   /account/request            ขอเข้าใช้ (อีเมลที่ยังไม่มีในรายชื่อ)
//   /sso/authorize              ระบบย่อยส่งผู้ใช้มาที่นี่ → ได้รหัสใช้ครั้งเดียว (อายุ 60 วินาที) กลับไป
//   /sso/token                  ระบบย่อยแลกรหัสเป็นข้อมูลครู (เซิร์ฟเวอร์ต่อเซิร์ฟเวอร์ ใช้รหัสลับ)
//   /sso/people                 รายชื่อครูทั้งหมดให้ระบบย่อย (ใช้รหัสลับ)
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../lib/db.js';
import { token, safeEqual } from '../lib/helpers.js';
import { siteOrigin } from '../lib/site.js';
import { APPS } from '../lib/apps.js';
import {
  DOMAIN, SESSION_MS, SSO_CLIENTS, PEOPLE_ROLES, personByEmail, personById, departments, claimable, publicPerson, clientOk,
  issueToken, peekToken, dropToken, startPersonSession, personSession, endPersonSession,
} from '../lib/accounts.js';

const r = Router();
const CLIENT_ID = String(process.env.GOOGLE_CLIENT_ID || '').trim();
const CLIENT_SECRET = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const CODE_MS = 60e3;
// lax: คุกกี้ต้องติดไปตอน Google ส่งกลับมา และตอนระบบย่อย (subdomain) ส่งผู้ใช้มาที่ /sso/authorize
const opts = (req, maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', ...(maxAge ? { maxAge } : {}) });
// ปลายทางหลังเข้าสู่ระบบ: ลิงก์ภายในเว็บนี้เท่านั้น
const safeNext = (n) => (/^\/(?![/\\])[\w\-/.?=&%~+:,]*$/.test(String(n || '')) ? String(n) : '/account');
const view = (res, name, o, status = 200) => res.status(status).render(`account/${name}`, { title: '', msg: '', back: '', tone: 'ok', ...o });
const fail = (res, msg, status = 403) => view(res, 'message', { title: 'เข้าสู่ระบบไม่สำเร็จ', msg, back: '/account/login', tone: 'err' }, status);

r.use(['/account', '/sso'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  req.person = personSession(req.cookies.psid);
  res.locals.person = req.person;
  res.locals.ROLES = PEOPLE_ROLES;
  next();
});

r.get('/account', (req, res) => {
  if (!req.person) return res.redirect('/account/login?next=/account');
  view(res, 'me', { title: 'บัญชีของฉัน', p: req.person, apps: APPS });
});

r.get('/account/login', (req, res) => {
  const next = safeNext(req.query.next);
  if (req.person) return res.redirect(next);
  view(res, 'login', { title: 'เข้าสู่ระบบบุคลากร', next, ready: !!(CLIENT_ID && CLIENT_SECRET), domain: DOMAIN });
});

const loginLimiter = rateLimit({ windowMs: 10 * 60e3, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false });

r.get('/account/google', loginLimiter, (req, res) => {
  if (!CLIENT_ID || !CLIENT_SECRET) return view(res, 'message', { title: 'ยังไม่ได้ตั้งค่า', msg: 'ยังไม่ได้ตั้งค่าการเข้าสู่ระบบด้วย Google (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)', tone: 'err' }, 503);
  const state = token(24);
  res.cookie('oauth_state', state, opts(req, 10 * 60e3));
  res.cookie('pnext', safeNext(req.query.next), opts(req, 10 * 60e3));
  const q = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: `${siteOrigin(req)}/account/google/callback`, response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account', hd: DOMAIN,
  });
  res.redirect(`${AUTH_URL}?${q}`);
});

r.get('/account/google/callback', loginLimiter, async (req, res) => {
  const state = req.cookies.oauth_state;
  const next = safeNext(req.cookies.pnext);
  res.clearCookie('oauth_state', opts(req)); res.clearCookie('pnext', opts(req));
  if (!state || !safeEqual(state, req.query.state) || typeof req.query.code !== 'string') return fail(res, 'คำขอหมดอายุ กรุณาลองใหม่อีกครั้ง');
  let claims;
  try {
    const g = await fetch(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: req.query.code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: `${siteOrigin(req)}/account/google/callback`, grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await g.json();
    if (!g.ok || !j.id_token) throw Object.assign(new Error(j.error_description || ''), { code: j.error || `http_${g.status}` });
    // id_token ได้จาก Google โดยตรงผ่าน HTTPS จึงไม่ต้องตรวจลายเซ็นซ้ำ (OpenID Connect Core 3.1.3.7)
    claims = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString());
  } catch (e) {
    console.error('Google login:', e.code || e.name, e.message);
    return fail(res, `ติดต่อ Google ไม่สำเร็จ (${e.code || e.name}) กรุณาลองใหม่อีกครั้ง — ถ้าเป็นซ้ำ ตรวจ GOOGLE_CLIENT_ID/SECRET และ Authorized redirect URI = ${siteOrigin(req)}/account/google/callback`);
  }
  const email = String(claims.email || '').toLowerCase();
  if (claims.aud !== CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || claims.exp * 1000 < Date.now()) return fail(res, 'ข้อมูลยืนยันตัวตนไม่ถูกต้อง');
  if (!claims.email_verified) return fail(res, 'บัญชี Google นี้ยังไม่ได้ยืนยันอีเมล');
  if (!email.endsWith(`@${DOMAIN}`) || claims.hd !== DOMAIN) return fail(res, `กรุณาใช้บัญชี @${DOMAIN} ของโรงเรียน`);

  const p = personByEmail(email);
  if (p) {
    if (!p.active) return fail(res, 'บัญชีนี้ถูกปิดการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
    res.cookie('psid', startPersonSession(p.id), opts(req, SESSION_MS));
    return res.redirect(next);
  }
  if (db.prepare('SELECT 1 FROM access_requests WHERE email=?').get(email)) {
    return view(res, 'message', { title: 'รอการอนุมัติ', msg: `ส่งคำขอเข้าใช้ของ ${email} แล้ว กรุณารอผู้ดูแลระบบอนุมัติ แล้วเข้าสู่ระบบอีกครั้ง`, back: '/account/login' });
  }
  const t = issueToken('req', { email, name: String(claims.name || '').slice(0, 120) }, 30 * 60e3);
  view(res, 'request', { title: 'ขอเข้าใช้ระบบ', t, email, list: claimable(), depts: departments() });
});

r.post('/account/request', loginLimiter, (req, res) => {
  const t = String(req.body.t || '');
  const c = peekToken('req', t);
  if (!c) return fail(res, 'หมดเวลา กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
  const pid = Number(req.body.person) || 0;
  const reqName = String(req.body.req_name || '').trim().slice(0, 120);
  if (pid && !claimable().some((p) => p.id === pid)) return fail(res, 'เลือกชื่อนี้ไม่ได้ (อาจมีอีเมลแล้ว) กรุณาเข้าสู่ระบบใหม่', 400);
  if (!pid && !reqName) return fail(res, 'กรุณาเลือกชื่อของคุณ หรือกรอกชื่อ-นามสกุล', 400);
  const dept = Number(req.body.dept_id) || null;
  dropToken(t);
  db.prepare('INSERT OR IGNORE INTO access_requests (email, google_name, person_id, req_name, dept_id) VALUES (?,?,?,?,?)')
    .run(c.email, c.name, pid || null, pid ? null : reqName, pid ? null : dept);
  view(res, 'message', { title: 'ส่งคำขอแล้ว', msg: 'ผู้ดูแลระบบจะตรวจสอบและอนุมัติ จากนั้นเข้าสู่ระบบด้วยบัญชี Google ของโรงเรียนได้ทันที', back: '/account/login' });
});

// ระบบย่อยบน subdomain (เช่น pqa.bms.ac.th): ส่งรหัสใช้ครั้งเดียว (60 วินาที) ไปเปิดเซสชันที่โดเมนนั้น
r.get('/account/go/:app', (req, res) => {
  const origin = APPS[req.params.app];
  if (!origin) return view(res, 'message', { title: 'ไม่พบระบบ', msg: 'ไม่พบระบบที่ต้องการ', tone: 'err' }, 404);
  if (!req.person) return res.redirect(`/account/login?next=${encodeURIComponent(req.originalUrl)}`);
  const to = /^\/(?![/\\])[\w\-/.?=&%]*$/.test(String(req.query.to || '')) ? String(req.query.to) : '/';
  res.redirect(`${origin}/auth/handoff?t=${issueToken('go', { app: req.params.app, person_id: req.person.id, to }, 60e3)}`);
});

r.get('/account/logout', (req, res) => {
  if (req.cookies.psid) endPersonSession(req.cookies.psid);
  res.clearCookie('psid', opts(req));
  res.redirect('/account/login');
});

// ---------- SSO ----------
const ssoErr = (res, msg, status = 400) => view(res, 'message', { title: 'เชื่อมต่อระบบไม่สำเร็จ', msg, tone: 'err' }, status);

r.get('/sso/authorize', (req, res) => {
  const c = SSO_CLIENTS[String(req.query.client_id || '')];
  const redirect = String(req.query.redirect_uri || '');
  if (!c) return ssoErr(res, 'ไม่รู้จักระบบที่ขอเข้าสู่ระบบ (client_id) — ตรวจค่า SSO_CLIENTS');
  if (!c.redirects.includes(redirect)) return ssoErr(res, 'ลิงก์ส่งกลับ (redirect_uri) ไม่ตรงกับที่ลงทะเบียนไว้ใน SSO_CLIENTS');
  if (!req.person) return res.redirect(`/account/login?next=${encodeURIComponent(req.originalUrl)}`);
  const code = issueToken('sso', { pid: req.person.id, client: c.id, redirect }, CODE_MS);
  const u = new URL(redirect);
  u.searchParams.set('code', code);
  if (req.query.state) u.searchParams.set('state', String(req.query.state).slice(0, 200));
  res.redirect(u.href);
});

const apiLimiter = rateLimit({ windowMs: 60e3, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });

r.post('/sso/token', apiLimiter, (req, res) => {
  const { client_id: id = '', client_secret: secret = '', code = '', redirect_uri: redirect = '' } = req.body || {};
  if (!clientOk(String(id), String(secret))) return res.status(401).json({ error: 'invalid_client' });
  const c = peekToken('sso', code);
  if (!c || c.client !== id || c.redirect !== redirect) return res.status(400).json({ error: 'invalid_grant' });
  dropToken(code);
  const p = personById(c.pid);
  if (!p?.active) return res.status(400).json({ error: 'invalid_grant' });
  res.json(publicPerson(p));
});

r.get('/sso/people', apiLimiter, (req, res) => {
  const m = /^Basic (.+)$/.exec(req.get('authorization') || '');
  const [id, secret] = m ? Buffer.from(m[1], 'base64').toString().split(/:(.*)/s) : [];
  if (!clientOk(id || '', secret || '')) return res.status(401).json({ error: 'invalid_client' });
  const people = db.prepare('SELECT id FROM people WHERE active=1').all().map((x) => publicPerson(personById(x.id)));
  res.json({ people, departments: departments().map(({ id: did, name, sort }) => ({ id: did, name, sort })) });
});

export default r;
