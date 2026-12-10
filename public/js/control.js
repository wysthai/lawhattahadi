/* جوال المعلم */
(function () {
  const socket = io({ reconnectionDelay: 500, reconnectionDelayMax: 3000 });
  let S = null;
  let pin = localStorage.getItem('lt_pin') || '';
  let lastScoresKey = '';

  socket.on('connect', () => { netBanner(false); socket.emit('hello', { role: 'control', pin }); });
  socket.on('disconnect', () => netBanner(true));
  socket.on('toast', (m) => toast(m));
  socket.on('auth', (r) => {
    if (r.ok) { localStorage.setItem('lt_pin', pin); $('#pinErr').textContent = ''; }
    else { $('#pinErr').textContent = r.msg || 'الرمز غير صحيح'; localStorage.removeItem('lt_pin'); }
  });
  socket.on('state', (s) => { syncClock(s.now); S = s; render(); });

  $('#pinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    pin = $('#pinIn').value.trim();
    socket.emit('control:auth', { pin });
  });
  $('#logoutBtn').addEventListener('click', () => { localStorage.removeItem('lt_pin'); location.reload(); });

  const act = (type, extra = {}) => socket.emit('control:action', { type, ...extra });
  const team = (id) => S.teams[id];
  const tname = (id) => (id === null || id === undefined ? '—' : team(id).name);
  const PHASES = { lobby: 'الانتظار', board: 'اللوحة', question: 'سؤال مفتوح', reveal: 'كشف الإجابة', finalWager: 'الأخيرة: الرهان', finalQuestion: 'الأخيرة: السؤال', finalJudge: 'الأخيرة: التحكيم', winner: 'الفوز' };

  function render() {
    if (!S) return;
    $('#pinView').classList.toggle('hidden', S.authed);
    $('#mainView').classList.toggle('hidden', !S.authed);
    if (!S.authed) { setTimeout(() => $('#pinIn').focus(), 50); return; }
    $('#phaseTag').textContent = PHASES[S.phase] || S.phase;
    $('#panel').innerHTML = panelHTML();
    renderScores();
  }

  function panelHTML() {
    const joined = S.teams.filter((t) => t.joined);
    switch (S.phase) {
      case 'lobby':
        return `<div class="box stack"><h3>الفرق المنضمة</h3>
          <div class="chips">${S.teams.filter((t) => t.active).map((t) => `<span class="chip t-${t.color} ${t.joined ? '' : 'off'}">${esc(t.name)}${t.joined ? (t.connected ? ' ✔' : ' (منقطع)') : ''}</span>`).join('')}</div>
          <button class="btn btn-ok" data-act="start" ${joined.length ? '' : 'disabled'}>▶ ابدأ اللعبة</button>
          <p class="hint">عدد الفرق: ${S.settings.teamCount} — <a href="/settings" style="color:var(--gold)">غيّره من الإعدادات</a></p>
          <p class="hint">${joined.length ? `${joined.length} فرق جاهزة. الدور يبدأ من ${esc(joined[0].name)}.` : 'بانتظار انضمام فريق واحد على الأقل من /play'}</p></div>`;

      case 'board': {
        const picker = S.picker ?? S.turn;
        const rows = Math.max(...S.board.map((c) => c.cells.length));
        let grid = `<div class="mini-board" style="grid-template-columns:repeat(${S.board.length},1fr)">`;
        S.board.forEach((c) => { grid += `<div class="mh">${esc(c.name)}</div>`; });
        for (let r = 0; r < rows; r++) S.board.forEach((c, ci) => {
          const cell = c.cells[r];
          grid += cell ? `<button data-act="pick" data-cat="${ci}" data-idx="${r}" class="${cell.used ? 'used' : ''}" ${cell.left > 0 ? '' : 'disabled'}
            ${cell.used && cell.left > 0 ? `data-confirm="الرقم ${cell.points} في «${esc(c.name)}» انأخذ قبل. بيطلع سؤال جديد (متبقي ${cell.left}). متابعة؟"` : ''}>${cell.points}</button>` : '<div></div>';
        });
        grid += '</div>';
        return `<div class="box t-${team(picker).color}">
          <div class="turn-note">${S.picker !== null ? `⚡ ${esc(tname(S.picker))} سرق الدور` : `🎯 دور ${esc(tname(S.turn))}`} — اضغط السؤال الذي يختاره</div>
          ${grid}
</div>
          <div class="box"><button class="btn btn-pink" data-act="toFinal" data-confirm="الانتقال للجولة الأخيرة الآن؟ الأسئلة المتبقية لن تُلعب.">🔥 انتقل للجولة الأخيرة الآن</button></div>`;
      }

      case 'question': case 'reveal': {
        const c = S.current;
        const answering = c.buzzedTeam !== null;
        let who;
        if (S.phase === 'reveal') who = c.result && c.result.correct ? `<div class="who t-${team(c.result.team).color}">✔ ${esc(tname(c.result.team))} +${fmt(c.result.points)}</div>` : '<div class="who none">انكشفت الإجابة — لا نقاط</div>';
        else if (answering) who = `<div class="who t-${team(c.buzzedTeam).color}">🔔 ${esc(tname(c.buzzedTeam))} يجيب${c.doubled.includes(c.buzzedTeam) ? ' (×2)' : ''}</div>`;
        else if (c.buzzOpen) who = `<div class="who none">🔔 الأجراس مفتوحة${c.lockedOut.length ? ' للسرقة' : ''}…</div>`;
        else who = '<div class="who none">⏰ انتهى الوقت — الإجابة تنكشف تلقائياً</div>';
        const out = c.lockedOut.length ? `<p class="hint">خرج: ${c.lockedOut.map((id) => esc(tname(id))).join('، ')}</p>` : '';
        const x2 = c.doubled.length ? ` • ×2: ${c.doubled.map((id) => esc(tname(id))).join('، ')}` : '';
        return `<div class="box stack">
          <div class="qcard"><div class="qmeta">${esc(c.catName)} • ${c.points} نقطة${x2}</div>
            <div class="qq">${esc(c.q)}</div>
            <div class="qa"><small>الإجابة الصحيحة (لا تظهر على الشاشة${c.revealed ? ' — مكشوفة الآن' : ''})</small>${esc(c.a)}</div></div>
          ${who}
          ${S.phase === 'question' ? `<div class="timer" id="ctlTimer"></div>` : ''}${out}
          ${S.phase === 'question' ? `
          <div class="grid2">
            <button class="btn btn-ok" data-act="correct" ${answering ? '' : 'disabled'}>✔ صح</button>
            <button class="btn btn-bad" data-act="wrong" ${answering ? '' : 'disabled'}>✘ خطأ</button>
          </div>
          <div class="grid2">
            <button class="btn btn-gold" data-act="reveal">👁 اكشف الإجابة</button>
            <button class="btn btn-gray" data-act="skip" data-confirm="تخطي السؤال بدون كشف الإجابة؟">⏭ تخطَّ</button>
          </div>` : `<button class="btn btn-blue" data-act="next">➡ السؤال التالي${S.autoNextAt ? ' الآن' : ''}</button>
          ${S.autoNextAt ? `<div class="timer" id="autoNextTimer"></div><button class="btn btn-gray" data-act="holdNext">⏸ أوقف الانتقال التلقائي (للنقاش)</button>` : '<p class="hint">الانتقال التلقائي متوقف — اضغط «السؤال التالي» متى ما جهزت.</p>'}`}
        </div>`;
      }

      case 'finalWager':
        return `<div class="box stack"><h3>🔥 الجولة الأخيرة — الرهانات</h3>
          ${joined.map((t) => { const f = S.final.teams[t.id]; return `<div class="fj-row t-${t.color}"><div><div class="nm">${esc(t.name)}</div><div class="wg">النقاط: ${fmt(t.score)}</div></div><div class="ans">${f.wagerSubmitted ? fmt(f.wager) : '…'}</div><div></div></div>`; }).join('')}
          <div class="qcard"><div class="qmeta">السؤال (يظهر بعد الضغط)</div><div class="qq">${esc(S.final.q)}</div><div class="qa"><small>الإجابة</small>${esc(S.final.a)}</div></div>
          <button class="btn btn-ok" data-act="showFinal" ${joined.every((t) => S.final.teams[t.id].wagerSubmitted) ? '' : 'data-confirm="بعض الفرق لم تراهن بعد، وسيكون رهانها 0. متابعة؟"'}>▶ اعرض السؤال النهائي</button></div>`;

      case 'finalQuestion': case 'finalJudge': {
        const judging = S.phase === 'finalJudge';
        const allJudged = joined.every((t) => S.final.teams[t.id].judged);
        return `<div class="box stack"><h3>🔥 الجولة الأخيرة</h3>
          <div class="qcard"><div class="qq">${esc(S.final.q)}</div><div class="qa"><small>الإجابة${S.final.revealed ? ' — مكشوفة على الشاشة' : ''}</small>${esc(S.final.a)}</div></div>
          ${judging ? '' : '<div class="timer" id="ctlTimer"></div>'}
          ${joined.map((t) => {
            const f = S.final.teams[t.id];
            const j = f.judged;
            return `<div class="fj-row t-${t.color}"><div><div class="nm">${esc(t.name)}</div>
              <div class="ans">${f.answerSubmitted ? esc(f.answer) : '<span class="wg">— لا إجابة بعد —</span>'}</div>
              <div class="wg">الرهان: ${fmt(f.wager ?? 0)}${j ? ` • ${j.correct ? '✔' : '✘'} ${j.delta >= 0 ? '+' : ''}${fmt(j.delta)}` : ''}</div></div>
              ${judging ? `<button class="btn btn-ok ${j && j.correct ? 'sel' : ''}" data-act="judgeFinal" data-team="${t.id}" data-correct="1">✔</button>
              <button class="btn btn-bad ${j && !j.correct ? 'sel' : ''}" data-act="judgeFinal" data-team="${t.id}" data-correct="0">✘</button>` : '<div></div><div></div>'}</div>`;
          }).join('')}
          ${judging ? `<button class="btn btn-gold" data-act="revealFinal" ${S.final.revealed ? 'disabled' : ''}>👁 اكشف الإجابة على الشاشة</button>
            <button class="btn btn-pink" data-act="announce" ${allJudged ? '' : 'data-confirm="لم يتم الحكم على كل الفرق. إعلان الفائز الآن؟"'}>🏆 أعلن الفائز</button>`
            : '<button class="btn btn-gray" data-act="endFinal">⏹ أنهِ الوقت وابدأ التحكيم</button>'}
        </div>`;
      }

      case 'winner': {
        const r = joined.slice().sort((a, b) => b.score - a.score);
        return `<div class="box stack"><h3>🏆 النتيجة النهائية</h3>
          ${r.map((t, i) => `<div class="fj-row t-${t.color}"><div class="nm">${i + 1}. ${esc(t.name)}</div><div class="ans">${fmt(t.score)}</div><div></div></div>`).join('')}
          <p class="hint">لبدء لعبة جديدة استخدم «إعادة تعيين اللعبة» بالأسفل.</p></div>`;
      }
    }
    return '';
  }

  function renderScores() {
    const key = JSON.stringify(S.teams.map((t) => [t.active, t.score, t.joined, t.taken, t.connected, t.cards, t.doubleArmed]));
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#scoreRows');
    if (key === lastScoresKey || focused) return;
    lastScoresKey = key;
    $('#scoreRows').innerHTML = S.teams.filter((t) => t.active || t.joined).map((t) => {
      const cards = Object.keys(CARD_INFO).filter((k) => t.cards[k]).map((k) => CARD_INFO[k].icon).join(' ') || 'لا بطاقات';
      const st = !t.joined ? 'غير منضم' : `${t.connected ? 'متصل' : 'منقطع'} • بطاقات: ${cards}${t.doubleArmed ? ' • ×2 مفعّلة' : ''}`;
      return `<div class="score-row t-${t.color}">
        <div><div class="nm">${esc(t.name)}</div><div class="st">${st}</div></div>
        <div class="sc">${fmt(t.score)}</div>
        ${t.joined ? `<div class="adj">
          <button data-act="adjust" data-team="${t.id}" data-delta="-100">−100</button>
          <button data-act="adjust" data-team="${t.id}" data-delta="-50">−50</button>
          <button data-act="adjust" data-team="${t.id}" data-delta="50">+50</button>
          <button data-act="adjust" data-team="${t.id}" data-delta="100">+100</button>
          <input type="number" inputmode="numeric" id="set${t.id}" placeholder="قيمة">
          <button class="set" data-act="setScore" data-team="${t.id}">ضبط</button>
        </div>` : ''}
        ${t.taken ? `<button class="rel" data-act="release" data-team="${t.id}" data-confirm="فك ربط جوال ${esc(t.name)}؟ يقدر جوال آخر يدخل باسم الفريق ويحتفظ بنقاطه.">فك ربط الجوال</button>` : ''}
      </div>`;
    }).join('');
  }

  // كل الأزرار عبر data-act
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    if (b.dataset.confirm && !confirm(b.dataset.confirm)) return;
    const a = b.dataset.act;
    const tid = b.dataset.team !== undefined ? Number(b.dataset.team) : undefined;
    if (a === 'pick') return act('pick', { cat: Number(b.dataset.cat), idx: Number(b.dataset.idx) });
    if (a === 'adjust') return act('adjust', { teamId: tid, delta: Number(b.dataset.delta) });
    if (a === 'setScore') {
      const v = $('#set' + tid).value;
      if (v === '' || !Number.isFinite(Number(v))) return toast('اكتب رقماً أولاً');
      $('#set' + tid).value = '';
      b.blur();
      lastScoresKey = '';
      return act('setScore', { teamId: tid, value: Number(v) });
    }
    if (a === 'judgeFinal') return act('judgeFinal', { teamId: tid, correct: b.dataset.correct === '1' });
    if (a === 'release') return act('release', { teamId: tid });
    act(a);
  });
  $('#resetBtn').addEventListener('click', () => {
    if (!confirm('متأكد من إعادة تعيين اللعبة؟ ستضيع كل النقاط.')) return;
    act('reset', { releaseTeams: $('#releaseAll').checked });
    $('#releaseAll').checked = false;
  });

  function loop() {
    requestAnimationFrame(loop);
    const an = document.getElementById('autoNextTimer');
    if (an && S && S.autoNextAt) an.innerHTML = `ينتقل تلقائياً للوحة بعد <b>${Math.max(0, Math.ceil((S.autoNextAt - serverNow()) / 1000))}</b> ث`;
    const el = document.getElementById('ctlTimer');
    if (!el || !S) return;
    const c = S.current;
    let dl = null, label = '';
    if (S.phase === 'question' && c) {
      if (c.buzzedTeam !== null) { dl = c.answerDeadline; label = 'وقت الإجابة (ينتهي = خطأ)'; }
      else if (c.buzzOpen) { dl = c.buzzDeadline; label = 'الأجراس تُغلق بعد'; }
    } else if (S.phase === 'finalQuestion') { dl = S.final.deadline; label = 'الوقت المتبقي'; }
    if (!dl) { el.textContent = ''; return; }
    const sec = Math.max(0, Math.ceil((dl - serverNow()) / 1000));
    el.innerHTML = `${label} <b>${sec}</b> ث`;
  }
  requestAnimationFrame(loop);
})();
