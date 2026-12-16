// ตัวช่วยชุดทดสอบ: เปิดเซิร์ฟเวอร์ทดสอบด้วยข้อมูลชั่วคราว + Google จำลอง · ไม่ต่ออินเทอร์เน็ต ไม่แตะข้อมูลจริง
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');

export const freePort = () => new Promise((ok) => {
  const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
});

// Google จำลอง: รหัส (code) = อีเมลที่จะยืนยัน · "nohd:<อีเมล>" = ไม่มี hd (บัญชีนอก Workspace)
export async function mockGoogle() {
  const port = await freePort();
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = new URLSearchParams(Buffer.concat(chunks).toString());
    if (req.url !== '/token') { res.writeHead(404).end(); return; }
    let code = body.get('code') || '';
    const nohd = code.startsWith('nohd:'); if (nohd) code = code.slice(5);
    const claims = { iss: 'https://accounts.google.com', aud: body.get('client_id'), exp: Math.floor(Date.now() / 1000) + 600,
      email: code, email_verified: true, name: `Google ${code.split('@')[0]}`, ...(nohd ? {} : { hd: code.split('@')[1] }) };
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id_token: `${enc({ alg: 'none' })}.${enc(claims)}.` }));
  }).listen(port, '127.0.0.1');
  return { url: `http://127.0.0.1:${port}`, close: () => srv.close() };
}

// env: ค่าตัวแปร หรือฟังก์ชัน (port) => ค่าตัวแปร เมื่อค่าต้องใช้หมายเลขพอร์ต
export async function startServer(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bms-test-'));
  const port = await freePort();
  if (typeof env === 'function') env = env(port);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT, env: { ...process.env, NODE_ENV: 'test', DATA_PATH: dir, PORT: String(port), ADMIN_PASSWORD: 'admin-pass-123', SITE_URL: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${base}/robots.txt`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    if (i === 99) throw new Error(`server did not start\n${log}`);
  }
  return { base, dir, port, log: () => log, stop: () => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// เบราว์เซอร์จำลองแบบง่าย: เก็บคุกกี้ ไม่ตามการ redirect เอง
export function browser(base) {
  const jar = new Map();
  async function go(url, opts = {}) {
    const u = new URL(url, base);
    const headers = { ...(opts.headers || {}) };
    if (u.origin === new URL(base).origin && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body = opts.body;
    if (body && !(typeof body === 'string')) { // ค่าแบบรายการ (เลือกหลายรายการ) → ส่งชื่อซ้ำทีละค่า
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) for (const x of [].concat(v)) p.append(k, x);
      body = p.toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const res = await fetch(u, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (!v || /max-age=0|expires=thu, 01 jan 1970/i.test(c)) jar.delete(k); else jar.set(k, v);
    }
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text, headers: res.headers };
  }
  return { go, jar };
}

export const field = (html, name) => (html.match(new RegExp(`name="${name}" value="([^"]*)"`)) || [])[1];
