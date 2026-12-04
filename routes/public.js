import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { db, getSettings } from '../lib/db.js';
import { navTree } from '../lib/nav.js';
import { CATEGORIES, AWARD_OWNERS, AWARD_LEVELS, AWARD_ICONS } from '../lib/entities.js';
import { formToken, checkFormToken, thDate, parseUtc, pics, docs, textOf, upl, ytId } from '../lib/helpers.js';
import { OIT_GROUP } from '../lib/oit.js';
import { EVENT_END_SQL, nowUtc, eventView, icsCalendar } from '../lib/events.js';
import { sessionOf } from '../lib/session.js';
import { album as driveAlbum, summary as driveSummary } from '../lib/gdrive.js';
import { currentPopup, previewPopup } from '../lib/popups.js';
import { homeSections } from '../lib/home.js';
import { DEPTS, deptOf, deptLinks, deptUrl } from '../lib/depts.js';
import { withSrcset } from '../lib/media.js';
import { siteOrigin, siteHost } from '../lib/site.js';
import { issues as journalIssues, issueOf, entriesOf, journalName, slugYm, ymSlug, ymLabel, thisYm, releaseDay, JOURNAL_SECTIONS } from '../lib/journal.js';

const r = Router();
const PAGE_SIZE = 9;
const all = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const baseUrl = siteOrigin;
const pageNo = (v) => Math.max(1, Math.min(10000, parseInt(v, 10) || 1));
const PENDING = "body LIKE '<p>อยู่ระหว่างจัดเตรียมข้อมูล%'"; // หน้า OIT ที่ยังเป็นข้อความรอข้อมูล
// การ์ดอัลบั้มภาพจาก Google Drive: ปก = รูปที่อัปโหลดไว้ หรือรูปแรกในโฟลเดอร์
const albumCard = (a) => {
  const d = driveSummary(a.drive_url);
  return { id: a.id, href: `/gallery/${a.id}`, title: a.title, date: a.album_date, n: d?.n || 0,
    image: a.image ? `/uploads/${a.image}` : d?.cover ? `/gdrive/t/${d.cover}` : '' };
};
const editorOf = (req) => { const s = sessionOf(req); return s ? { csrf: s.csrf } : null; };
// การ์ดผลงาน: รูปปก = รูปหลัก → รูปเพิ่มเติมรูปแรก → รูปแรกในโฟลเดอร์ Google Drive
const awardCard = (a) => {
  const extra = pics(a.images), cover = a.image || extra[0];
  const drive = !cover && a.drive_url ? driveSummary(a.drive_url)?.cover : null;
  return { ...a, cover: cover ? upl(cover) : drive ? `/gdrive/t/${drive}` : '', nPics: extra.length, nDocs: docs(a.files).length };
};
const AWARD_ORDER = "award_date DESC, COALESCE(award_time,'') DESC, id DESC";

// ลิงก์เดิมจาก WordPress (/bs/2024/01/02/ชื่อข่าว/, /bs/?p=123 ฯลฯ) → หน้าใหม่ เพื่อไม่ให้ลิงก์จาก Google/Facebook เสีย
const legacy = db.prepare('SELECT target FROM legacy_urls WHERE path=?');
r.use((req, res, next) => {
  if (!req.path.startsWith('/bs')) return next();
  if (req.path.startsWith('/bs/wp-content/uploads/')) return res.redirect(301, '/uploads/wp/' + req.path.slice(23));
  let key;
  try { key = decodeURIComponent(req.path).replace(/\/+$/, '') || '/bs'; } catch { return next(); }
  const id = /^\d+$/.test(req.query.p || req.query.page_id || '') ? (req.query.p || req.query.page_id) : '';
  const hit = (id && legacy.get(`?id=${id}`)) || legacy.get(key)
    || (key.startsWith('/bs/category/') && { target: '/news' }) || (key === '/bs' && { target: '/' });
  return hit ? res.redirect(301, hit.target) : next();
});

// ---------- ตัวนับผู้เข้าชม (นับจำนวนครั้งต่อวัน ไม่เก็บข้อมูลส่วนบุคคล) ----------
const bump = db.prepare('INSERT INTO visits (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1');
const BOT = /bot|crawl|spider|slurp|preview|monitor|curl|wget|python|headless|lighthouse/i;
const todayTH = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
let visitCache = null;
function visitStats(counted) {
  const day = todayTH();
  if (!visitCache || visitCache.day !== day || Date.now() - visitCache.at > 5 * 60e3) {
    visitCache = {
      day, at: Date.now(),
      today: one('SELECT n FROM visits WHERE day=?', day)?.n || 0,
      month: one('SELECT COALESCE(SUM(n), 0) s FROM visits WHERE day LIKE ?', `${day.slice(0, 7)}%`).s,
      total: one('SELECT COALESCE(SUM(n), 0) s FROM visits').s,
    };
  } else if (counted) { visitCache.today++; visitCache.month++; visitCache.total++; }
  return visitCache;
}

r.use((req, res, next) => {
  res.locals.nav = navTree();
  let counted = false;
  if (req.method === 'GET' && !req.path.startsWith('/api/') && (req.get('accept') || '').includes('text/html')
    && !BOT.test(req.get('user-agent') || '')) {
    try { bump.run(todayTH()); counted = true; } catch { /* ตัวนับไม่ควรทำให้หน้าเว็บใช้งานไม่ได้ */ }
  }
  res.locals.visits = visitStats(counted);
  next();
});

