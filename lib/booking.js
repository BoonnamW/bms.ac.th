// ระบบจองห้องประชุม — ครูและบุคลากรส่งคำขอจากหน้า /meeting-rooms · เจ้าหน้าที่อนุมัติในหลังบ้าน
// เวลาทั้งหมดเป็นเวลาไทย: วันที่ 'YYYY-MM-DD' เวลา 'HH:MM' (เทียบเป็นข้อความได้ตรง ๆ)
// ผู้จองได้ลิงก์ลับ /meeting-rooms/b/<รหัส> ไว้ติดตามสถานะและยกเลิกเอง (ฐานข้อมูลเก็บเฉพาะค่าแฮชของรหัส)
import { db } from './db.js';
import { token, sha256 } from './helpers.js';

export const DAY_START = 7, DAY_END = 19; // ช่วงเวลาที่จองได้ 07:00–19:00 น.
const STEP = 30; // นาที
export const TIMES = [];
for (let m = DAY_START * 60; m <= DAY_END * 60; m += STEP) TIMES.push(`${String(m / 60 | 0).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
export const SLOTS = TIMES.length - 1; // ช่องละครึ่งชั่วโมงบนตารางเวลา
export const slotOf = (hhmm) => TIMES.indexOf(hhmm);
export const MAX_DAYS_AHEAD = 180;

export const STATUS = { pending: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ', cancelled: 'ยกเลิกแล้ว' };
const HOLDS = "status IN ('pending','approved')"; // รายการที่กันเวลาห้องไว้

// วันเวลาปัจจุบันตามเวลาไทย
export const todayTH = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
export const nowTH = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
export const validDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v); // กัน 2026-02-31
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const weekday = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'long' });

export const activeRooms = () => db.prepare('SELECT * FROM rooms WHERE active=1 ORDER BY sort, id').all();
export const dayBookings = (ymd) => db.prepare(`SELECT id, room_id, start_time, end_time, title, dept, status FROM bookings
  WHERE booking_date=? AND ${HOLDS} ORDER BY start_time`).all(ymd);

// รายการที่เวลาซ้อนกัน (ไม่นับรายการ exceptId)
export const clashes = (roomId, ymd, start, end, exceptId = 0) => db.prepare(`SELECT id, start_time, end_time, title, status FROM bookings
  WHERE room_id=? AND booking_date=? AND ${HOLDS} AND start_time < ? AND end_time > ? AND id<>? ORDER BY start_time`)
  .all(roomId, ymd, end, start, exceptId);

const str = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

// ตรวจข้อมูลจากฟอร์มจอง → { values, errors }
export function checkRequest(body) {
  const errors = [];
  const room = db.prepare('SELECT * FROM rooms WHERE id=? AND active=1').get(Number(body.room_id) || 0);
  const v = {
    room_id: room?.id || 0, booking_date: str(body.booking_date, 10), start_time: str(body.start_time, 5), end_time: str(body.end_time, 5),
    title: str(body.title, 150), name: str(body.name, 100), dept: str(body.dept, 120), phone: str(body.phone, 30),
    email: str(body.email, 120), attendees: Math.max(0, Math.min(9999, parseInt(body.attendees, 10) || 0)), needs: str(body.needs, 1000),
  };
  if (!room) errors.push('กรุณาเลือกห้องประชุม');
  if (!v.title) errors.push('กรุณากรอกชื่อการประชุม / กิจกรรม');
  if (!v.name) errors.push('กรุณากรอกชื่อผู้จอง');
  if (!v.phone) errors.push('กรุณากรอกเบอร์โทรศัพท์สำหรับติดต่อกลับ');
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.push('รูปแบบอีเมลไม่ถูกต้อง');
  const today = todayTH();
  if (!validDay(v.booking_date)) errors.push('กรุณาเลือกวันที่ใช้ห้อง');
  else if (v.booking_date < today) errors.push('เลือกวันที่ผ่านมาแล้วไม่ได้');
  else if (v.booking_date > addDays(today, MAX_DAYS_AHEAD)) errors.push(`จองล่วงหน้าได้ไม่เกิน ${MAX_DAYS_AHEAD} วัน`);
  const s = slotOf(v.start_time), e = slotOf(v.end_time);
  if (s < 0 || e < 0) errors.push(`กรุณาเลือกเวลาเริ่มและเวลาสิ้นสุด (${TIMES[0]}–${TIMES.at(-1)} น.)`);
  else if (e <= s) errors.push('เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่ม');
  else if (v.booking_date === today && `${v.booking_date} ${v.start_time}` < nowTH()) errors.push('เวลาเริ่มผ่านมาแล้ว กรุณาเลือกเวลาใหม่');
  if (room && room.capacity > 0 && v.attendees > room.capacity) errors.push(`${room.name} รับได้ไม่เกิน ${room.capacity} คน`);
  if (!errors.length) {
    const hit = clashes(v.room_id, v.booking_date, v.start_time, v.end_time);
    if (hit.length) errors.push(`ช่วงเวลานี้มีผู้จอง${room.name}แล้ว: ${hit.map((x) => `${x.start_time}–${x.end_time} น. (${STATUS[x.status]})`).join(', ')} — กรุณาเลือกเวลาหรือห้องอื่น`);
  }
  return { values: v, room, errors };
}

// บันทึกคำขอ → รหัสลับสำหรับลิงก์ติดตาม (แสดงให้ผู้จองครั้งเดียว)
export function createBooking(v, autoApprove) {
  const t = token(18);
  db.prepare(`INSERT INTO bookings (room_id, booking_date, start_time, end_time, title, name, dept, phone, email, attendees, needs, status, token, decided_by, decided_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.room_id, v.booking_date, v.start_time, v.end_time, v.title, v.name, v.dept, v.phone, v.email,
    v.attendees, v.needs, autoApprove ? 'approved' : 'pending', sha256(t), autoApprove ? 'อนุมัติอัตโนมัติ' : null, autoApprove ? nowTH() : null);
  return t;
}

export const byToken = (t) => (/^[\w-]{20,40}$/.test(String(t || ''))
  ? db.prepare('SELECT b.*, r.name room, r.building FROM bookings b LEFT JOIN rooms r ON r.id=b.room_id WHERE b.token=?').get(sha256(t)) : null);

// ผู้จองยกเลิกเองได้ ถ้ายังไม่ถึงเวลาเริ่ม
export const cancellable = (b) => ['pending', 'approved'].includes(b.status) && `${b.booking_date} ${b.start_time}` > nowTH();

export const pendingCount = () => db.prepare("SELECT COUNT(*) c FROM bookings WHERE status='pending' AND booking_date>=?").get(todayTH()).c;
