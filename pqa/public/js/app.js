// เมนูมือถือ · ยืนยันก่อนส่ง/ลบ · เลือกปีการศึกษาแล้วเปลี่ยนหน้า
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.querySelector('.menu-btn'), nav = document.getElementById('nav');
  if (btn && nav) btn.addEventListener('click', () => { const open = nav.classList.toggle('open'); btn.setAttribute('aria-expanded', String(open)); });
  document.addEventListener('submit', (e) => {
    const f = e.target, b = e.submitter;
    const msg = (b && b.dataset.confirm) || f.dataset.confirm;
    if (msg && !window.confirm(msg)) e.preventDefault();
  });
  document.querySelectorAll('[data-autosubmit]').forEach((s) => s.addEventListener('change', () => s.form.submit()));
});