// ---------- ข้อมูลที่ใช้ร่วมกัน ----------
const staffLike = (like, limit) => all(`SELECT s.id, s.name, p.slug, p.title || CASE WHEN p.menu_group<>'' THEN ' · ' || p.menu_group ELSE '' END dept
  FROM staff s JOIN pages p ON p.id=s.page_id WHERE s.active=1 AND p.published=1 AND p.layout='people' AND s.name LIKE ? ESCAPE '\\' ORDER BY s.name LIMIT ?`, like, limit);
const newsCats = () => CATEGORIES.filter((c) => one('SELECT 1 FROM news WHERE published=1 AND category=? LIMIT 1', c));
const upcomingEvents = (limit) =>
  all(`SELECT * FROM events WHERE published=1 AND ${EVENT_END_SQL} >= ? ORDER BY start_at LIMIT ?`, nowUtc(), limit).map(eventView);

// สเกลแกนตัวเลขแบบปัดเป็นค่ากลม ๆ (0, 25, 50 …)
function niceScale(max, target = 4) {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const raw = max / target, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => +(i * step).toFixed(6)) };
}

// สรุปตัวเลขสำหรับศูนย์ข้อมูลสารสนเทศ (คำนวณจากข้อมูลจริงในระบบ)
function dataSummary() {
  const perYear = all(`SELECT strftime('%Y', created_at, '+7 hours') y, COUNT(*) n FROM news WHERE published=1
    AND created_at IS NOT NULL GROUP BY y ORDER BY y`).filter((x) => x.y).map((x) => ({ year: Number(x.y) + 543, n: x.n }));
  const oit = one(`SELECT COUNT(*) total, COALESCE(SUM(NOT (${PENDING})), 0) done FROM pages WHERE published=1 AND slug LIKE 'oit-o%'`);
  return {
    stats: all('SELECT * FROM stats ORDER BY sort, id'),
    perYear, newsTotal: perYear.reduce((s, x) => s + x.n, 0), oit,
  };
}

// วิดีโอโรงเรียน: รหัส YouTube + รูปตัวอย่าง (เซิร์ฟเวอร์ดึงมาเก็บเอง ดู /ytimg) + ลิงก์เล่นแบบไม่เก็บคุกกี้ (โหลดเมื่อกดเล่น)
const videoCard = (x) => { const yt = ytId(x.url); return { ...x, yt, thumb: `/ytimg/${yt}/hqdefault.jpg`, embed: `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0` }; };
const VIDEO_ORDER = 'sort, video_date DESC, id DESC';
const INNOV_ORDER = 'year DESC, sort, id DESC';

// ---------- robots / sitemap / RSS / app manifest ----------
// sitemap และ RSS เป็น XML ล้วน: ตัวแสดง XML ของเบราว์เซอร์ใช้ style ในหน้าและรูป data: ซึ่ง CSP หลักบล็อก
// (เปิดดูแล้วขึ้นเป็นข้อความติดกันทั้งหน้า) จึงใช้ CSP เฉพาะ ที่ยังห้ามสคริปต์ทั้งหมด
const XML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'";
const sendXml = (res, type, xml) => res.set('Content-Security-Policy', XML_CSP).type(type).send(xml);

