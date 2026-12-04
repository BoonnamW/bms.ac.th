// ค่าเริ่มต้นของส่วนต่าง ๆ ในหน้าเว็บ (เมนูหลัก ระบบบริการ หลักสูตร จุดเด่น เมนูลัด) — สร้างจากข้อมูลที่มีอยู่แล้ว
// เรียกหลังนำเข้าข้อมูล และทุกครั้งที่เปิดเซิร์ฟเวอร์: เติมเฉพาะส่วนที่ยังว่าง ไม่ทับสิ่งที่แก้ไขในหลังบ้าน
import { db, getSettings } from './db.js';
import { STAFF_GROUP, extractStaff } from './staff.js';
import { themeColors } from './colors.js';
import { legacyIssues } from './journal.js';
import { ytId } from './helpers.js';
import { DEPTS, deptUrl } from './depts.js';

// ชมพู–ขาวเป็นหลัก แซมเขียว: หลัก (ปุ่ม/ไฮไลต์) · รอง (ป้าย/ไอคอน) · เข้ม (หัวข้อ แถบบน ส่วนท้าย) · พื้นอ่อน
export const SCHOOL_COLORS = { primary: '#e01371', accent: '#357c53', dark: '#0a351d', soft: '#fef3f6' };

const one = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const isEmpty = (table) => !one(`SELECT 1 FROM ${table} LIMIT 1`);
// สร้างค่าเริ่มต้นแต่ละชุดครั้งเดียว — ถ้าเจ้าหน้าที่ลบทิ้งภายหลังจะไม่ถูกสร้างกลับมา (fn คืน false = ยังไม่มีข้อมูลต้นทาง ลองใหม่ครั้งหน้า)
function once(name, fn) {
  const key = `seeded_${name}`;
  if (one('SELECT 1 FROM settings WHERE key=?', key)) return;
  if (fn() === false) return;
  db.prepare("INSERT INTO settings (key,value) VALUES (?,'1') ON CONFLICT(key) DO UPDATE SET value='1'").run(key);
}
const decode = (s) => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// หน้าเว็บที่นำเข้าจาก WordPress (อ้างด้วยรหัสหน้าเดิม) → { title, url }
function wpPage(id) {
  const target = one('SELECT target FROM legacy_urls WHERE path=?', `?id=${id}`)?.target;
  if (!target?.startsWith('/p/')) return null;
  const p = one('SELECT title FROM pages WHERE slug=? AND published=1', target.slice(3));
  return p ? { title: p.title, url: target } : null;
}
const pageBySlug = (slug) => {
  const p = one('SELECT title FROM pages WHERE slug=? AND published=1', slug);
  return p ? { title: p.title, url: `/p/${slug}` } : null;
};
const newsCat = (cat, title = cat) =>
  (one('SELECT 1 FROM news WHERE published=1 AND category=? LIMIT 1', cat) ? { title, url: `/news?cat=${cat}` } : null);

// ---------- ระบบบริการออนไลน์ (จากหน้ารวมลิงก์ที่นำเข้าจากเมนู e-Service เดิม) ----------
const SERVICE_RULES = [
  [/ชำระ|ค่าบำรุง/, 'ผู้ปกครอง', 'card'], [/infirmary|พยาบาล/i, 'นักเรียน', 'heart'],
  [/ลดเวลาเรียน/, 'นักเรียน', 'book'], [/ภาพกิจกรรม/, 'ทั่วไป', 'image'],
  [/ซ่อม/, 'ครูและบุคลากร', 'wrench'], [/จองห้อง/, 'ครูและบุคลากร', 'calendar'],
  [/คำสั่ง/, 'ครูและบุคลากร', 'file'], [/สารสนเทศ/, 'ครูและบุคลากร', 'database'],
  [/นโยบาย|แผนงาน/, 'ครูและบุคลากร', 'chart'],
];
function seedServices() {
  if (!isEmpty('services')) return;
  const page = one("SELECT body FROM pages WHERE slug='online-services'");
  if (!page) return false;
  const ins = db.prepare('INSERT INTO services (title,subtitle,icon,url,audience,sort,active) VALUES (?,?,?,?,?,?,1)');
  let n = 0;
  for (const m of String(page.body).matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)) {
    const title = decode(m[2]).trim();
    const [, audience, icon] = SERVICE_RULES.find(([re]) => re.test(title)) || [null, 'ทั่วไป', 'monitor'];
    ins.run(title.slice(0, 80), '', icon, decode(m[1]), audience, ++n * 10);
  }
}

