// ตรวจโค้ดรุ่นนี้ก่อนใช้จริง — ระบบอัปเดตเว็บ (lib/updater.js) เรียกใช้กับ "สำเนา" ฐานข้อมูลใน DATA_PATH ชั่วคราวเท่านั้น
//   DATA_PATH=<โฟลเดอร์สำเนา> node scripts/selfcheck.mjs
// โหลดทุกโมดูล · ปรับโครงสร้างฐานข้อมูลและเติมค่าเริ่มต้นแบบเดียวกับตอนเปิดเว็บ · คอมไพล์เทมเพลตทุกไฟล์ — ผ่าน = exit 0
import fs from 'node:fs';
import path from 'node:path';

if (!process.env.DATA_PATH) {
  console.error('ต้องตั้ง DATA_PATH เป็นโฟลเดอร์สำเนาฐานข้อมูล (ห้ามชี้ไปที่ข้อมูลจริง)');
  process.exit(2);
}
const root = path.resolve(import.meta.dirname, '..');
const js = (dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(root, dir, f));

const { seedDefaults } = await import('../lib/seed.js');
seedDefaults();
for (const f of [...js('lib'), ...js('routes')]) await import(f);

const ejs = (await import('ejs')).default;
const views = path.join(root, 'views');
let n = 0;
for (const f of fs.readdirSync(views, { recursive: true })) {
  if (!String(f).endsWith('.ejs')) continue;
  const file = path.join(views, f);
  ejs.compile(fs.readFileSync(file, 'utf8'), { filename: file, views: [views] });
  n++;
}
console.log(`ผ่าน: โมดูลและฐานข้อมูลสำเนา · เทมเพลต ${n} ไฟล์`);
process.exit(0); // บางโมดูลตั้งเวลาทำงานเบื้องหลังไว้ — ออกทันที
