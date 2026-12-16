// ระบบประกันคุณภาพ — เปิดที่ pqa.bms.ac.th แต่ทำงานในแอปเดียวกับเว็บโรงเรียน (server.js ส่งคำขอของโดเมนนี้มาที่นี่)
import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { ROOT, schoolName } from './lib/db.js';
import { loadSession, centralLogout, SITE } from './lib/auth.js';
import { years, yearOf, currentYear, createYear, criteria, INPUTS, FILLS } from './lib/standards.js';
import { STATUS, isExec } from './lib/entries.js';
import mainRoutes from './routes/main.js';
import manageRoutes from './routes/manage.js';
import { APPS, appHost } from '../lib/apps.js';

export const PQA_HOST = appHost('pqa');

// ยังไม่มีปีการศึกษา → สร้างปีปัจจุบัน (พ.ศ. · เปิดภาคเรียน พฤษภาคม) ด้วยโครงตามเอกสาร PQA
if (!currentYear()) {
  const d = new Date();
  createYear(d.getFullYear() + 543 - (d.getMonth() < 4 ? 1 : 0));
}

const PROD = process.env.NODE_ENV === 'production';
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.set('view engine', 'ejs');
app.set('views', path.join(ROOT, 'views'));

const assetVersion = crypto.createHash('md5')
  .update(['css/app.css', 'css/pqa.css', 'js/app.js'].map((f) => fs.readFileSync(path.join(ROOT, 'public', f))).join('')).digest('hex').slice(0, 8);
app.use(express.static(path.join(ROOT, 'public'), { maxAge: PROD ? '7d' : 0 }));
app.use('/fonts', express.static(path.join(ROOT, '..', 'public', 'fonts'), { maxAge: PROD ? '365d' : 0, immutable: PROD }));
app.use(express.urlencoded({ extended: false, limit: '512kb', parameterLimit: 2000 }));
// ฟอร์มต้องส่งจากโดเมนนี้เอง (มีโทเค็น CSRF ตรวจอีกชั้น)
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const o = req.get('origin');
  if (!o) return next();
  let host = '';
  try { host = new URL(o).host; } catch { /* origin: null */ }
  if (host && host === req.get('host')) return next();
  res.status(403).type('text').send('คำขอนี้ไม่ได้มาจากระบบประกันคุณภาพ');
});
app.use(loadSession);
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store'); // ผลประเมินรายบุคคลเป็นข้อมูลส่วนบุคคล ไม่เก็บในแคช
  // ปีการศึกษาที่กำลังดู: ?y=2569 (ค่าเริ่มต้น = ปีล่าสุด)
  req.year = (req.query.y && yearOf(req.query.y)) || currentYear();
  const c = criteria(req.year.id);
  Object.assign(res.locals, {
    v: assetVersion, path: req.path, schoolName: schoolName(), year: req.year, years: years(), C: c, STATUS, INPUTS, FILLS,
    exec: isExec(req.user), centralLogout: centralLogout(), siteUrl: SITE, title: '', msg: '', back: '',
    yq: req.year.id === currentYear().id ? '' : `?y=${req.year.year}`,
    lvName: (i) => (i == null ? '–' : c.levels[i]),
    f2: (n) => (n == null ? '–' : Number(n).toFixed(2)),
    thDate: (s) => {
      if (!s) return '–';
      const d = new Date(`${String(s).slice(0, 10)}T00:00:00`);
      return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
    },
  });
  next();
});

app.use(mainRoutes);
app.use('/manage', manageRoutes);

app.use((req, res) => res.status(404).render('message', { title: 'ไม่พบหน้านี้', msg: 'ไม่พบหน้าที่ต้องการ' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  if (!res.headersSent) res.status(500).render('message', { title: 'เกิดข้อผิดพลาด', msg: 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง' });
});

export { APPS };
export default app;