// ---------- เมนูหลัก (โครงสร้างแบบเว็บโรงเรียน: เกี่ยวกับ · ข่าวสาร · วิชาการ · นักเรียน · ข้อมูลสารสนเทศ) ----------
function seedMenu(S) {
  if (!isEmpty('menu_items')) return;
  const pick = (...xs) => xs.flat().filter(Boolean);
  const service = (kw) => {
    const s = one('SELECT title, url FROM services WHERE active=1 AND title LIKE ?', `%${kw}%`);
    return s ? { title: s.title, url: s.url } : null;
  };
  const about = S.wp_imported === '1'
    ? pick([379, 382, 898, 907, 903, 4732, 905, 364, 9328].map(wpPage))
    : all("SELECT title, slug FROM pages WHERE published=1 AND in_menu=1 AND menu_group='เกี่ยวกับเรา' ORDER BY sort, id")
      .map((p) => ({ title: p.title, url: `/p/${p.slug}` }));
  const tree = [
    { title: 'หน้าหลัก', en: 'Home', url: '/' },
    { title: 'เกี่ยวกับโรงเรียน', en: 'About', children: about },
    { title: 'ข่าวสาร', en: 'News', children: pick(
      { title: 'ข่าวสารทั้งหมด', url: '/news' },
      newsCat('ประชาสัมพันธ์', 'ข่าวประชาสัมพันธ์'), newsCat('ประกาศ'), newsCat('กิจกรรม', 'ข่าวกิจกรรม'),
      newsCat('รับสมัคร', 'ข่าวรับสมัครนักเรียน'), newsCat('รับสมัครงาน', 'ข่าวรับสมัครงาน'), newsCat('จัดซื้อจัดจ้าง', 'ประกาศจัดซื้อจัดจ้าง'),
      { title: 'ปฏิทินกิจกรรม', url: '/calendar' }, { title: 'ภาพกิจกรรม', url: '/gallery' },
      pageBySlug('journal-archive'), wpPage(9981)) },
    { title: 'วิชาการ', en: 'Academics', children: pick(
      { title: 'หลักสูตรและการเรียนรู้', url: '/academics' }, newsCat('วิชาการ', 'ข่าววิชาการ'),
      wpPage(3357), wpPage(9347), service('ลดเวลาเรียน')) },
    { title: 'นักเรียน', en: 'Student Life', children: pick(
      wpPage(4706), newsCat('ผลงานนักเรียน'), wpPage(4986),
      { title: 'รับสมัครนักเรียน', url: S.admission_link || '/news' },
      { title: 'บริการสำหรับนักเรียนและผู้ปกครอง', url: '/portal#students' }) },
    { title: 'ข้อมูลสารสนเทศ', en: 'Data Center', children: pick(
      { title: 'ศูนย์ข้อมูลสารสนเทศ (Data Center)', url: '/data' },
      { title: 'เปิดเผยข้อมูลสาธารณะ (ITA / OIT)', url: '/ita' },
      { title: 'ระบบบริการออนไลน์ (e-Service)', url: '/portal' }, wpPage(1935)) },
    { title: 'ติดต่อเรา', en: 'Contact', url: '/contact' },
  ];
  const ins = db.prepare('INSERT INTO menu_items (title,title_en,url,parent_id,sort,active) VALUES (?,?,?,?,?,1)');
  tree.forEach((t, i) => {
    if (t.children && !t.children.length) return;
    const { lastInsertRowid } = ins.run(t.title, t.en, t.url || '', 0, (i + 1) * 10);
    (t.children || []).forEach((c, k) => ins.run(c.title.slice(0, 120), '', c.url, Number(lastInsertRowid), (k + 1) * 10));
  });
}

// ---------- หลักสูตร และจุดเด่นของโรงเรียน (ข้อเท็จจริงจากเว็บเดิม — แก้ไขได้ในหลังบ้าน) ----------
function seedPrograms() {
  if (!isEmpty('programs')) return;
  const img = (cat, offset = 0) => one(`SELECT image FROM news WHERE published=1 AND category=? AND image IS NOT NULL
    AND image NOT LIKE '%.pdf' ORDER BY created_at DESC LIMIT 1 OFFSET ?`, cat, offset)?.image || null;
  const rows = [
    ['มัธยมศึกษาตอนต้น', 'Lower Secondary', 'ชั้นมัธยมศึกษาปีที่ 1–3 ตามหลักสูตรแกนกลางการศึกษาขั้นพื้นฐาน', img('ผลงานนักเรียน'), '/news?cat=วิชาการ'],
    ['มัธยมศึกษาตอนปลาย', 'Upper Secondary', 'ชั้นมัธยมศึกษาปีที่ 4–6 ตามหลักสูตรแกนกลางการศึกษาขั้นพื้นฐาน', img('ผลงานนักเรียน', 1), '/news?cat=วิชาการ'],
    ['กลุ่มสาระการเรียนรู้', 'Learning Areas', '8 กลุ่มสาระการเรียนรู้ และงานสนับสนุนการสอน', img('วิชาการ'), wpPage(364)?.url || '/academics'],
    ['กิจกรรมพัฒนาผู้เรียน', 'Student Development', 'กิจกรรม ค่าย ชุมนุม และโครงการพัฒนาผู้เรียน', img('กิจกรรม'), '/news?cat=กิจกรรม'],
  ];
  const ins = db.prepare('INSERT INTO programs (title,title_en,summary,image,link,sort) VALUES (?,?,?,?,?,?)');
  rows.forEach((r, i) => ins.run(...r, (i + 1) * 10));
}
function seedHighlights() {
  if (!isEmpty('highlights')) return;
  const rows = [
    ['สถานศึกษาขนาดใหญ่พิเศษ', 'เปิดสอนชั้น ม.1 – ม.6', 'building'],
    ['ก่อตั้ง พ.ศ. 2535', 'ประวัติการพัฒนากว่า 34 ปี', 'award'],
    ['พื้นที่ 35 ไร่', 'อาคารเรียน หอประชุม และสนามกีฬา', 'pin'],
    ['8 กลุ่มสาระการเรียนรู้', 'ครูและบุคลากร 98 คน', 'book'],
    ['บริการออนไลน์ (e-Service)', 'สำหรับนักเรียน ผู้ปกครอง และครู', 'monitor'],
    ['เปิดเผยข้อมูลสาธารณะ', 'ตามเกณฑ์การประเมิน ITA / OIT', 'shield'],
  ];
  const ins = db.prepare('INSERT INTO highlights (title,subtitle,icon,sort) VALUES (?,?,?,?)');
  rows.forEach((r, i) => ins.run(...r, (i + 1) * 10));
}

