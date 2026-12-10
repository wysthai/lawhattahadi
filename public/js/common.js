/* أدوات مشتركة بين الصفحات */
(function () {
  const offsetSamples = [];
  let offset = 0;

  window.serverNow = () => Date.now() + offset;
  window.syncClock = (serverTime) => {
    offsetSamples.push(serverTime - Date.now());
    if (offsetSamples.length > 9) offsetSamples.shift();
    // نستخدم أكبر عينة (أقل تأخير شبكة) لتقليل الانحراف
    offset = Math.max(...offsetSamples);
  };

  window.$ = (sel, root = document) => root.querySelector(sel);
  window.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  window.fmt = (n) => Number(n).toLocaleString('en-US');

  let toastTimer;
  window.toast = (msg, ms = 2600) => {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  };

  window.netBanner = (show, text = 'انقطع الاتصال… جارٍ إعادة الاتصال تلقائياً') => {
    let el = document.getElementById('netBanner');
    if (!el) { el = document.createElement('div'); el.id = 'netBanner'; document.body.appendChild(el); }
    el.textContent = text;
    el.classList.toggle('hidden', !show);
  };

  /* مؤقت دائري SVG */
  window.ringHTML = (id, size) => `
    <div class="ring" id="${id}" style="width:${size};height:${size}">
      <svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="44" fill="none" stroke-width="9"/>
      <circle class="bar" cx="50" cy="50" r="44" fill="none" stroke-width="9" stroke-dasharray="276.46" stroke-dashoffset="0"/></svg>
      <div class="num">0</div>
    </div>`;
  /** يحدّث المؤقت ويرجع الثواني المتبقية (عدد صحيح) */
  window.updateRing = (id, deadline, totalSec) => {
    const el = document.getElementById(id);
    if (!el) return null;
    const leftMs = Math.max(0, deadline - serverNow());
    const frac = totalSec > 0 ? Math.min(1, leftMs / (totalSec * 1000)) : 0;
    el.querySelector('.bar').setAttribute('stroke-dashoffset', String(276.46 * (1 - frac)));
    const sec = Math.ceil(leftMs / 1000);
    el.querySelector('.num').textContent = sec;
    el.classList.toggle('warn', sec <= 5);
    return sec;
  };

  window.CARD_INFO = {
    double: { icon: '<span class="ltr">×2</span>', name: 'ضاعف النقاط' },
    steal: { icon: '⚡', name: 'اسرق الدور' },
    friend: { icon: '🤝', name: 'استشر صاحب' },
  };
})();
