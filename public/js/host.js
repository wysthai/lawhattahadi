/* شاشة العرض (البروجيكتور) */
(function () {
  const socket = io();
  let S = null;
  let qr = null;
  let lastStageHTML = '';
  let lastScoresHTML = '';
  const prevScores = {};
  let lastTickSec = null;

  // ── تفعيل الصوت (المتصفح يحتاج نقرة) ──
  const gate = $('#soundGate');
  gate.addEventListener('click', () => { SFX.unlock(); gate.classList.add('hidden'); SFX.join(); });
  $('#fsBtn').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'f' || e.key === 'F') $('#fsBtn').click(); });

  fetch('/api/qr').then((r) => r.json()).then((d) => { qr = d; render(); }).catch(() => {});

  socket.on('connect', () => { netBanner(false); socket.emit('hello', { role: 'host' }); });
  socket.on('disconnect', () => netBanner(true));
  socket.on('toast', (m) => toast(m));
  socket.on('state', (s) => { syncClock(s.now); S = s; render(); });
  socket.on('fx', onFx);

  const team = (id) => S.teams[id];
  const tcls = (id) => 't-' + team(id).color;

  // ── الأحداث والأصوات ──
  function flash(html, cls, teamId, ms = 1600) {
    const d = document.createElement('div');
    d.className = 'flash';
    d.innerHTML = `<div class="${cls} ${teamId != null ? tcls(teamId) : ''}">${html}</div>`;
    document.body.appendChild(d);
    setTimeout(() => d.remove(), ms);
  }
  function onFx(e) {
    if (!S) return;
    switch (e.type) {
      case 'buzz': SFX.buzz(e.team); flash(`🔔 ${esc(team(e.team).name)}`, 'f-buzz', e.team); break;
      case 'correct': SFX.correct(); flash(`✔ صح!<small>+${fmt(e.points)} ${esc(team(e.team).name)}</small>`, 'f-ok', null); break;
      case 'wrong': SFX.wrong(); flash(`✘ خطأ${e.points ? `<small>−${fmt(e.points)}${e.steal ? ' • فرصة للسرقة!' : ''}</small>` : ''}`, 'f-bad', null); break;
      case 'card': SFX.card(); flash(`${CARD_INFO[e.card].icon} ${CARD_INFO[e.card].name}<small>${esc(team(e.team).name)}</small>`, 'f-card', e.team, 2000); break;
      case 'timeUp': SFX.timeUp(); break;
      case 'select': SFX.select(); break;
      case 'reveal': SFX.reveal(); break;
      case 'join': SFX.join(); break;
      case 'start': SFX.start(); break;
      case 'final': SFX.final(); break;
      case 'winner': SFX.fanfare(); confetti.start(); break;
      case 'reset': confetti.stop(); break;
    }
  }

  // ── الرسم ──
  function render() {
    if (!S) return;
    renderTop();
    const html = stageHTML();
    if (html !== lastStageHTML) { $('#stage').innerHTML = html; lastStageHTML = html; }
    renderScores();
    if (S.phase === 'winner') confetti.start(); else confetti.stop();
  }

  function renderTop() {
    let h = '';
    if (['board', 'question', 'reveal'].includes(S.phase) && S.turn !== null) {
      if (S.phase === 'board' && S.picker !== null) {
        h = `<div class="turn-pill steal ${tcls(S.picker)}">⚡ ${esc(team(S.picker).name)} سرق الدور ويختار السؤال</div>`;
      } else if (S.phase === 'board') {
        h = `<div class="turn-pill ${tcls(S.turn)}">🎯 دور ${esc(team(S.turn).name)} في اختيار السؤال</div>`;
      } else {
        h = `<div class="phase-pill">اختار السؤال: ${esc(team(S.current?.pickedBy ?? S.turn).name)}</div>`;
      }
    } else if (S.phase.startsWith('final')) h = `<div class="phase-pill">🔥 الجولة الأخيرة</div>`;
    else if (S.phase === 'lobby') h = `<div class="phase-pill">بانتظار انضمام الفرق…</div>`;
    $('#turnInfo').innerHTML = h;
  }

  function stageHTML() {
    switch (S.phase) {
      case 'lobby': return lobbyHTML();
      case 'board': return boardHTML();
      case 'question': case 'reveal': return questionHTML();
      case 'finalWager': return finalWagerHTML();
      case 'finalQuestion': return finalQuestionHTML();
      case 'finalJudge': return finalJudgeHTML();
      case 'winner': return winnerHTML();
    }
    return '';
  }

  function lobbyHTML() {
    return `<div class="lobby">
      <div class="qr-card"><div class="qr">${qr ? qr.svg : ''}</div><div class="url">${esc(qr ? qr.url : '')}</div></div>
      <div>
        <h1>امسحوا الكود وانضموا! 📱</h1>
        <div class="sub">كل فريق يختار لونه من الجوال، والمعلم يبدأ اللعبة.</div>
        <div class="lobby-teams">${S.teams.map((t) => `
          <div class="lobby-team t-${t.color} ${t.joined ? 'on' : ''}">${esc(t.name)}
            <small>${t.joined ? (t.connected ? '✔ جاهز' : '… منقطع') : 'بانتظار الانضمام'}</small></div>`).join('')}
        </div>
      </div>
    </div>`;
  }

  function boardHTML() {
    const rows = Math.max(...S.board.map((c) => c.cells.length));
    let h = `<div class="board" style="--cols:${S.board.length};--rows:${rows}">`;
    S.board.forEach((c) => { h += `<div class="cat-head">${esc(c.name)}</div>`; });
    for (let r = 0; r < rows; r++) {
      S.board.forEach((c, ci) => {
        const cell = c.cells[r];
        if (!cell) { h += '<div></div>'; return; }
        h += `<button class="cell ${cell.used ? 'used' : ''}" data-cat="${ci}" data-idx="${r}">${cell.points}</button>`;
      });
    }
    return h + '</div>';
  }

  function questionHTML() {
    const c = S.current;
    const x2 = c.doubled.map((id) => `<span class="badge-x2 ${tcls(id)}"><span class="ltr">×2</span> ${esc(team(id).name)}</span>`).join('');
    let ringLabel = '';
    if (c.buzzedTeam !== null) ringLabel = 'وقت الإجابة';
    else if (c.buzzOpen) ringLabel = 'الأجراس مفتوحة';
    let status = '';
    if (S.phase === 'reveal') {
      status = `<div class="answer-box"><small>الإجابة:</small>${esc(c.a)}</div>`;
      if (c.result && c.result.correct) status += `<div class="result-tag ok">✔ +${fmt(c.result.points)} ${esc(team(c.result.team).name)}</div>`;
      if (S.autoNextAt) status += `<div class="next-count">⏭ السؤال التالي خلال <b id="autoNext"></b></div>`;
    } else if (c.buzzedTeam !== null) {
      status = `<div class="status-big status-team ${tcls(c.buzzedTeam)}">🔔 ${esc(team(c.buzzedTeam).name)} يجيب الآن${c.answerTimeUp ? ' — انتهى الوقت!' : ''}</div>`;
    } else if (c.buzzOpen) {
      status = `<div class="status-big status-open">🔔 ${c.lockedOut.length ? 'فرصة للسرقة! اضغطوا الجرس' : 'الأجراس مفتوحة! اضغطوا الآن'}</div>`;
    } else {
      status = `<div class="status-big status-muted">⏰ ${c.lockedOut.length && c.lockedOut.length >= S.teams.filter((t) => t.joined).length ? 'لم يبقَ أحد' : 'انتهى الوقت'} — تنكشف الإجابة الآن…</div>`;
    }
    if (S.phase !== 'reveal') status += c.lockedOut.map((id) => `<span class="out-chip">${esc(team(id).name)}</span>`).join('');
    const showRing = S.phase === 'question';
    return `<div class="qview">
      <div class="qhead"><span class="cat">${esc(c.catName)}</span><span class="pts">${c.points} نقطة</span>${x2}</div>
      <div class="qbody">
        <div class="qtext">${esc(c.q)}</div>
        ${showRing ? `<div class="qside">${ringHTML('qRing', 'min(30vh, 17vw)')}<div class="ring-label">${ringLabel}</div></div>` : ''}
      </div>
      <div class="qstatus">${status}</div>
    </div>`;
  }

  function finalChips(key, doneText, waitText) {
    return `<div class="final-chips">${S.teams.filter((t) => t.joined).map((t) => {
      const done = S.final.teams[t.id][key];
      return `<div class="final-chip t-${t.color} ${done ? 'done' : ''}">${esc(t.name)}<small>${done ? doneText : waitText}</small></div>`;
    }).join('')}</div>`;
  }
  function finalWagerHTML() {
    return `<div><div class="final-title brand">🔥 الجولة الأخيرة 🔥</div>
      <div class="final-sub">كل فريق يكتب رهانه من جواله (من 0 إلى مجموع نقاطه)</div>
      ${finalChips('wagerSubmitted', '✔ تم الرهان', '… يفكر')}</div>`;
  }
  function finalQuestionHTML() {
    return `<div class="qview">
      <div class="qhead"><span class="cat">🔥 الجولة الأخيرة</span><span class="pts">الرهان</span></div>
      <div class="qbody"><div class="qtext final">${esc(S.final.q)}</div>
        <div class="qside">${ringHTML('qRing', 'min(30vh, 17vw)')}<div class="ring-label">اكتبوا إجاباتكم</div></div></div>
      <div class="qstatus">${finalChips('answerSubmitted', '✔ أرسل', '… يكتب').replace('final-chips', 'final-chips" style="margin:0')}</div>
    </div>`;
  }
  function finalJudgeHTML() {
    const cards = S.teams.filter((t) => t.joined).map((t) => {
      const ft = S.final.teams[t.id];
      const j = ft.judged;
      return `<div class="judge-card t-${t.color} ${j ? (j.correct ? 'ok' : 'bad') : ''}">
        <h3>${esc(t.name)}</h3>
        <div class="ans">${j ? esc(ft.answer || '— لا إجابة —') : '🤫 ؟'}</div>
        <div class="wag">${j ? `الرهان: ${fmt(ft.wager || 0)}` : 'بانتظار الحكم'}</div>
        ${j ? `<div class="verdict">${j.correct ? '✔ +' : '✘ −'}${fmt(Math.abs(j.delta))}</div>` : ''}
      </div>`;
    }).join('');
    return `<div class="qview" style="grid-template-rows:auto auto 1fr">
      <div class="qhead"><span class="cat">🔥 الجولة الأخيرة</span></div>
      <div class="qtext final" style="font-size:2.6vw;padding:1.5vh 2vw;height:auto">${esc(S.final.q)}</div>
      <div>${S.final.a ? `<div style="text-align:center;margin-bottom:1.5vh"><span class="answer-box"><small>الإجابة:</small>${esc(S.final.a)}</span></div>` : ''}
      <div class="judge-grid">${cards}</div></div>
    </div>`;
  }
  function ranking() {
    const ts = S.teams.filter((t) => t.joined).sort((a, b) => b.score - a.score);
    let rank = 0, prev = null;
    return ts.map((t, i) => { if (t.score !== prev) { rank = i + 1; prev = t.score; } return { ...t, rank }; });
  }
  function winnerHTML() {
    const r = ranking();
    if (!r.length) return '<div class="winner"><h1>انتهت اللعبة</h1></div>';
    const winners = r.filter((t) => t.rank === 1);
    const title = winners.length > 1 ? `تعادل! 🏆 ${winners.map((w) => esc(w.name)).join(' و ')}` : `🏆 الفائز: ${esc(winners[0].name)}`;
    // ترتيب المنصة: الثاني، الأول، الثالث، الرابع
    const order = [r[1], r[0], r[2], r[3]].filter(Boolean);
    return `<div class="winner"><h1 class="brand">${title}</h1>
      <div class="podium">${order.map((t, i) => `<div class="pod r${t.rank} t-${t.color}" style="animation-delay:${0.3 + i * 0.25}s">
        <div class="name">${esc(t.name)}</div><div class="score">${fmt(t.score)}</div><div class="block">${t.rank}</div></div>`).join('')}</div></div>`;
  }

  function renderScores() {
    const ts = S.teams.filter((t) => t.joined);
    const c = S.current;
    const html = ts.length ? ts.map((t) => {
      const cls = [
        't-' + t.color,
        S.turn === t.id && ['board', 'question', 'reveal'].includes(S.phase) ? 'turn' : '',
        c && c.buzzedTeam === t.id && S.phase === 'question' ? 'answering' : '',
        c && c.lockedOut.includes(t.id) && S.phase === 'question' ? 'out' : '',
      ].join(' ');
      const x2 = t.doubleArmed || (c && c.doubled.includes(t.id) && ['question', 'reveal'].includes(S.phase));
      return `<div class="score-card ${cls}" data-team="${t.id}">
        ${x2 ? '<div class="x2 ltr">×2</div>' : ''}
        <div><div class="nm">${esc(t.name)}</div>
          <div class="cards">${Object.keys(CARD_INFO).map((k) => `<span class="${t.cards[k] ? '' : 'used'}" title="${CARD_INFO[k].name}">${CARD_INFO[k].icon}</span>`).join('')}</div></div>
        <div class="sc">${fmt(t.score)}</div>
        ${t.connected ? '' : '<div class="off">منقطع</div>'}
      </div>`;
    }).join('') : '<div class="no-teams">لم ينضم أي فريق بعد — امسحوا الكود</div>';
    const box = $('#scores');
    box.style.setProperty('--n', Math.max(1, ts.length));
    if (html !== lastScoresHTML) { box.innerHTML = html; lastScoresHTML = html; }
    ts.forEach((t) => {
      if (prevScores[t.id] !== undefined && prevScores[t.id] !== t.score) {
        const el = box.querySelector(`[data-team="${t.id}"]`);
        if (el) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
      }
      prevScores[t.id] = t.score;
    });
  }

  // النقر على سؤال من الشاشة
  $('#stage').addEventListener('click', (e) => {
    const b = e.target.closest('.cell');
    if (!b || !S || S.phase !== 'board' || b.classList.contains('used')) return;
    socket.emit('host:pick', { cat: Number(b.dataset.cat), idx: Number(b.dataset.idx) });
  });

  // ── حلقة المؤقت ──
  function loop() {
    requestAnimationFrame(loop);
    if (!S) return;
    let sec = null;
    const c = S.current;
    if (S.phase === 'question' && c) {
      if (c.buzzedTeam !== null) sec = updateRing('qRing', c.answerDeadline, c.answerTotal);
      else if (c.buzzOpen) sec = updateRing('qRing', c.buzzDeadline, c.buzzTotal);
      else updateRing('qRing', 0, 1);
    } else if (S.phase === 'reveal' && S.autoNextAt) {
      const el = document.getElementById('autoNext');
      if (el) el.textContent = Math.max(0, Math.ceil((S.autoNextAt - serverNow()) / 1000));
    } else if (S.phase === 'finalQuestion') {
      sec = updateRing('qRing', S.final.deadline, S.config.FINAL_SECONDS);
    }
    if (sec !== null && sec !== lastTickSec && sec > 0 && sec <= 5) SFX.tick();
    lastTickSec = sec;
  }
  requestAnimationFrame(loop);

  // ── كونفيتي ──
  const confetti = (() => {
    const cv = $('#confetti');
    const ctx = cv.getContext('2d');
    let parts = [], running = false, raf = null;
    const colors = ['#ff3355', '#2e8bff', '#19d46b', '#ffd31a', '#ff2e93', '#00e5ff', '#ffffff'];
    function spawn(n) {
      for (let i = 0; i < n; i++) parts.push({
        x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * 0.5,
        w: 8 + Math.random() * 10, h: 10 + Math.random() * 14, vx: -2 + Math.random() * 4, vy: 3 + Math.random() * 5,
        r: Math.random() * 6, vr: -0.2 + Math.random() * 0.4, c: colors[(Math.random() * colors.length) | 0],
      });
    }
    function frame() {
      cv.width = innerWidth; cv.height = innerHeight;
      if (parts.length < 260) spawn(6);
      parts.forEach((p) => { p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vx += Math.sin(p.y / 60) * 0.05; });
      parts = parts.filter((p) => p.y < cv.height + 30);
      ctx.clearRect(0, 0, cv.width, cv.height);
      parts.forEach((p) => { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r))); ctx.restore(); });
      if (running) raf = requestAnimationFrame(frame);
    }
    return {
      start() { if (running) return; running = true; cv.width = innerWidth; cv.height = innerHeight; spawn(200); frame(); },
      stop() { running = false; cancelAnimationFrame(raf); parts = []; ctx.clearRect(0, 0, cv.width, cv.height); },
    };
  })();
})();