// ---------- เผยแพร่ผลงาน: ข้อมูลตั้งต้นจากเว็บไซต์ "ลดเวลาเรียน เพิ่มเวลารู้" (Google Sites ของโรงเรียน) ----------
const ACTIVE_SITE = 'https://sites.google.com/bms.ac.th/bmsactive-learning/หนาแรก';
const driveFile = (id) => `https://drive.google.com/file/d/${id}/view`;
// [ปีการศึกษา, ชื่อผลงาน, ห้อง/ระดับชั้น, คำอธิบาย, ลิงก์] — ปี 2569 ชื่อผลงานจากแผ่นพับ/วิดีโอของแต่ละห้อง · ปีก่อนหน้า: หน้ารวมของปีนั้น
const WORKS = [
  [2569, 'เบอร์เกอร์หมูชะมวง', 'ม.3/7', 'แผ่นพับนวัตกรรม', driveFile('1XZJ1-2szCEO-ZhPc3lbB9fRWjkc5Mfs2')],
  [2569, 'เส้นจันท์สะบัดซอส', 'ม.3/6', 'แผ่นพับนวัตกรรม', driveFile('1Pd9rhLHv6nHcPU9rA4jDRcH61_BPxtfF')],
  [2569, 'ข้าวเหนียวมะม่วง', 'ม.3/8', 'แผ่นพับนวัตกรรม', driveFile('1-yGjUDe2DnCENr3XRsL9jbNT34zP0GVM')],
  [2569, 'MAPRID HONEY JELLY', 'ม.2', 'วิดีโอนำเสนอนวัตกรรม', driveFile('1GKhgx4zqVhjQMlAKGhe5RrOsF_xc49fv')],
  [2569, 'นักเรียนนำเสนอนวัตกรรมของห้อง ม.1/1 – ม.1/8', 'ม.1', 'วิดีโอการนำเสนอของแต่ละห้อง พร้อมโฟลเดอร์ผลงาน', `${ACTIVE_SITE}/ปการศกษา-2569/69-ม-1`],
  [2569, 'แผ่นพับนวัตกรรม ม.6/1 ม.6/2 และ POV', 'ม.6', '', `${ACTIVE_SITE}/ปการศกษา-2569/69-ม-6`],
  [2568, 'นวัตกรรมสายชั้น ม.1 – ม.6', 'ม.1 – ม.6', '', `${ACTIVE_SITE}/ปการศกษา-2568`],
  [2567, 'นวัตกรรมสายชั้น ม.1 – ม.6', 'ม.1 – ม.6', '', `${ACTIVE_SITE}/ปการศกษา-2567`],
  [2566, 'ผลงาน 1 นวัตกรรม 1 ห้องเรียน ชั้น ม.1 – ม.6', 'ม.1 – ม.6',
    'ผลการประกวด — รางวัลชนะเลิศ: ม.3/4, ม.6/1 · รองชนะเลิศอันดับ 1: ม.3/5, ม.4/2 · รองชนะเลิศอันดับ 2: ม.1/4, ม.6/6', `${ACTIVE_SITE}/ปการศกษา-2566`],
  [2565, 'ผลงานนวัตกรรมแต่ละสายชั้น และภาพกิจกรรมเปิดบ้านวิชาการ 65', 'ม.1 – ม.6', '', `${ACTIVE_SITE}/ปการศกษา-2565`],
];
// [รหัส YouTube, ชื่อ (คำบรรยายใต้วิดีโอในเว็บไซต์เดิม), วันที่ (ไม่ทราบ = null), คำอธิบาย]
const VIDEOS = [
  ['8rSq9Ywox8s', 'กิจกรรม OPEN HOUSE 2026 Chanthaburi Creative City “จันทบุรีเมืองสร้างสรรค์”', '2026-09-01', 'ณ หอประชุม เอก วรรณทอง อนุสรณ์'],
  ['Z0CCFSu1gnQ', 'การแสดงพิธีเปิดกิจกรรม OPEN HOUSE 2025 “ศาสตร์พระราชา สู่การพัฒนาที่ยั่งยืน”', '2025-09-05', 'ณ หอประชุม เอก วรรณทอง อนุสรณ์'],
  ['U62MWBSXwFk', 'การแสดงพิธีเปิดกิจกรรม OPEN HOUSE 2024 “BMS SANDBOX” อัศจันท์ เบญจมาฯ', '2024-09-02', 'ณ หอประชุม เอก วรรณทอง อนุสรณ์'],
  ['3xzP5sLMkWM', 'ภาพบรรยากาศกิจกรรม OPEN HOUSE 2024 “BMS SANDBOX” อัศจันท์ เบญจมาฯ', '2024-09-02', ''],
  ['OpIE5zUvU_8', 'แนะนำโรงเรียนเบญจมานุสรณ์', null, ''],
  ['LAxwLO8mmPI', 'โรงเรียนเบญจมานุสรณ์แสดงผลงานกิจกรรมลดเวลาเรียน เพิ่มเวลารู้ : Active Learning ณ รายการบ่ายนี้มีคำตอบ | 9 MCOT HD', '2019-09-24', ''],
  ['sKToEUQtK5U', 'กิจกรรม “BMS ONLINE OPEN HOUSE 2021” (แบบออนไลน์ในช่วงสถานการณ์โควิด-19)', null, ''],
];
function seedWorks() {
  if (isEmpty('innovations')) {
    const ins = db.prepare('INSERT INTO innovations (year,title,grp,detail,link,sort) VALUES (?,?,?,?,?,?)');
    WORKS.forEach(([year, title, grp, detail, link], i) => ins.run(year, title, grp, detail, encodeURI(link), (i + 1) * 10));
  }
  if (isEmpty('videos')) {
    const ins = db.prepare('INSERT INTO videos (title,url,video_date,detail,sort) VALUES (?,?,?,?,?)');
    VIDEOS.forEach(([id, title, date, detail], i) => ins.run(title, `https://www.youtube.com/watch?v=${id}`, date, detail, (i + 1) * 10));
    // วิดีโอแนะนำโรงเรียนจากส่วนแนะนำโรงเรียนเดิม (เลิกใช้แล้ว) — ถ้าเคยตั้งไว้ ย้ายมาอยู่ในรายการวิดีโอ
    const tour = ytId(getSettings().tour_url);
    if (tour && !VIDEOS.some((v) => v[0] === tour)) ins.run('วิดีโอแนะนำโรงเรียน', `https://www.youtube.com/watch?v=${tour}`, null, '', 5);
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('works_site',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value IS NULL OR value=''")
    .run(encodeURI(ACTIVE_SITE));
}

// ---------- เมนูลัดใต้ภาพหน้าแรก: แทนชุดเดิมจากสคริปต์นำเข้า (เฉพาะเมื่อยังไม่ถูกแก้ไข) ----------
const OLD_LINKS = ['รับสมัครนักเรียน', 'บุคลากร', 'e-Service', 'เปิดเผยข้อมูล (ITA)', 'เบญจมาฯ สาร', 'ช่องทางร้องเรียน'];
function seedLinks(S) {
  const titles = all('SELECT title FROM links ORDER BY sort, id').map((r) => r.title);
  if (titles.length && titles.join('|') !== OLD_LINKS.join('|')) return; // เจ้าหน้าที่ปรับเองแล้ว หรือเป็นข้อมูลตัวอย่าง
  db.prepare('DELETE FROM links').run();
  const rows = [
    ['สมัครเรียน', 'Apply Now', 'graduation', S.admission_link || '/news?cat=รับสมัคร'],
    ['ปฏิทินกิจกรรม', 'School Calendar', 'calendar', '/calendar'],
    ['e-Service', 'บริการออนไลน์', 'monitor', '/portal'],
    ['ITA / OIT', 'ความโปร่งใส', 'shield', '/ita'],
    ['Data Center', 'ข้อมูลสารสนเทศ', 'database', '/data'],
    ['เบญจมาฯ สาร', 'วารสารโรงเรียน', 'book', '/journal'],
  ];
  const ins = db.prepare('INSERT INTO links (title,subtitle,icon,url,sort) VALUES (?,?,?,?,?)');
  rows.forEach((r, i) => ins.run(...r, i + 1));
}

// ---------- ตัวเลขหน้าแรก: ชื่อภาษาอังกฤษและไอคอน ----------
const STAT_META = {
  'นักเรียน': ['Students', 'users'], 'ครูและบุคลากร': ['Teachers & Staff', 'graduation'],
  'คุณครูและบุคลากร': ['Teachers & Staff', 'graduation'], 'ห้องเรียน': ['Classrooms', 'building'],
  'ปีแห่งการก่อตั้ง': ['Years Established', 'award'], 'รางวัลระดับชาติ': ['National Awards', 'award'],
};
function seedStatMeta() {
  const up = db.prepare('UPDATE stats SET label_en=?, icon=? WHERE id=?');
  for (const s of all('SELECT id, label FROM stats WHERE label_en IS NULL')) {
    const [en, icon] = STAT_META[s.label] || ['', 'star'];
    up.run(en, icon, s.id);
  }
}

// ---------- ทำเนียบบุคลากร: ย้ายตาราง "รูป + ชื่อ" ของหน้ากลุ่มสาระเดิมมาเป็นรายชื่อที่แก้ไขได้ ----------
function seedStaff() {
  const depts = all('SELECT id, body FROM pages WHERE menu_group=? AND title<>?', STAFF_GROUP, STAFF_GROUP);
  if (!depts.length) return false;
  const ins = db.prepare('INSERT INTO staff (name,position,duty,page_id,is_head,image,sort) VALUES (?,?,?,?,?,?,?)');
  const setBody = db.prepare('UPDATE pages SET body=? WHERE id=?');
  for (const d of depts) {
    if (one('SELECT 1 FROM staff WHERE page_id=? LIMIT 1', d.id)) continue;
    const { people, rest } = extractStaff(d.body || '');
    if (!people.length) continue;
    people.forEach((p, i) => ins.run(p.name, p.position, p.duty, d.id, p.head ? 1 : 0, p.photo || null, (i + 1) * 10));
    setBody.run(rest, d.id); // รายชื่อย้ายไปอยู่ในระบบแล้ว เหลือเฉพาะเนื้อหาอื่น (ถ้ามี)
  }
  // หน้ารวมที่เป็นเพียงรายการลิงก์ไปหน้ากลุ่มสาระ → แสดงเป็นการ์ดกลุ่มสาระแทน
  const index = one('SELECT id, body FROM pages WHERE menu_group=? AND title=?', STAFF_GROUP, STAFF_GROUP);
  if (index && /^\s*<ul>(\s*<li>\s*<a [^>]*href="\/p\/[\w-]+"[^>]*>[^<]*<\/a>\s*<\/li>)+\s*<\/ul>\s*$/.test(index.body || '')) setBody.run('', index.id);
}

// ---------- หน้าทำเนียบบุคคล: ตั้งรูปแบบหน้า + ย้ายรายชื่อจากหน้าเดิมที่เป็นรูปคน ----------
const PEOPLE_PAGES = [ // รหัสหน้าเดิม (WordPress) → ป้ายของคนบนสุด
  [903, 'ประธานกรรมการ'], // คณะกรรมการสถานศึกษา
  [907, 'ผู้อำนวยการโรงเรียน'], // ทำเนียบผู้บริหาร
  [4732, 'ประธานเครือข่าย'], // กรรมการเครือข่ายผู้ปกครอง
];
function seedPeoplePages() {
  const setLayout = db.prepare("UPDATE pages SET layout=?, head_label=COALESCE(NULLIF(head_label,''), ?) WHERE id=? AND COALESCE(layout,'')=''");
  for (const p of all('SELECT id, title FROM pages WHERE menu_group=?', STAFF_GROUP)) {
    if (p.title === STAFF_GROUP) setLayout.run('people-index', '', p.id);
    else setLayout.run('people', 'หัวหน้ากลุ่มสาระ', p.id);
  }
  const ins = db.prepare('INSERT INTO staff (name,position,duty,page_id,is_head,image,sort) VALUES (?,?,?,?,?,?,?)');
  for (const [wpId, label] of PEOPLE_PAGES) {
    const target = one('SELECT target FROM legacy_urls WHERE path=?', `?id=${wpId}`)?.target;
    const page = target?.startsWith('/p/') && one('SELECT id, body FROM pages WHERE slug=?', target.slice(3));
    if (!page) continue;
    setLayout.run('people', label, page.id);
    if (one('SELECT 1 FROM staff WHERE page_id=? LIMIT 1', page.id)) continue;
    const { people, rest } = extractStaff(page.body || '');
    people.forEach((p, i) => ins.run(p.name, p.position, p.duty, page.id, p.head ? 1 : 0, p.photo || null, (i + 1) * 10));
    const body = (people.length ? rest : page.body || '')
      .replace(/<p>\s*<strong>ผู้บริหารท่าน[^<]*<\/strong>\s*<\/p>\s*/g, '') // หัวข้อ "ผู้บริหารท่านแรก" ที่เหลือจากรายชื่อเดิม
      .replace(/^\s*<p>อยู่ระหว่างปรับปรุงข้อมูล<\/p>\s*$/, '');
    db.prepare('UPDATE pages SET body=? WHERE id=?').run(body, page.id);
  }
}

// ---------- วารสารรายเดือน (E-book) ----------
const JOURNAL = 'เบญจมาฯ สาร';
function seedJournal() {
  const set = db.prepare("INSERT INTO settings (key,value) VALUES ('journal_name',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  if (!getSettings().journal_name || getSettings().journal_name === 'วารสารโรงเรียน') set.run(JOURNAL);
  // ปุ่มลัดหน้าแรก และเมนูข่าวสาร → ชั้นหนังสือ /journal
  db.prepare("UPDATE links SET url='/journal' WHERE url='/p/journal-archive'").run();
  if (!one("SELECT 1 FROM menu_items WHERE url='/journal'")) {
    const news = one("SELECT id FROM menu_items WHERE parent_id=0 AND title_en='News'");
    if (news) {
      const at = one("SELECT sort FROM menu_items WHERE parent_id=? AND url='/p/journal-archive'", news.id)?.sort
        ?? one('SELECT COALESCE(MAX(sort), 0) + 10 m FROM menu_items WHERE parent_id=?', news.id).m;
      db.prepare("INSERT INTO menu_items (title,url,parent_id,sort,active) VALUES (?, '/journal', ?, ?, 1)").run(`${JOURNAL} (E-book รายเดือน)`, news.id, at - 5);
    }
  }
  // E-book รายเดือนที่ทำไว้ที่ AnyFlip / PDF (ลิงก์ "E-Book เดือน ... 25xx" ในหน้าเว็บเดิม) → เล่มลิงก์ภายนอกบนชั้นหนังสือ
  const ins = db.prepare("INSERT OR IGNORE INTO journal_issues (ym, status, link) VALUES (?, 'now', ?)");
  for (const p of all("SELECT body FROM pages WHERE body LIKE '%E-Book เดือน%' OR body LIKE '%E-book เดือน%'")) {
    for (const x of legacyIssues(p.body)) ins.run(x.ym, x.link);
  }
}
// ทำเนียบผู้บริหาร: เรียงจากผู้อำนวยการคนแรก คนปัจจุบันอยู่ท้ายสุด
function seedDirectorsOrder() {
  const target = one('SELECT target FROM legacy_urls WHERE path=?', '?id=907')?.target;
  if (!target?.startsWith('/p/')) return false;
  db.prepare("UPDATE pages SET head_last=1 WHERE slug=? AND layout='people'").run(target.slice(3));
}

// สีตั้งต้นชุดก่อน ๆ (เขียว–ชมพู) → ชมพู–ขาวแซมเขียว — ไม่เปลี่ยนถ้าเจ้าหน้าที่เลือกสีเองแล้ว
// เว็บที่ใช้สีเอง: บันทึกสีเข้ม/สีพื้นอ่อนที่คำนวณจากสีหลักไว้ ให้ฟอร์มตั้งค่าแสดงค่าที่ใช้อยู่จริง
const STOCK_COLORS = [['#1e6b4b', '#c73670'], ['#02934a', '#ec0b6d']];
function seedPalette() {
  const s = getSettings();
  const up = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  if (STOCK_COLORS.some(([p, a]) => s.primary === p && s.accent === a)) {
    for (const [k, v] of Object.entries(SCHOOL_COLORS)) up.run(k, v);
    return;
  }
  const c = themeColors(s);
  if (!s.dark) up.run('dark', c.dark);
  if (!s.soft) up.run('soft', c.soft);
}

// ---------- ผลงานและรางวัล: ชุดเริ่มต้นจากข่าวรางวัลของเว็บเดิม (ลิงก์ไปข่าวต้นทาง แก้ไข/เพิ่มได้ที่หลังบ้าน) ----------
const AWARDS = [ // [หัวข้อข่าวต้นทาง, ชื่อผลงาน, ประเภท, ระดับ, ผู้ได้รับ]
  ['รางวัลโรงเรียนต้นแบบลดเวลาเรียน - เพิ่มเวลารู้ : Active learning ระดับประเทศ',
    'รางวัลโรงเรียนต้นแบบ “ลดเวลาเรียน เพิ่มเวลารู้” (Active Learning)', 'school', 'ประเทศ', ''],
  ['รับรางวัล The Best of The Best ผลงานวิธีปฏิบัติที่เป็นเลิศ (Best Practice)',
    'รางวัล The Best of The Best ผลงานวิธีปฏิบัติที่เป็นเลิศ (Best Practice)', 'school', '', ''],
  ['รับโล่รางวัล “ระดับเพชร” โครงการสร้างเด็กและเยาวชนต้นแบบ รู้ รัก สามัคคี และสำนึกความเป็นไทย',
    'โล่รางวัลระดับเพชร โครงการสร้างเด็กและเยาวชนต้นแบบ รู้ รัก สามัคคี และสำนึกความเป็นไทย', 'school', '', ''],
  ['ร่วมแสดงความยินดีกับคุณครู ที่ได้รับการเลื่อนวิทยฐานะ ตามเกณฑ์ วPA', 'ครูได้รับการเลื่อนวิทยฐานะตามเกณฑ์ ว PA', 'teacher', '', ''],
  ['มอบช่อดอกไม้แสดงความยินดีเนื่องในโอกาสบุคลากรครูที่ได้รับการเลื่อนวิทยฐานะเป็นครูชำนาญการพิเศษ(คศ.3',
    'ครูได้รับการเลื่อนวิทยฐานะเป็นครูชำนาญการพิเศษ (คศ.3)', 'teacher', '', ''],
  ['รางวัลกรรมการและเลขานุการสถานศึกษาขั้นพื้นฐานดีเด่น', 'รางวัลกรรมการและเลขานุการสถานศึกษาขั้นพื้นฐานดีเด่น', 'teacher', '', ''],
  ['พิธีมอบโล่รางวัลและเกียรติบัตรข้าราชการครูและบุคลากรทางการศึกษา ประจำปี 2564',
    'โล่รางวัลและเกียรติบัตรข้าราชการครูและบุคลากรทางการศึกษา ประจำปี 2564', 'teacher', '', ''],
  ['ขอแสดงความยินดีกับเนื่องในโอกาสบุคลากรครูทั้ง4 ท่านได้รับการเลื่อนวิทยฐานะเป็นครูชำนาญการพิเศษ(คศ.3)',
    'ครู 4 ท่านได้รับการเลื่อนวิทยฐานะเป็นครูชำนาญการพิเศษ (คศ.3)', 'teacher', '', ''],
  ['พิธีมอบรางวัลยกย่องเชิดชูเกียรติผู้ประกอบวิชาชีพทางการศึกษา ประจำปี 2564',
    'รางวัลยกย่องเชิดชูเกียรติผู้ประกอบวิชาชีพทางการศึกษา ประจำปี 2564', 'teacher', '', ''],
  ['รางวัลเหรียญทอง ในการเเข่งขันกีฬาเปตอง ประเภทคู่ผสม กีฬาเยาวชนแห่งชาติ ครั้งที่ 39 ราชบุรีเกมส์',
    'เหรียญทอง กีฬาเปตอง ประเภทคู่ผสม กีฬาเยาวชนแห่งชาติ ครั้งที่ 39 “ราชบุรีเกมส์”', 'student', 'ประเทศ', ''],
  ['การแข่งขันงานศิลปหัตถกรรมนักเรียน ครั้งที่ 71 ปีการศึกษา 2566', 'การแข่งขันงานศิลปหัตถกรรมนักเรียน ครั้งที่ 71 ปีการศึกษา 2566', 'student', '', ''],
  ['เยาวชนต้นแบบเก่งและดี TO BE NUMBER ONE IDOL รุ่น 12', 'เยาวชนต้นแบบเก่งและดี TO BE NUMBER ONE IDOL รุ่น 12', 'student', '', ''],
  ['มอบเกียรติบัตรความดี เข็มเชิดชูเกียรติสภานักเรียนและมอบเกียรติบัตรห้องเรียนสีขาว',
    'เกียรติบัตรความดี เข็มเชิดชูเกียรติสภานักเรียน และห้องเรียนสีขาว', 'student', 'โรงเรียน', 'สภานักเรียน'],
  ['การแข่งขันจรวดขวดน้ำ ระดับประเทศครั้งที่ 18 รอบคัดเลือก', 'การแข่งขันจรวดขวดน้ำ ระดับประเทศ ครั้งที่ 18 (รอบคัดเลือก)', 'student', 'ประเทศ', ''],
  ['การแข่งขันเครื่องบินพลังยาง งานศิลปหัตถกรรมนักเรียนครั้งที่ 69', 'การแข่งขันเครื่องบินพลังยาง งานศิลปหัตถกรรมนักเรียน ครั้งที่ 69', 'student', '', ''],
  ['การแข่งขันงานศิลปหัตถกรรมนักเรียน ครั้งที่ 69 กลุ่มสาระการเรียนรู้ภาษาต่างประเทศ (ภาษาจีน)',
    'การแข่งขันงานศิลปหัตถกรรมนักเรียน ครั้งที่ 69 ภาษาต่างประเทศ (ภาษาจีน)', 'student', '', ''],
  ['งานศิลปหัตถกรรม ครั้งที่ 69 ระดับเขตพื้นที่การศึกษา สพม.17', 'งานศิลปหัตถกรรมนักเรียน ครั้งที่ 69 ระดับเขตพื้นที่การศึกษา', 'student', 'เขตพื้นที่', ''],
];
function seedAwards() {
  if (!isEmpty('awards')) return;
  const ins = db.prepare('INSERT INTO awards (title,owner,level,people,award_date,link,image) VALUES (?,?,?,?,?,?,?)');
  const norm = (t) => String(t).replace(/\s+/g, ' ').trim(); // หัวข้อข่าวเดิมบางข่าวมีช่องว่างแบบ &nbsp;
  const byTitle = new Map(all('SELECT id, title, image, created_at FROM news WHERE published=1').map((x) => [norm(x.title), x]));
  let n = 0;
  for (const [src, title, owner, level, people] of AWARDS) {
    const news = byTitle.get(norm(src));
    if (!news) continue;
    const day = new Date(`${news.created_at.replace(' ', 'T')}Z`).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
    ins.run(title, owner, level || null, people || null, day, `/news/${news.id}`, news.image);
    n++;
  }
  if (!n) return false; // ยังไม่มีข่าวต้นทาง (ยังไม่ได้นำเข้า) — ลองใหม่ครั้งหน้า
}
// รายละเอียดผลงานเดิมเป็นข้อความล้วน → ย่อหน้า HTML (ฟอร์มใหม่ใช้ตัวแก้ไขข้อความ)
function seedAwardsRich() {
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const up = db.prepare('UPDATE awards SET detail=? WHERE id=?');
  for (const a of all("SELECT id, detail FROM awards WHERE TRIM(COALESCE(detail,''))<>''")) {
    if (/<\/?(p|br|ul|ol|h[2-4]|strong|em|a)\b/i.test(a.detail)) continue; // เป็น HTML แล้ว
    up.run(a.detail.trim().split(/\n\s*\n/).map((x) => `<p>${esc(x.trim()).replace(/\r?\n/g, '<br>')}</p>`).join(''), a.id);
  }
}
// เมนูวารสารแบบเดิม (ฉบับย้อนหลัง · E-Book งานประชาสัมพันธ์) ซ้ำกับชั้นหนังสือ /journal ที่รวมเล่มเก่าและลิงก์หน้าเหล่านี้ไว้แล้ว
// → ซ่อนจากเมนู (หน้าเดิมยังเปิดได้ และเปิดเมนูกลับได้ที่ จัดเมนูและหน้าแรก)
function seedJournalMenuTidy() {
  if (!one("SELECT 1 FROM menu_items WHERE url='/journal' AND active=1")) return false;
  db.prepare("UPDATE menu_items SET active=0 WHERE parent_id<>0 AND url IN ('/p/journal-archive', '/p/2-2566')").run();
}
// เมนู "ผลงานและรางวัล" ในหมวดเกี่ยวกับโรงเรียน
function seedAwardsMenu() {
  if (one("SELECT 1 FROM menu_items WHERE url='/awards'")) return;
  const about = one("SELECT id FROM menu_items WHERE parent_id=0 AND title_en='About'");
  if (!about) return false;
  const last = one('SELECT COALESCE(MAX(sort), 0) m FROM menu_items WHERE parent_id=?', about.id).m;
  db.prepare("INSERT INTO menu_items (title,url,parent_id,sort,active) VALUES ('ผลงานและรางวัล','/awards',?,?,1)").run(about.id, last + 10);
}

// เมนูหลัก: หน้ารวมผลงานใต้ "วิชาการ" และหน้าวิดีโอใต้ "ข่าวสาร" (ต่อท้ายเมนูย่อย — ย้าย/ลบได้ที่หลังบ้าน)
function seedWorksMenu() {
  const top = (en) => one('SELECT id FROM menu_items WHERE parent_id=0 AND title_en=?', en);
  const acad = top('Academics'), news = top('News');
  if (!acad || !news) return false;
  const add = (parent, title, url) => {
    if (one('SELECT 1 FROM menu_items WHERE url=?', url)) return;
    const last = one('SELECT COALESCE(MAX(sort), 0) m FROM menu_items WHERE parent_id=?', parent).m;
    db.prepare('INSERT INTO menu_items (title,url,parent_id,sort,active) VALUES (?,?,?,?,1)').run(title, url, parent, last + 10);
  };
  add(acad.id, 'ผลงาน 1 นวัตกรรม 1 ห้องเรียน', '/innovations');
  add(news.id, 'วิดีโอโรงเรียน', '/videos');
}

// ---------- งาน 4 ฝ่าย: เมนูของแต่ละฝ่าย (ซ่อนจากแถบเมนูบน — หน้าแรกมีแถวการ์ด 4 ฝ่ายแทน) ----------
// วิชาการ: ย้ายเมนู "วิชาการ" เดิมจากแถบบนมาเป็นเมนูของฝ่าย · ฝ่ายอื่น: รวบรวมหน้าเดิมที่เกี่ยวข้อง
// [ชื่อเมนู, ลิงก์ หรือ p:<ชื่อหน้า> (ข้ามถ้าไม่มีหน้านั้น)]
const DEPT_MENUS = {
  academic: [['กลุ่มบริหารงานวิชาการ (โครงสร้างฝ่าย)', 'p:page-919']],
  budget: [
    ['ฝ่ายนโยบายและแผนงาน (โครงสร้างฝ่าย)', 'p:page-927'],
    ['แผนกลยุทธ์ / แผนพัฒนาคุณภาพการศึกษา', 'p:oit-o3'],
    ['แผนปฏิบัติการและการใช้งบประมาณประจำปี', 'p:oit-o6'],
    ['รายงานการกำกับติดตามการใช้งบประมาณ รอบ 6 เดือน', 'p:page-9343'],
    ['ประกาศจัดซื้อจัดจ้าง', '/news?cat=จัดซื้อจัดจ้าง'],
    ['ประกาศเกี่ยวกับการจัดซื้อจัดจ้างหรือการจัดหาพัสดุ', 'p:oit-o10'],
    ['ความก้าวหน้าการจัดซื้อจัดจ้างหรือการจัดหาพัสดุ', 'p:page-9199'],
    ['รายงานผลการจัดซื้อจัดจ้างหรือการจัดหาพัสดุประจำปี', 'p:oit-o11'],
    ['คู่มือการชำระค่าบำรุงการศึกษา', 'p:page-9392'],
  ],
  personnel: [
    ['ฝ่ายบริหารงานบุคคล (โครงสร้างฝ่าย)', 'p:page-923'],
    ['บุคลากรทั้งหมด', 'p:blog'],
    ['ทำเนียบผู้บริหาร', 'p:page-907'],
    ['คณะกรรมการสถานศึกษา', 'p:page-903'],
    ['ฝ่ายกิจการนักเรียน', 'p:page-921'],
    ['งานกิจการนักเรียน', 'p:page-4706'],
    ['แผนการบริหารและพัฒนาทรัพยากรบุคคล', 'p:oit-o16'],
    ['ประมวลจริยธรรมและการขับเคลื่อนจริยธรรม', 'p:oit-o17'],
    ['ข่าวรับสมัครงาน', '/news?cat=รับสมัครงาน'],
  ],
  general: [
    ['ฝ่ายบริหารทั่วไป (โครงสร้างฝ่าย)', 'p:page-925'],
    ['อาคารเรียนและสถานที่', 'p:page-905'],
    ['ข่าวประชาสัมพันธ์', '/news?cat=ประชาสัมพันธ์'],
    ['ประกาศ', '/news?cat=ประกาศ'],
    ['ปฏิทินกิจกรรม', '/calendar'],
    ['คู่มือหรือมาตรฐานการให้บริการ การปฏิบัติงานทั่วไป', 'p:page-9420'],
    ['ข้อมูลเชิงสถิติการให้บริการ', 'p:page-9389'],
    ['ช่องทางแจ้งเรื่องร้องเรียนการทุจริตและประพฤติมิชอบ', 'p:page-9377'],
    ['ติดต่อโรงเรียน / แผนที่', '/contact'],
  ],
};
function seedDepts() {
  const acad = one("SELECT id FROM menu_items WHERE parent_id=0 AND title_en='Academics'");
  if (!acad) return false;
  const hasPage = (slug) => one('SELECT 1 FROM pages WHERE slug=? AND published=1', slug);
  const ins = db.prepare('INSERT INTO menu_items (title,title_en,url,parent_id,sort,active) VALUES (?,?,?,?,?,?)');
  const addLinks = (parent, list) => {
    let sort = one('SELECT COALESCE(MAX(sort), 0) m FROM menu_items WHERE parent_id=?', parent).m;
    for (const [title, to] of list) {
      const url = to.startsWith('p:') ? (hasPage(to.slice(2)) ? `/p/${to.slice(2)}` : null) : to;
      if (url && !one('SELECT 1 FROM menu_items WHERE parent_id=? AND url=?', parent, url)) ins.run(title, '', url, parent, sort += 10, 1);
    }
  };
  // วิชาการ: ย้ายจากแถบเมนูบน (ไม่แสดงบนแถบ) มาเป็นเมนูของฝ่าย — เมนูย่อยเดิมอยู่ครบ
  db.prepare('UPDATE menu_items SET url=?, active=0 WHERE id=?').run(deptUrl('academic'), acad.id);
  addLinks(acad.id, DEPT_MENUS.academic);
  const last = one('SELECT COALESCE(MAX(sort), 0) m FROM menu_items WHERE parent_id=0').m;
  DEPTS.filter((d) => d.key !== 'academic').forEach((d, i) => {
    const top = one('SELECT id FROM menu_items WHERE parent_id=0 AND url=?', deptUrl(d.key))
      || { id: Number(ins.run(d.title, d.en, deptUrl(d.key), 0, last + (i + 1) * 10, 0).lastInsertRowid) };
    addLinks(top.id, DEPT_MENUS[d.key]);
  });
}

// ---------- ป๊อปอัปต้อนรับก่อนเข้าเว็บ (แก้ไข/ปิดได้ที่หลังบ้าน) ----------
function seedPopup() {
  if (!isEmpty('popups')) return;
  db.prepare("INSERT INTO popups (title,body,link_text,frequency,active,sort) VALUES (?,?,?,'session',1,10)").run(
    'ยินดีต้อนรับสู่โรงเรียนเบญจมานุสรณ์',
    'บัณฑิตย่อมฝึกตน — ติดตามข่าวสาร ปฏิทินกิจกรรม และบริการออนไลน์ของโรงเรียนได้ที่เว็บไซต์นี้',
    'ดูรายละเอียด');
}

// ---------- ค่าตั้งค่าเฉพาะของโรงเรียนที่เพิ่มมาภายหลัง (เติมเมื่อยังว่าง) ----------
function seedSettings() {
  const defaults = {
    agency: 'สำนักงานเขตพื้นที่การศึกษามัธยมศึกษาจันทบุรี ตราด',
    line_url: 'https://lin.ee/pIxU3Vr', // ช่องทางรับฟังความคิดเห็น/ร้องเรียน จากหน้าข้อมูลการติดต่อเดิม
    map_query: 'โรงเรียนเบญจมานุสรณ์ จันทบุรี',
  };
  const up = db.prepare("UPDATE settings SET value=? WHERE key=? AND (value IS NULL OR value='')");
  for (const [k, v] of Object.entries(defaults)) up.run(v, k);
}

export function seedDefaults() {
  const imported = getSettings().wp_imported === '1';
  db.exec('BEGIN');
  try {
    if (imported) once('settings', seedSettings);
    once('services', seedServices);
    once('menu', () => seedMenu(getSettings()));
    if (imported) {
      once('programs', seedPrograms);
      once('highlights', seedHighlights);
      once('works', seedWorks);
      once('depts', seedDepts);
      once('links', () => seedLinks(getSettings()));
      once('staff', seedStaff);
      once('people', seedPeoplePages);
      once('directors_last', seedDirectorsOrder);
      once('popup', seedPopup);
      once('awards', seedAwards);
      once('journal', seedJournal);
    }
    once('awards_menu', seedAwardsMenu);
    once('works_menu', seedWorksMenu);
    once('awards_rich', seedAwardsRich);
    once('journal_menu_tidy', seedJournalMenuTidy);
    once('palette', seedPalette);
    seedStatMeta();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
