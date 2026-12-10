/* صفحة الإعدادات (محمية برمز المعلم) */
(function () {
  const socket = io({ reconnectionDelay: 500, reconnectionDelayMax: 3000 });
  let S = null;
  let pin = localStorage.getItem('lt_pin') || '';

  socket.on('connect', () => { netBanner(false); socket.emit('hello', { role: 'control', pin }); });
  socket.on('disconnect', () => netBanner(true));
  socket.on('toast', (m) => toast(m));
  socket.on('auth', (r) => {
    if (r.ok) { localStorage.setItem('lt_pin', pin); $('#pinErr').textContent = ''; }
    else { $('#pinErr').textContent = r.msg || 'الرمز غير صحيح'; localStorage.removeItem('lt_pin'); }
  });
  socket.on('state', (s) => { S = s; render(); });

  $('#pinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    pin = $('#pinIn').value.trim();
    socket.emit('control:auth', { pin });
  });

  const LABEL = { 2: 'فريقان', 3: 'ثلاثة فرق', 4: 'أربعة فرق' };

  function render() {
    $('#pinView').classList.toggle('hidden', S.authed);
    $('#mainView').classList.toggle('hidden', !S.authed);
    if (!S.authed) return;
    const n = S.settings.teamCount;
    const locked = S.phase !== 'lobby';
    $('#countSeg').innerHTML = [2, 3, 4].map((k) => `
      <button data-count="${k}" class="${k === n ? 'sel' : ''}" ${locked && k !== n ? 'disabled' : ''}>${k}
        <small>${LABEL[k]}</small>
        <span class="dots">${S.teams.slice(0, k).map((t) => `<i class="t-${t.color}"></i>`).join('')}</span>
      </button>`).join('');
    $('#teamsPreview').innerHTML = S.teams.filter((t) => t.active).map((t) => `<span class="chip t-${t.color}">${esc(t.name)}${t.joined ? ' ✓' : ''}</span>`).join('');
    $('#lockNote').classList.toggle('hidden', !locked);
    $('#resetHere').classList.toggle('hidden', !locked);
  }

  $('#countSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-count]');
    if (!b || b.disabled || !S) return;
    const k = Number(b.dataset.count);
    if (k === S.settings.teamCount) return;
    const dropped = S.teams.filter((t) => t.id >= k && t.joined);
    if (dropped.length && !confirm(`سيُفصل: ${dropped.map((t) => t.name).join('، ')}. متابعة؟`)) return;
    socket.emit('control:action', { type: 'setTeamCount', count: k });
    toast(`تم: ${LABEL[k]}`);
  });
  $('#resetHere').addEventListener('click', () => {
    if (!confirm('إعادة تعيين اللعبة؟ ستضيع كل النقاط.')) return;
    socket.emit('control:action', { type: 'reset', releaseTeams: false });
  });
})();
