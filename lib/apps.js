// ระบบย่อยที่อยู่ในโค้ดชุดเดียวกับเว็บโรงเรียน แต่เปิดที่ subdomain ของตัวเอง (ฐานข้อมูลและบัญชีบุคลากรชุดเดียวกัน)
//   PQA_URL ไม่ตั้ง = ใช้ชื่อเดียวกับ SITE_URL แต่ขึ้นต้นด้วย pqa. (https://www.bms.ac.th → https://pqa.bms.ac.th)
const site = String(process.env.SITE_URL || '').trim().replace(/\/+$/, '');
function originOf(raw) { try { return /^https?:\/\/[^/\s]+$/i.test(raw) ? new URL(raw).origin : ''; } catch { return ''; } }
function derive(sub) {
  const o = originOf(site);
  if (!o) return '';
  const u = new URL(o);
  u.hostname = `${sub}.${u.hostname.replace(/^www\./, '')}`;
  return u.origin;
}
export const APPS = {
  pqa: originOf(String(process.env.PQA_URL || '').trim().replace(/\/+$/, '')) || derive('pqa'),
};
export const appHost = (name) => (APPS[name] ? new URL(APPS[name]).hostname.toLowerCase() : '');