r.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /search\nDisallow: /api/\nSitemap: ${baseUrl(req)}/sitemap.xml\n`);
});

r.get('/sitemap.xml', (req, res) => {
  const base = baseUrl(req);
  const esc = (s) => String(s).replace(/&/g, '&amp;');
  const urls = [
    ['/', '1.0'], ['/news', '0.8'], ['/calendar', '0.7'], ['/gallery', '0.6'], ['/academics', '0.6'], ['/portal', '0.6'],
    ['/ita', '0.7'], ['/awards', '0.6'], ['/journal', '0.6'], ['/innovations', '0.6'], ['/videos', '0.5'], ['/data', '0.5'], ['/contact', '0.5'], ['/menu', '0.3'], ...DEPTS.map((d) => [deptUrl(d.key), '0.5']),
    ...journalIssues().filter((x) => !x.link).map((x) => [`/journal/${x.slug}`, '0.5']),
    ...all('SELECT id FROM albums WHERE published=1').map((a) => [`/gallery/${a.id}`, '0.5']),
    ...all('SELECT id FROM awards WHERE published=1').map((a) => [`/awards/${a.id}`, '0.4']),
    ...all('SELECT slug FROM pages WHERE published=1').map((p) => [`/p/${p.slug}`, '0.6']),
    ...all('SELECT id FROM news WHERE published=1 ORDER BY created_at DESC LIMIT 500').map((n) => [`/news/${n.id}`, '0.5']),
  ];
  const body = urls.map(([u, p]) => `<url><loc>${esc(base + encodeURI(u))}</loc><priority>${p}</priority></url>`).join('');
  sendXml(res, 'application/xml', `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>`);
});

r.get('/feed.xml', (req, res) => {
  const S = getSettings(), base = baseUrl(req);
  const x = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const items = all('SELECT id, title, category, excerpt, created_at FROM news WHERE published=1 ORDER BY created_at DESC LIMIT 30')
    .map((n) => `<item><title>${x(n.title)}</title><link>${base}/news/${n.id}</link><guid>${base}/news/${n.id}</guid>`
      + `<pubDate>${parseUtc(n.created_at).toUTCString()}</pubDate><category>${x(n.category)}</category>`
      + `<description>${x(n.excerpt)}</description></item>`).join('');
  sendXml(res, 'application/rss+xml', `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${x(S.school_name)}</title>`
    + `<link>${base}/</link><description>${x(S.tagline)}</description><language>th</language>${items}</channel></rss>`);
});

r.get('/manifest.webmanifest', (req, res) => {
  const S = getSettings();
  const theme = /^#[0-9a-f]{6}$/i.test(S.primary) ? S.primary : '#14325e';
  res.type('application/manifest+json').send(JSON.stringify({
    name: S.school_name, short_name: S.school_name.replace(/^โรงเรียน/, '').trim().slice(0, 24) || S.school_name,
    description: S.tagline, lang: 'th', start_url: '/?source=app', scope: '/', display: 'standalone',
    background_color: '#ffffff', theme_color: theme,
    icons: [
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/img/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'ข่าวสาร', url: '/news' }, { name: 'ปฏิทินกิจกรรม', url: '/calendar' }, { name: 'บริการออนไลน์', url: '/portal' },
    ],
  }));
});

// ---------- API (ใช้กับแท็บข่าวหน้าแรก ช่องค้นหา และผู้ช่วย) ----------
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 90, standardHeaders: true, legacyHeaders: false });
r.use('/api', apiLimiter);

r.get('/api/news', (req, res) => {
  const cat = CATEGORIES.includes(req.query.cat) ? req.query.cat : '';
  const limit = Math.min(12, Math.max(1, parseInt(req.query.limit, 10) || 4));
  const rows = all(`SELECT id, title, category, excerpt, image, created_at FROM news WHERE published=1 ${cat ? 'AND category=?' : ''}
    ORDER BY created_at DESC LIMIT ?`, ...(cat ? [cat] : []), limit);
  res.set('Cache-Control', 'public, max-age=60').json({
    items: rows.map((n) => ({ id: n.id, title: n.title, category: n.category, excerpt: n.excerpt || '',
      image: n.image ? `/uploads/${n.image}` : null, date: thDate(n.created_at), url: `/news/${n.id}` })),
  });
});

r.get('/api/search', (req, res) => {
  const term = String(req.query.q || '').trim().slice(0, 60);
  if (term.length < 2) return res.json({ results: [] });
  const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
  const results = [
    ...all("SELECT title, url FROM menu_items WHERE active=1 AND url<>'' AND title LIKE ? ESCAPE '\\' LIMIT 4", like)
      .map((m) => ({ title: m.title, url: m.url, type: 'เมนู' })),
    ...all("SELECT title, url FROM services WHERE active=1 AND title LIKE ? ESCAPE '\\' LIMIT 3", like)
      .map((s) => ({ title: s.title, url: s.url, type: 'บริการออนไลน์' })),
    ...all("SELECT title, slug FROM pages WHERE published=1 AND title LIKE ? ESCAPE '\\' LIMIT 4", like)
      .map((p) => ({ title: p.title, url: `/p/${p.slug}`, type: 'หน้าเว็บ' })),
    ...staffLike(like, 4).map((s) => ({ title: s.name, url: `/p/${s.slug}#staff-${s.id}`, type: s.dept })),
    ...all("SELECT id, title, owner, award_date FROM awards WHERE published=1 AND (title LIKE ? ESCAPE '\\' OR people LIKE ? ESCAPE '\\') ORDER BY award_date DESC LIMIT 3", like, like)
      .map((a) => ({ title: a.title, url: `/awards/${a.id}`, type: `${AWARD_OWNERS[a.owner] || 'ผลงาน'}${a.award_date ? ` · พ.ศ. ${Number(a.award_date.slice(0, 4)) + 543}` : ''}` })),
    ...all("SELECT id, title, created_at FROM news WHERE published=1 AND title LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 5", like)
      .map((n) => ({ title: n.title, url: `/news/${n.id}`, type: `ข่าว · ${thDate(n.created_at)}` })),
  ];
  const seen = new Set();
  res.json({ results: results.filter((x) => !seen.has(x.url) && seen.add(x.url)).slice(0, 10) });
});

// ---------- หน้าแรก ----------
r.get('/', (req, res) => {
  const S = res.locals.S;
  // ส่วนต่าง ๆ ของหน้าแรกตามลำดับที่จัดไว้ในหลังบ้าน — อ่านข้อมูลเฉพาะส่วนที่แสดง
  const sections = homeSections(S.home_sections), on = new Set(sections.map((x) => x.k));
  const about = res.locals.nav.find((n) => n.en === 'About');
  const v = {
    // ผู้ดูแลดูตัวอย่างป๊อปอัปได้ที่ /?popup=<เลขที่>
    popup: /^\d+$/.test(req.query.popup || '') && sessionOf(req) ? previewPopup(req.query.popup) : currentPopup(),
    title: '', sections,
    applyUrl: S.admission_link || '/contact',
    aboutUrl: (about && (about.href || about.children?.[0]?.href)) || '/contact',
    slides: all('SELECT * FROM slides WHERE active=1 ORDER BY sort, id'),
    links: all('SELECT * FROM links ORDER BY sort, id'),
    depts: DEPTS, // งาน 4 ฝ่าย (แถวใต้เมนูลัด)
  };
  if (on.has('stats')) v.stats = all('SELECT * FROM stats ORDER BY sort, id');
  if (on.has('news')) Object.assign(v, {
    news: all('SELECT id, title, category, excerpt, image, created_at FROM news WHERE published=1 ORDER BY created_at DESC LIMIT 4'),
    cats: newsCats(), events: upcomingEvents(4),
  });
  if (on.has('programs')) Object.assign(v, {
    programs: all('SELECT * FROM programs ORDER BY sort, id LIMIT 4'), highlights: all('SELECT * FROM highlights ORDER BY sort, id LIMIT 6'),
  });
  // ผลงานทุกประเภทรวมเป็นรายการเดียว (ป้ายบอกว่าเป็นผลงานโรงเรียน ครู หรือนักเรียน)
  if (on.has('awards')) Object.assign(v, {
    awards: all(`SELECT * FROM awards WHERE published=1 ORDER BY ${AWARD_ORDER} LIMIT 8`).map(awardCard),
    awardCounts: Object.fromEntries(all('SELECT owner, COUNT(*) n FROM awards WHERE published=1 GROUP BY owner').map((x) => [x.owner, x.n])),
    owners: AWARD_OWNERS, awardLevels: AWARD_LEVELS, awardIcons: AWARD_ICONS,
  });
  if (on.has('journal')) Object.assign(v, { journal: journalIssues().slice(0, 6), journalName: journalName() }); // เล่มที่เผยแพร่แล้ว ใหม่สุดก่อน
  if (on.has('gallery')) Object.assign(v, {
    albums: all('SELECT * FROM albums WHERE published=1 ORDER BY album_date DESC, id DESC LIMIT 12').map(albumCard).filter((a) => a.image).slice(0, 6),
    gallery: all('SELECT * FROM gallery ORDER BY sort, id LIMIT 6'),
  });
  // เผยแพร่ผลงาน: ซ้าย = ผลงาน 1 นวัตกรรม 1 ห้องเรียน · ขวา = วิดีโอโรงเรียน
  if (on.has('works')) Object.assign(v, {
    innovations: all(`SELECT id, title, owner, grp, year FROM innovations WHERE published=1 ORDER BY ${INNOV_ORDER} LIMIT 6`), // บรรทัดเดียว 6 รายการ ≈ ความสูงวิดีโอ 4 รายการ
    videos: all(`SELECT id, title, url, video_date FROM videos WHERE published=1 ORDER BY ${VIDEO_ORDER} LIMIT 4`).map(videoCard).filter((x) => x.yt),
  });
  res.render('public/home', v);
});

