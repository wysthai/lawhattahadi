/* جوال الفريق */
(function () {
  // معرّف ثابت لهذا الجوال — به نرجّع الفريق بعد انقطاع النت أو تحديث الصفحة
  let token = localStorage.getItem('lt_token');
  if (!token || !/^[A-Za-z0-9_-]{8,64}$/.test(token)) {
    const a = new Uint8Array(16); crypto.getRandomValues(a);
    token = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('lt_token', token);
  }

  const socket = io({ reconnectionDelay: 500, reconnectionDelayMax: 3000 });
  let S = null;
  let me = null;
  let lastFinalKey = '';
  let lastCardsHTML = '';
  let confirmCard = null, confirmTimer = null;

  const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (_) {} };
  const goFullscreen = () => {
    const d = document.documentElement;
    if (!document.fullscreenElement && d.requestFullscreen) d.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    else if (!document.webkitFullscreenElement && d.webkitRequestFullscreen) d.webkitRequestFullscreen();
  };

  socket.on('connect', () => { netBanner(false); socket.emit('hello', { role: 'play', token }); });
  socket.on('disconnect', () => netBanner(true));
  socket.io.on('reconnect_attempt', () => netBanner(true));
  socket.on('toast', (m) => toast(m));
  socket.on('kicked', () => { toast('تم فك ربط هذا الجوال من الفريق'); });
  socket.on('state', (s) => { syncClock(s.now); S = s; me = s.myTeam; render(); });
  socket.on('fx', (e) => {
    if (me === null) return;
    if (e.type === 'buzz' && e.team === me) { vibrate([120, 60, 220]); SFX.buzz(me); }
    if (e.type === 'correct' && e.team === me) { vibrate([60, 40, 60, 40, 200]); SFX.correct(); }
    if (e.type === 'wrong' && e.team === me) { vibrate(500); SFX.wrong(); }
    if (e.type === 'card' && e.team === me) SFX.card();
    if (e.type === 'select') vibrate(40);
  });

  // ── اختيار الفريق ──
  $('#teamButtons').addEventListener('click', (e) => {
    const b = e.target.closest('.team-btn');
    if (!b || b.disabled) return;
    SFX.unlock();
    goFullscreen();
    socket.emit('play:join', { teamId: Number(b.dataset.team), token });
  });
  $('#leaveBtn').addEventListener('click', () => socket.emit('play:leave'));
  $('#fsBtn').addEventListener('click', goFullscreen);

  // ── الجرس ──
  const buzzer = $('#buzzer');
  buzzer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    SFX.unlock();
    goFullscreen();
    if (!S || me === null) return;
    if (buzzer.classList.contains('open')) {
      buzzer.classList.add('pressed');
      vibrate(80);
      socket.emit('play:buzz');
      setTimeout(() => buzzer.classList.remove('pressed'), 150);
    } else if (S.phase === 'lobby') {
      vibrate(60); SFX.click(); toast('الجرس شغال ✔ (تجربة)', 1200);
    } else {
      vibrate(25);
    }
  });
  buzzer.addEventListener('contextmenu', (e) => e.preventDefault());

  // ── بطاقات القوة (ضغطتين للتأكيد) ──
  $('#cardRow').addEventListener('click', (e) => {
    const b = e.target.closest('.card-btn');
    if (!b || b.disabled) return;
    const card = b.dataset.card;
    if (confirmCard === card) {
      clearTimeout(confirmTimer); confirmCard = null;
      socket.emit('play:card', { card });
      vibrate(60);
    } else {
      confirmCard = card;
      clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => { confirmCard = null; render(); }, 3000);
    }
    render();
  });

  // ── الرسم ──
  function render() {
    if (!S) return;
    const joined = me !== null;
    $('#joinView').classList.toggle('hidden', joined);
    $('#gameView').classList.toggle('hidden', !joined);
    if (!joined) return renderJoin();
    const t = S.teams[me];
    document.body.className = 't-' + t.color;
    $('#teamName').textContent = t.name;
    $('#teamScore').textContent = fmt(t.score);
    $('#leaveBtn').classList.toggle('hidden', S.phase !== 'lobby');

    const isFinal = S.phase.startsWith('final') || S.phase === 'winner';
    $('#buzzWrap').classList.toggle('hidden', isFinal);
    $('#cardRow').classList.toggle('hidden', isFinal);
    $('#finalPanel').classList.toggle('hidden', !isFinal);
    if (isFinal) { $('#statusLine').textContent = ''; renderFinal(); } else { lastFinalKey = ''; renderBuzzer(); renderCards(); }
  }

  function renderJoin() {
    document.body.className = '';
    $('#teamButtons').innerHTML = S.teams.filter((t) => t.active).map((t) => `
      <button class="team-btn t-${t.color}" data-team="${t.id}" ${t.taken ? 'disabled' : ''}>
        ${esc(t.name)}${t.taken ? '<small>محجوز</small>' : ''}</button>`).join('');
  }

  const teamName = (id) => (id === null || id === undefined ? '' : S.teams[id].name);

  function buzzerState() {
    const c = S.current;
    if (S.phase === 'lobby') return { cls: 'locked', label: 'جاهزين؟', sub: 'بانتظار المعلم يبدأ اللعبة', status: 'انضممتم ✔' };
    if (S.phase === 'board') {
      const picker = S.picker ?? S.turn;
      return { cls: 'locked', label: 'انتظر', sub: picker === me ? 'دوركم! اختاروا السؤال' : `${teamName(picker)} يختار السؤال`, status: picker === me ? '🎯 دوركم في الاختيار' : '' };
    }
    if (S.phase === 'reveal') {
      const r = c && c.result;
      return { cls: 'locked', label: 'انتهى', sub: r && r.correct ? `✔ ${teamName(r.team)} +${fmt(r.points)}` : 'انكشفت الإجابة', status: '' };
    }
    if (S.phase === 'question' && c) {
      if (c.lockedOut.includes(me)) return { cls: 'out', label: 'خرجتم', sub: 'إجابة خاطئة — انتظروا السؤال القادم', status: '' };
      if (c.buzzedTeam === me) return { cls: 'mine', label: 'دوركم!', sub: c.answerTimeUp ? 'انتهى الوقت' : '', countdown: 'answer', status: '🔔 أجيبوا بصوت عالٍ' };
      if (c.buzzedTeam !== null) return { cls: 'other', label: 'سبقوكم', sub: teamName(c.buzzedTeam), status: '' };
      if (c.buzzOpen) return { cls: 'open', label: 'اضغط!', sub: c.lockedOut.length ? 'فرصة للسرقة!' : '', status: c.doubled.includes(me) ? '×2 نقاطكم مضاعفة' : '' };
      return { cls: 'locked', label: 'انتهى الوقت', sub: 'تنكشف الإجابة الآن', status: '' };
    }
    return { cls: 'locked', label: 'انتظر', sub: '', status: '' };
  }

  let curBuzz = null;
  function renderBuzzer() {
    const b = buzzerState();
    curBuzz = b;
    buzzer.className = b.cls;
    $('#buzzLabel').textContent = b.label;
    if (!b.countdown) $('#buzzSub').textContent = b.sub;
    $('#statusLine').textContent = b.status;
  }

  function renderCards() {
    const t = S.teams[me];
    const c = S.current;
    const can = {
      double: S.phase === 'board' && !t.doubleArmed,
      steal: S.phase === 'board' && S.turn !== me && S.picker === null,
      friend: S.phase === 'question' && c && c.buzzedTeam === me && !c.answerTimeUp,
    };
    const html = Object.keys(CARD_INFO).map((k) => {
      const info = CARD_INFO[k];
      const used = !t.cards[k];
      const armed = k === 'double' && t.doubleArmed;
      let label = info.name;
      if (k === 'friend') label += ' +10ث';
      if (armed) label = 'مفعّلة للسؤال القادم';
      else if (used) label = 'مستخدمة';
      else if (confirmCard === k) label = 'اضغط للتأكيد';
      const cls = ['card-btn', used && !armed ? 'used' : '', armed ? 'armed' : '', confirmCard === k ? 'confirm' : ''].join(' ');
      const disabled = used || !can[k];
      return `<button class="${cls}" data-card="${k}" ${disabled ? 'disabled' : ''}><span class="ic">${info.icon}</span>${label}</button>`;
    }).join('');
    // نعيد البناء فقط عند التغيير حتى لا تضيع لمسة الإصبع
    if (html !== lastCardsHTML) { $('#cardRow').innerHTML = html; lastCardsHTML = html; }
  }

  function rankOf(id) {
    const ts = S.teams.filter((t) => t.joined).sort((a, b) => b.score - a.score);
    const my = S.teams[id].score;
    return 1 + ts.filter((t) => t.score > my).length;
  }

  function renderFinal() {
    const t = S.teams[me];
    const ft = S.final.teams[me];
    const key = [S.phase, ft.wagerSubmitted, ft.wager, ft.answerSubmitted, ft.answer, JSON.stringify(ft.judged), t.score, S.final.q, S.final.a].join('|');
    if (key === lastFinalKey) return;
    // لا نعيد بناء الحقل أثناء الكتابة
    const active = document.activeElement;
    if (active && active.closest && active.closest('#finalPanel') && ['finalWager', 'finalQuestion'].includes(S.phase) && lastFinalKey.split('|')[0] === S.phase) {
      const note = $('#finalNote');
      if (note) { note.textContent = S.phase === 'finalWager' ? (ft.wagerSubmitted ? `✔ رهانكم: ${fmt(ft.wager)} — تقدرون تعدّلونه` : '') : (ft.answerSubmitted ? '✔ تم الإرسال — تقدرون تعدّلون قبل انتهاء الوقت' : ''); note.className = 'ok-note'; }
      lastFinalKey = key;
      return;
    }
    lastFinalKey = key;
    const p = $('#finalPanel');
    const max = Math.max(0, t.score);
    if (S.phase === 'finalWager') {
      p.innerHTML = `<h2>🔥 الجولة الأخيرة</h2>
        <p>نقاطكم: <b>${fmt(t.score)}</b> — كم تراهنون؟ (0 إلى ${fmt(max)})</p>
        <input id="wagerIn" type="number" inputmode="numeric" min="0" max="${max}" value="${ft.wager ?? ''}" placeholder="0">
        <button class="big-btn" id="wagerBtn">ثبّت الرهان</button>
        <p id="finalNote" class="ok-note">${ft.wagerSubmitted ? `✔ رهانكم: ${fmt(ft.wager)} — تقدرون تعدّلونه` : ''}</p>`;
      $('#wagerBtn').onclick = () => {
        const v = Number($('#wagerIn').value);
        if (!Number.isInteger(v) || v < 0 || v > max) return toast(`اكتبوا رقماً من 0 إلى ${max}`);
        socket.emit('play:wager', { amount: v });
        $('#wagerIn').blur();
      };
    } else if (S.phase === 'finalQuestion') {
      p.innerHTML = `<div class="final-count" id="finalCount"></div>
        <div class="fq">${esc(S.final.q)}</div>
        <textarea id="ansIn" maxlength="200" placeholder="اكتبوا إجابتكم هنا">${esc(ft.answer ?? '')}</textarea>
        <button class="big-btn" id="ansBtn">أرسل الإجابة</button>
        <p id="finalNote" class="ok-note">${ft.answerSubmitted ? '✔ تم الإرسال — تقدرون تعدّلون قبل انتهاء الوقت' : ''}</p>
        <p>رهانكم: ${fmt(ft.wager ?? 0)}</p>`;
      $('#ansBtn').onclick = () => {
        const v = $('#ansIn').value.trim();
        if (!v) return toast('اكتبوا الإجابة أولاً');
        socket.emit('play:answer', { text: v });
        $('#ansIn').blur();
      };
    } else if (S.phase === 'finalJudge') {
      const j = ft.judged;
      p.innerHTML = `<h2>⚖️ التحكيم</h2>
        <p>إجابتكم:</p><div class="fq">${esc(ft.answer || '— لا إجابة —')}</div>
        <p>رهانكم: ${fmt(ft.wager ?? 0)}</p>
        ${j ? `<div class="${j.correct ? 'verdict-ok' : 'verdict-bad'}">${j.correct ? '✔ صح! +' : '✘ خطأ −'}${fmt(Math.abs(j.delta))}</div>` : '<p>بانتظار حكم المعلم…</p>'}`;
    } else if (S.phase === 'winner') {
      const r = rankOf(me);
      p.innerHTML = `<h2>${r === 1 ? '🏆 مبروك! أنتم الأبطال' : 'انتهت اللعبة'}</h2>
        <p>ترتيبكم</p><div class="rank-big">${r}</div><p>بمجموع ${fmt(t.score)} نقطة</p>`;
      if (r === 1) vibrate([100, 50, 100, 50, 300]);
    }
  }

  // ── عدّادات ──
  function loop() {
    requestAnimationFrame(loop);
    if (!S || me === null) return;
    if (curBuzz && curBuzz.countdown === 'answer' && S.current && S.current.answerDeadline && !S.current.answerTimeUp) {
      const sec = Math.max(0, Math.ceil((S.current.answerDeadline - serverNow()) / 1000));
      $('#buzzSub').textContent = `أجيبوا خلال ${sec} ث`;
    }
    if (S.phase === 'finalQuestion') {
      const el = $('#finalCount');
      if (el) {
        const sec = Math.max(0, Math.ceil((S.final.deadline - serverNow()) / 1000));
        el.textContent = `⏱ ${sec}`;
        el.classList.toggle('warn', sec <= 5);
      }
    }
  }
  requestAnimationFrame(loop);
})();
