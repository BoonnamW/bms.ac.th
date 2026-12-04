// งาน 4 ฝ่าย (แถวใต้เมนูลัดหน้าแรก + หน้า /dept/<key>)
// แต่ละฝ่ายคือเมนูหลัก 1 รายการที่ลิงก์ไป /dept/<key> และตั้งไม่แสดงบนแถบเมนูบน — เมนูย่อยของรายการนั้นคือลิงก์ของฝ่าย
// (แก้ไข/เพิ่มลิงก์ได้ที่หลังบ้าน → เมนูหลัก)
import { db } from './db.js';

export const DEPTS = [
  { key: 'academic', title: 'ฝ่ายวิชาการ', en: 'Academic Affairs', icon: 'book',
    lead: 'หลักสูตร การจัดการเรียนรู้ ผลงานครูและนักเรียน', news: ['วิชาการ'], newsTitle: 'ข่าววิชาการล่าสุด' },
  { key: 'budget', title: 'ฝ่ายงบประมาณ', en: 'Budget & Planning', icon: 'chart',
    lead: 'แผนงาน งบประมาณ การจัดซื้อจัดจ้าง และการเงินของโรงเรียน', news: ['จัดซื้อจัดจ้าง'], newsTitle: 'ประกาศจัดซื้อจัดจ้างล่าสุด' },
  { key: 'personnel', title: 'ฝ่ายบุคคล', en: 'Personnel', icon: 'users',
    lead: 'ผู้บริหาร ครูและบุคลากร งานกิจการนักเรียน และการพัฒนาบุคลากร', news: ['รับสมัครงาน'], newsTitle: 'ข่าวรับสมัครงานล่าสุด' },
  { key: 'general', title: 'ฝ่ายบริหารทั่วไป', en: 'General Administration', icon: 'building',
    lead: 'อาคารสถานที่ ประชาสัมพันธ์ การบริการ และการติดต่อโรงเรียน', news: ['ประชาสัมพันธ์', 'ประกาศ'], newsTitle: 'ประชาสัมพันธ์และประกาศล่าสุด' },
];
export const deptUrl = (key) => `/dept/${key}`;
export const deptOf = (key) => DEPTS.find((d) => d.key === key) || null;

const topSql = db.prepare('SELECT id, title FROM menu_items WHERE parent_id=0 AND url=?');
const linksSql = db.prepare('SELECT title, url FROM menu_items WHERE parent_id=? AND active=1 ORDER BY sort, id');
// ลิงก์ของฝ่าย (เมนูย่อยของเมนูหลักที่ลิงก์ไปหน้าฝ่าย) — ยังไม่มีเมนูของฝ่าย = []
export function deptLinks(key) {
  const top = topSql.get(deptUrl(key));
  return top ? linksSql.all(top.id).map((l) => ({ label: l.title, href: l.url || '#', ext: /^https?:\/\//i.test(l.url || '') })) : [];
}