// ---------- งาน 4 ฝ่าย: หน้าฝ่าย = เมนูของฝ่าย + ข่าวล่าสุดของฝ่าย (ฝ่ายบุคคล: ผู้บริหารและบุคลากรแต่ละกลุ่ม) ----------
function peopleSummary() {
  const headOf = (like) => one(`SELECT s.name, s.position, s.duty, s.image, p.slug FROM staff s JOIN pages p ON p.id=s.page_id
    WHERE s.active=1 AND s.is_head=1 AND p.published=1 AND p.layout='people' AND p.title LIKE ? LIMIT 1`, like);
  // กลุ่มบุคลากร = หน้าทำเนียบในหมวดเดียวกับหน้ารวมบุคลากร (ไม่มีหน้ารวม = ทุกหน้าทำเนียบ ยกเว้นผู้บริหาร/คณะกรรมการ)
  const index = one("SELECT menu_group g FROM pages WHERE published=1 AND layout='people-index' LIMIT 1");
  const groups = (index?.g
    ? all("SELECT id, title, slug FROM pages WHERE published=1 AND layout='people' AND menu_group=? ORDER BY sort, id", index.g)
    : all("SELECT id, title, slug FROM pages WHERE published=1 AND layout='people' AND title NOT LIKE '%ผู้บริหาร%' AND title NOT LIKE '%คณะกรรมการ%' ORDER BY sort, id"))
    .map((g) => ({ ...g, n: one('SELECT COUNT(*) c FROM staff WHERE page_id=? AND active=1', g.id).c,
      head: one('SELECT name, position, duty, image FROM staff WHERE page_id=? AND active=1 AND is_head=1', g.id) }))
    .filter((g) => g.n);
  return { director: headOf('%ผู้บริหาร%'), chair: headOf('%คณะกรรมการสถานศึกษา%'), groups,
    total: one("SELECT value FROM stats WHERE label LIKE '%ครู%' LIMIT 1")?.value ?? groups.reduce((s, g) => s + g.n, 0) };
}
r.get('/dept/:key', (req, res, next) => {
  const dept = deptOf(req.params.key);
  if (!dept) return next();
  const news = all(`SELECT id, title, created_at FROM news WHERE published=1 AND category IN (${dept.news.map(() => '?').join(',')})
    ORDER BY created_at DESC LIMIT 6`, ...dept.news);
  res.render('public/dept', { title: dept.title, dept, depts: DEPTS, links: deptLinks(dept.key), news,
    people: dept.key === 'personnel' ? peopleSummary() : null });
});

// ---------- เผยแพร่ผลงาน: ผลงาน 1 นวัตกรรม 1 ห้องเรียน (แยกตามปีการศึกษา) และวิดีโอโรงเรียน ----------
r.get('/innovations', (req, res) => {
  const years = [];
  for (const x of all(`SELECT * FROM innovations WHERE published=1 ORDER BY ${INNOV_ORDER}`)) {
    if (!years.length || years[years.length - 1].year !== x.year) years.push({ year: x.year, items: [] });
    years[years.length - 1].items.push({ ...x, files: docs(x.files), image: upl(x.image), ext: /^https?:\/\//i.test(x.link || '') });
  }
  res.render('public/innovations', { title: 'ผลงาน 1 นวัตกรรม 1 ห้องเรียน', years, editor: editorOf(req) });
});
r.get('/videos', (req, res) => {
  const list = all(`SELECT * FROM videos WHERE published=1 ORDER BY ${VIDEO_ORDER}`).map(videoCard).filter((x) => x.yt);
  const picked = list.find((x) => String(x.id) === String(req.query.v));
  const cur = picked || list[0] || null;
  res.render('public/videos', { title: picked ? picked.title : 'วิดีโอโรงเรียน', list, cur, editor: editorOf(req) });
});

// ---------- ข่าวสาร ----------
r.get('/news', (req, res) => {
  const cat = CATEGORIES.includes(req.query.cat) ? req.query.cat : '';
  const page = pageNo(req.query.page);
  const where = cat ? 'published=1 AND category=?' : 'published=1';
  const args = cat ? [cat] : [];
  const total = one(`SELECT COUNT(*) c FROM news WHERE ${where}`, ...args).c;
  const items = all(`SELECT id, title, category, excerpt, image, created_at FROM news WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  res.render('public/news', {
    title: cat ? `ข่าว${cat}` : 'ข่าวสารและประกาศ', items, cat, page, total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), categories: newsCats(),
  });
});

r.get('/news/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const item = one('SELECT * FROM news WHERE id=? AND published=1', req.params.id);
  if (!item) return next();
  const photos = item.drive_url ? await driveAlbum(item.drive_url) : null; // ภาพกิจกรรมจาก Google Drive
  const recent = all('SELECT id, title, image, created_at FROM news WHERE published=1 AND id<>? ORDER BY created_at DESC LIMIT 5', item.id);
  const related = all('SELECT id, title, category, excerpt, image, created_at FROM news WHERE published=1 AND category=? AND id<>? ORDER BY created_at DESC LIMIT 3',
    item.category, item.id);
  const ed = editorOf(req);
  res.render('public/article', { title: item.title, description: textOf(item.excerpt || item.body, 160), ogImage: upl(item.image),
    item: { ...item, body: withSrcset(item.body) }, recent, related, photos, editor: !!ed, csrf: ed?.csrf, shareUrl: `${baseUrl(req)}/news/${item.id}` });
});

// ---------- หน้าเว็บทั่วไป ----------
r.get('/p/:slug', (req, res, next) => {
  const page = one('SELECT * FROM pages WHERE slug=? AND published=1', req.params.slug);
  if (!page) return next();
  const siblings = page.menu_group
    ? all('SELECT title, slug FROM pages WHERE published=1 AND menu_group=? ORDER BY sort, id', page.menu_group) : [];
  // ทำเนียบบุคคล (ตั้งได้ที่ "รูปแบบหน้า"): หน้ารวม = การ์ดของหน้าทำเนียบในกลุ่มเมนูเดียวกัน, หน้าทำเนียบ = คนบนสุด + รายชื่อ
  let staff = null, depts = null;
  if (page.layout === 'people-index') {
    depts = all("SELECT id, title, slug, head_label FROM pages WHERE published=1 AND layout='people' AND COALESCE(menu_group,'')=? ORDER BY sort, id", page.menu_group || '')
      .map((d) => ({
        ...d,
        n: one('SELECT COUNT(*) c FROM staff WHERE page_id=? AND active=1', d.id).c,
        lead: one('SELECT name, image, is_head FROM staff WHERE page_id=? AND active=1 ORDER BY is_head DESC, sort, id LIMIT 1', d.id),
      }));
  } else if (page.layout === 'people') {
    const rows = all('SELECT * FROM staff WHERE page_id=? AND active=1 ORDER BY is_head DESC, sort, id', page.id);
    staff = rows[0]?.is_head ? { head: rows[0], members: rows.slice(1) } : { head: null, members: rows };
  }
  const editor = !!(staff || depts) && !!sessionOf(req); // ผู้ดูแลที่เข้าสู่ระบบอยู่ เห็นปุ่มเพิ่ม/แก้ไข
  res.render('public/page', { title: page.title, page: { ...page, body: withSrcset(page.body) }, siblings, staff, depts, editor });
});

// ---------- ผลงานและรางวัล ----------
const AWARDS_PAGE = 20;
r.get('/awards', (req, res) => {
  const owner = typeof req.query.owner === 'string' && Object.hasOwn(AWARD_OWNERS, req.query.owner) ? req.query.owner : '';
  const year = /^25\d\d$/.test(req.query.year || '') ? Number(req.query.year) : 0; // พ.ศ.
  const q = String(req.query.q || '').trim().slice(0, 60);
  const where = ['published=1'], args = [];
  if (year) { where.push('substr(award_date,1,4)=?'); args.push(String(year - 543)); }
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    where.push("(title LIKE ? ESCAPE '\\' OR people LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')");
    args.push(like, like, like);
  }
  // จำนวนในแต่ละแท็บนับตามปี/คำค้นที่เลือกอยู่
  const counts = Object.fromEntries(all(`SELECT owner, COUNT(*) n FROM awards WHERE ${where.join(' AND ')} GROUP BY owner`, ...args).map((x) => [x.owner, x.n]));
  if (owner) { where.push('owner=?'); args.push(owner); }
  const cond = where.join(' AND ');
  const total = one(`SELECT COUNT(*) c FROM awards WHERE ${cond}`, ...args).c;
  const pages = Math.max(1, Math.ceil(total / AWARDS_PAGE)), page = Math.min(pageNo(req.query.page), pages);
  const items = all(`SELECT * FROM awards WHERE ${cond} ORDER BY ${AWARD_ORDER} LIMIT ? OFFSET ?`, ...args, AWARDS_PAGE, (page - 1) * AWARDS_PAGE)
    .map((a) => ({ ...awardCard(a), excerpt: textOf(a.detail, 180) }));
  const years = all("SELECT DISTINCT substr(award_date,1,4) y FROM awards WHERE published=1 AND COALESCE(award_date,'')<>'' ORDER BY y DESC")
    .map((x) => Number(x.y) + 543);
  res.render('public/awards', {
    title: owner ? AWARD_OWNERS[owner] : 'ผลงานและรางวัล', items, total, page, pages, owner, year, q, counts, years,
    owners: AWARD_OWNERS, awardLevels: AWARD_LEVELS, awardIcons: AWARD_ICONS, editor: !!sessionOf(req),
  });
});

// รายละเอียดผลงาน: ข้อความ รูปภาพ วันที่ เวลา เอกสารแนบ (ผู้ดูแลเปิดดูผลงานที่ซ่อนอยู่ได้)
r.get('/awards/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const ed = editorOf(req);
  const a = one('SELECT * FROM awards WHERE id=?', req.params.id);
  if (!a || (!a.published && !ed)) return next();
  const photos = a.drive_url ? await driveAlbum(a.drive_url) : null;
  // ผลงานอื่น: ประเภทเดียวกันก่อน
  const more = all(`SELECT * FROM awards WHERE published=1 AND id<>? ORDER BY owner=? DESC, ${AWARD_ORDER} LIMIT 4`, a.id, a.owner).map(awardCard);
  res.render('public/award', {
    title: a.title, description: textOf(a.detail, 160) || [AWARD_OWNERS[a.owner], a.people].filter(Boolean).join(' · '),
    ogImage: awardCard(a).cover, a: { ...a, detail: withSrcset(a.detail) }, images: pics(a.images), files: docs(a.files), photos, more,
    owners: AWARD_OWNERS, awardLevels: AWARD_LEVELS, awardIcons: AWARD_ICONS, editor: !!ed, csrf: ed?.csrf, shareUrl: `${baseUrl(req)}/awards/${a.id}`,
  });
});

// ---------- วารสารรายเดือน (E-book) ----------
// ชั้นหนังสือ: เล่มที่เผยแพร่แล้ว (ผู้ดูแลเห็นเล่มที่กำลังรวบรวม/ซ่อนด้วย) + ลิงก์ฉบับย้อนหลังแบบเดิม
r.get('/journal', (req, res) => {
  const ed = editorOf(req), name = journalName(), cur = thisYm();
  res.render('public/journal', {
    title: name, css: 'ebook', name, list: journalIssues({ editor: !!ed }), sections: JOURNAL_SECTIONS,
    cur: { ym: cur, slug: ymSlug(cur), label: ymLabel(cur), release: releaseDay(cur),
      n: one("SELECT COUNT(*) c FROM journal_entries WHERE published=1 AND substr(entry_date,1,7)=?", cur).c },
    legacy: all('SELECT title, slug FROM pages WHERE published=1 AND menu_group=? AND length(body) > 80 ORDER BY sort, id', name), // ไม่รวมหน้าที่ยังว่าง
    editor: !!ed, csrf: ed?.csrf,
  });
});

r.get('/journal/:ym', async (req, res, next) => {
  const ym = slugYm(req.params.ym);
  if (!ym) return next();
  const ed = editorOf(req);
  const issue = issueOf(ym, { editor: !!ed });
  if (!issue && !ed) return next();
  if (issue?.link && !ed) return res.redirect(issue.link); // เล่มที่ทำไว้ที่อื่น (AnyFlip / PDF)
  const entries = entriesOf(ym);
  await Promise.all(entries.map(async (e) => { e.photos = e.drive_url ? (await driveAlbum(e.drive_url, { limit: 6, wait: 4000 }))?.photos || [] : []; }));
  const name = journalName(), label = ymLabel(ym);
  res.render('public/ebook', {
    title: `${name} ฉบับเดือน${label}`, css: 'ebook', name, ym, slug: ymSlug(ym), label, issue, entries, sections: JOURNAL_SECTIONS,
    release: releaseDay(ym), host: siteHost(req), editor: !!ed,
  });
});

// ---------- ปฏิทินกิจกรรม ----------
r.get('/calendar', (req, res) => {
  const now = nowUtc();
  const upcoming = all(`SELECT * FROM events WHERE published=1 AND ${EVENT_END_SQL} >= ? ORDER BY start_at LIMIT 300`, now).map(eventView);
  const past = all(`SELECT * FROM events WHERE published=1 AND ${EVENT_END_SQL} < ? ORDER BY start_at DESC LIMIT 30`, now).map(eventView);
  const months = [];
  for (const e of upcoming) {
    if (months.at(-1)?.key !== e.monthKey) months.push({ key: e.monthKey, label: `${e.start.monthLong} ${e.start.year}`, items: [] });
    months.at(-1).items.push(e);
  }
  res.render('public/calendar', { title: 'ปฏิทินกิจกรรม', months, past, host: siteHost(req) });
});

r.get('/calendar.ics', (req, res) => {
  const S = getSettings();
  const events = all("SELECT * FROM events WHERE published=1 AND start_at >= datetime('now', '-365 days') ORDER BY start_at");
  res.set('Cache-Control', 'public, max-age=900').type('text/calendar; charset=utf-8')
    .send(icsCalendar(events, { name: `ปฏิทินกิจกรรม ${S.school_name}`, host: siteHost(req), base: baseUrl(req) }));
});

r.get('/events/:id.ics', (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const e = one('SELECT * FROM events WHERE id=? AND published=1', req.params.id);
  if (!e) return next();
  res.type('text/calendar; charset=utf-8').attachment(`event-${e.id}.ics`)
    .send(icsCalendar([e], { name: getSettings().school_name, host: siteHost(req), base: baseUrl(req) }));
});

// ---------- คลังภาพกิจกรรม: อัลบั้มจาก Google Drive และข่าวที่มีภาพกิจกรรม ----------
const NEWS_ALBUMS = "published=1 AND image IS NOT NULL AND image NOT LIKE '%.pdf' AND (category='กิจกรรม' OR body LIKE '%wp-gallery%' OR COALESCE(drive_url,'')<>'')";
r.get('/gallery', (req, res) => {
  const per = 12, page = pageNo(req.query.page);
  const nAlbums = one('SELECT COUNT(*) c FROM albums WHERE published=1').c;
  const nNews = one(`SELECT COUNT(*) c FROM news WHERE ${NEWS_ALBUMS}`).c;
  const src = req.query.src === 'news' || !nAlbums ? 'news' : 'albums';
  const total = src === 'albums' ? nAlbums : nNews;
  const items = src === 'albums'
    ? all('SELECT * FROM albums WHERE published=1 ORDER BY album_date DESC, id DESC LIMIT ? OFFSET ?', per, (page - 1) * per).map(albumCard)
    : all(`SELECT id, title, image, created_at, body, drive_url FROM news WHERE ${NEWS_ALBUMS} ORDER BY created_at DESC LIMIT ? OFFSET ?`, per, (page - 1) * per)
      .map((n) => ({ id: n.id, href: `/news/${n.id}`, title: n.title, image: `/uploads/${n.image}`, date: n.created_at,
        n: (n.drive_url && driveSummary(n.drive_url)?.n) || (String(n.body).match(/<img\b/g) || []).length }));
  res.render('public/gallery', { title: 'ภาพกิจกรรม', items, src, nAlbums, nNews, page, total, pages: Math.max(1, Math.ceil(total / per)), editor: !!sessionOf(req) });
});

r.get('/gallery/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const a = one('SELECT * FROM albums WHERE id=? AND published=1', req.params.id);
  if (!a) return next();
  const photos = await driveAlbum(a.drive_url);
  const more = all('SELECT * FROM albums WHERE published=1 AND id<>? ORDER BY album_date DESC, id DESC LIMIT 4', a.id).map(albumCard);
  const ed = editorOf(req);
  res.render('public/album', { title: a.title, a, photos, more, editor: !!ed, csrf: ed?.csrf, drive: req.query.drive || '' });
});

// ---------- ศูนย์ข้อมูลสารสนเทศ ----------
r.get('/data', (req, res) => {
  const d = dataSummary();
  const yearScale = niceScale(Math.max(0, ...d.perYear.map((x) => x.n)));
  const maxN = Math.max(0, ...d.perYear.map((x) => x.n));
  const years = d.perYear.map((x, i, arr) => ({ ...x, pct: Math.round((x.n / yearScale.top) * 100),
    label: x.n === maxN || i === arr.length - 1, current: i === arr.length - 1 && x.year === new Date().getFullYear() + 543 }));
  const cats = all('SELECT category c, COUNT(*) n FROM news WHERE published=1 GROUP BY category ORDER BY n DESC, category');
  const catMax = Math.max(1, ...cats.map((c) => c.n));
  const counts = {
    pages: one('SELECT COUNT(*) c FROM pages WHERE published=1').c,
    albums: one("SELECT COUNT(*) c FROM news WHERE published=1 AND body LIKE '%wp-gallery%'").c,
    events: one('SELECT COUNT(*) c FROM events WHERE published=1').c,
    services: one('SELECT COUNT(*) c FROM services WHERE active=1').c,
  };
  res.render('public/data', {
    title: 'ศูนย์ข้อมูลสารสนเทศ', d, years, yearTicks: yearScale.ticks,
    cats: cats.map((c) => ({ ...c, pct: Math.round((c.n / catMax) * 100) })), counts,
  });
});

// ---------- เปิดเผยข้อมูลสาธารณะ (ITA / OIT) ----------
r.get('/ita', (req, res) => {
  const items = all("SELECT title, slug FROM pages WHERE published=1 AND slug LIKE 'oit-o%' ORDER BY sort, id")
    .map((p) => ({ ...p, code: p.slug.replace(/^oit-/, '').toUpperCase() }));
  const more = all("SELECT title, slug FROM pages WHERE published=1 AND menu_group=? AND slug NOT LIKE 'oit-o%' ORDER BY sort, id", OIT_GROUP);
  res.render('public/ita', { title: 'เปิดเผยข้อมูลสาธารณะ (ITA / OIT)', items, more });
});

// ---------- พอร์ทัล / ระบบบริการออนไลน์ ----------
// ระบบบริการออนไลน์แยกตามผู้ใช้ (หน้าพอร์ทัล และหมวดบริการออนไลน์ในเมนูทั้งหมด)
function serviceGroups() {
  const services = all('SELECT * FROM services WHERE active=1 ORDER BY sort, id');
  const forStudents = ['นักเรียน', 'ผู้ปกครอง'];
  return [
    { id: 'students', title: 'นักเรียนและผู้ปกครอง', en: 'Students & Parents', icon: 'graduation',
      items: services.filter((s) => forStudents.includes(s.audience)) },
    { id: 'staff', title: 'ครูและบุคลากร', en: 'Teachers & Staff', icon: 'users', items: services.filter((s) => s.audience === 'ครูและบุคลากร') },
    { id: 'public', title: 'บุคคลทั่วไป', en: 'Everyone', icon: 'globe',
      items: services.filter((s) => ![...forStudents, 'ครูและบุคลากร'].includes(s.audience)) },
  ].filter((g) => g.items.length);
}
r.get('/portal', (req, res) => {
  res.render('public/portal', { title: 'พอร์ทัลและระบบบริการออนไลน์', groups: serviceGroups() });
});

// ---------- เมนูทั้งหมด: หมวดจากเมนูหลัก (เมนูย่อยเป็นการ์ด) + บริการออนไลน์ + เมนูลัด ----------
// ปุ่ม "เมนูทั้งหมด" บนแถบเมนูเปิดเป็นหน้าต่างเต็มจอ (สคริปต์อ่าน /api/menu) · ไม่มีสคริปต์ = หน้า /menu
function allMenu(nav, S) {
  const link = (label, href) => ({ label, href, ext: /^https?:\/\//i.test(href || '') });
  const cats = nav.filter((n) => n.children).map((n, i) => ({
    id: `am-${i + 1}`, label: n.label, en: n.en,
    cards: [{ title: n.label, links: [...(n.href ? [link(`${n.label} (ทั้งหมด)`, n.href)] : []), ...n.children.map((c) => link(c.label, c.href))] }],
  }));
  // งาน 4 ฝ่าย: การ์ดละฝ่าย (หน้าฝ่าย + เมนูของฝ่าย)
  cats.push({ id: 'am-dept', label: 'งาน 4 ฝ่าย', en: 'School Administration',
    cards: DEPTS.map((d) => ({ title: d.title, links: [link(`หน้า${d.title}`, deptUrl(d.key)), ...deptLinks(d.key)] })) });
  const svc = serviceGroups();
  if (svc.length) {
    cats.push({ id: 'am-svc', label: 'บริการออนไลน์ (e-Service)', en: 'Online Services',
      cards: svc.map((g) => ({ title: g.title, links: g.items.map((s) => link(s.title, s.url)) })) });
  }
  const seen = new Set();
  const quick = [...nav.filter((n) => !n.children && n.href).map((n) => link(n.label, n.href)),
    ...all('SELECT title, url FROM links ORDER BY sort, id').map((l) => link(l.title, l.url))]
    .filter((l) => l.href && !seen.has(l.href) && seen.add(l.href));
  if (quick.length) cats.push({ id: 'am-quick', label: 'เมนูลัด', en: 'Quick Links', cards: [{ title: 'เมนูลัด', links: quick }] });
  const social = [
    S.facebook && { icon: 'facebook', label: 'Facebook', href: S.facebook },
    S.youtube && { icon: 'youtube', label: 'YouTube', href: S.youtube },
    S.line_url && { icon: 'chat', label: 'LINE', href: S.line_url },
  ].filter(Boolean);
  return { school: S.school_name, schoolEn: S.school_name_en || '', phone: S.phone || '', social, cats };
}
r.get('/api/menu', (req, res) => {
  res.set('Cache-Control', 'public, max-age=60').json(allMenu(res.locals.nav, res.locals.S));
});
r.get('/menu', (req, res) => {
  res.render('public/menu', { title: 'เมนูทั้งหมด', menu: allMenu(res.locals.nav, res.locals.S) });
});

// ---------- หลักสูตรและการเรียนรู้ ----------
r.get('/academics', (req, res) => {
  const staffIndex = one("SELECT target FROM legacy_urls WHERE path='?id=364'")?.target;
  res.render('public/academics', {
    title: 'หลักสูตรและการเรียนรู้',
    programs: all('SELECT * FROM programs ORDER BY sort, id'),
    depts: all("SELECT title, slug FROM pages WHERE published=1 AND menu_group='บุคลากร' ORDER BY sort, id")
      .filter((p) => `/p/${p.slug}` !== staffIndex),
    news: all("SELECT id, title, category, excerpt, image, created_at FROM news WHERE published=1 AND category='วิชาการ' ORDER BY created_at DESC LIMIT 3"),
  });
});

// ---------- ค้นหา ----------
r.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  let news = [], pages = [], services = [], people = [], awards = [];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    news = all("SELECT id, title, excerpt, created_at FROM news WHERE published=1 AND (title LIKE ? ESCAPE '\\' OR excerpt LIKE ? ESCAPE '\\') ORDER BY created_at DESC LIMIT 30", like, like);
    pages = all("SELECT title, slug FROM pages WHERE published=1 AND title LIKE ? ESCAPE '\\' LIMIT 20", like);
    services = all("SELECT title, url FROM services WHERE active=1 AND title LIKE ? ESCAPE '\\' LIMIT 10", like);
    people = staffLike(like, 20);
    awards = all("SELECT id, title, owner, award_date FROM awards WHERE published=1 AND (title LIKE ? ESCAPE '\\' OR people LIKE ? ESCAPE '\\') ORDER BY award_date DESC LIMIT 20", like, like);
  }
  res.render('public/search', { title: 'ค้นหา', q, news, pages, services, people, awards, owners: AWARD_OWNERS });
});

// ---------- ติดต่อเรา ----------
const contactLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).render('public/contact', { title: 'ติดต่อเรา', ft: formToken(req, res), sent: false, prefill: '', error: 'ส่งข้อความบ่อยเกินไป กรุณาลองใหม่ภายหลัง' }) });

const TOPICS = { visit: 'ขอนัดหมายเยี่ยมชมโรงเรียน\nวันที่สะดวก: \nจำนวนผู้เยี่ยมชม: ' };
r.get('/contact', (req, res) => {
  res.render('public/contact', { title: 'ติดต่อเรา', ft: formToken(req, res), sent: req.query.sent === '1', prefill: TOPICS[req.query.topic] || '', error: '' });
});

r.post('/contact', contactLimiter, (req, res) => {
  const b = req.body || {};
  const view = (error) => res.status(400).render('public/contact', { title: 'ติดต่อเรา', ft: formToken(req, res), sent: false, prefill: '', error });
  if (!checkFormToken(req)) return view('เซสชันหมดอายุ กรุณาลองใหม่อีกครั้ง');
  if (b.website) return res.redirect('/contact?sent=1'); // honeypot: บอทกรอกช่องที่ซ่อนไว้
  const name = String(b.name || '').trim().slice(0, 100);
  const email = String(b.email || '').trim().slice(0, 120);
  const phone = String(b.phone || '').trim().slice(0, 30);
  const message = String(b.message || '').trim().slice(0, 3000);
  if (!name || !message) return view('กรุณากรอกชื่อและข้อความ');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return view('รูปแบบอีเมลไม่ถูกต้อง');
  if (!b.consent) return view('กรุณายืนยันการยินยอมให้เก็บข้อมูลส่วนบุคคลก่อนส่งข้อความ');
  db.prepare('INSERT INTO messages (name,email,phone,message) VALUES (?,?,?,?)').run(name, email, phone, message);
  res.redirect('/contact?sent=1');
});

export default r;
