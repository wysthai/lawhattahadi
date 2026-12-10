'use strict';
/**
 * لوحة التحدي — خادم اللعبة
 * كل حالة اللعبة هنا في السيرفر، والصفحات مجرد شاشات تعرضها وترسل الأوامر.
 */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3000;
const CONTROL_PIN = String(process.env.CONTROL_PIN || '1234');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, 'data', 'state.json');
const QUESTIONS_FILE = path.join(__dirname, 'questions.json');

const BUZZ_SECONDS = 15;    // مدة فتح الأجراس
const ANSWER_SECONDS = 15;  // مدة الإجابة بعد الضغط
const FRIEND_BONUS = 10;    // بطاقة "استشر صاحب"
const FINAL_SECONDS = 30;   // مدة كتابة إجابة الجولة الأخيرة
const FINAL_GRACE_MS = 1500; // سماحية تأخير الشبكة
const AUTO_REVEAL_SECONDS = 3; // كشف الإجابة تلقائياً بعد انتهاء وقت الأجراس بدون إجابة
const AUTO_NEXT_SECONDS = 8;   // الرجوع للوحة تلقائياً بعد كشف الإجابة

const TEAM_DEFS = [
  { id: 0, name: 'الفريق الأحمر', color: 'red' },
  { id: 1, name: 'الفريق الأزرق', color: 'blue' },
  { id: 2, name: 'الفريق الأخضر', color: 'green' },
  { id: 3, name: 'الفريق الأصفر', color: 'yellow' },
];

// ───────────────────────── بناء اللعبة ─────────────────────────
function loadQuestions() {
  return JSON.parse(fs.readFileSync(QUESTIONS_FILE, 'utf8'));
}
const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
// توافق مع حالة محفوظة من نسخة سابقة (خانة بسؤال واحد)
function normalizeCell(cell) {
  if (!Array.isArray(cell.pool)) { cell.pool = [{ q: cell.q, a: cell.a }]; cell.times = cell.used ? 1 : 0; delete cell.q; delete cell.a; }
  return cell;
}
const cellLeft = (cell) => cell.pool.length - cell.times;

function buildBoard() {
  const data = loadQuestions();
  const board = data.categories.map((cat) => {
    const levels = [...new Set(cat.questions.map((q) => q.points))].sort((a, b) => a - b);
    return {
      name: cat.name,
      cells: levels.map((p) => {
        // كل خانة فيها كل أسئلة هذا المستوى بترتيب عشوائي؛ كل اختيار يأخذ السؤال التالي
        const pool = shuffle(cat.questions.filter((q) => q.points === p).map((q) => ({ q: q.q, a: q.a })));
        return { points: p, pool, times: 0, used: false };
      }),
    };
  });
  const fin = pickRandom(data.finals);
  return { board, final: { q: fin.q, a: fin.a } };
}

const DEFAULT_SETTINGS = { teamCount: 4 };
const TEAM_COUNTS = [2, 3, 4];

function freshState(prev, releaseTeams = false) {
  const { board, final } = buildBoard();
  const settings = { ...DEFAULT_SETTINGS, ...(prev && prev.settings) };
  return {
    settings,
    phase: 'lobby', // lobby | board | question | reveal | finalWager | finalQuestion | finalJudge | winner
    teams: TEAM_DEFS.map((d) => {
      const old = !releaseTeams && d.id < settings.teamCount && prev && prev.teams && prev.teams[d.id];
      return {
        ...d,
        score: 0,
        joined: old ? !!old.joined : false,
        owner: old ? old.owner || null : null,
        cards: { double: true, steal: true, friend: true },
        doubleArmed: false,
      };
    }),
    board,
    turn: null,   // الفريق صاحب الدور
    picker: null, // فريق سرق الدور (يختار بدل صاحب الدور)
    current: null,
    final: { q: final.q, a: final.a, wagers: {}, answers: {}, judged: {}, deadline: null, revealed: false },
  };
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (s && s.phase && Array.isArray(s.teams) && Array.isArray(s.board)) {
      s.settings = { ...DEFAULT_SETTINGS, ...s.settings };
      s.board.forEach((c) => c.cells.forEach(normalizeCell));
      console.log('↺ تم استرجاع حالة اللعبة المحفوظة');
      return s;
    }
  } catch (_) { /* لا توجد حالة محفوظة */ }
  return freshState();
}

let state = loadState();

let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
      fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(state));
      fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
    } catch (e) { console.error('تعذر حفظ الحالة:', e.message); }
  }, 300);
}

// ───────────────────────── أدوات ─────────────────────────
const joinedIds = () => state.teams.filter((t) => t.joined).map((t) => t.id);
const validTeam = (id) => Number.isInteger(id) && id >= 0 && id < state.teams.length;
const activeTeam = (id) => validTeam(id) && id < state.settings.teamCount;
const allUsed = () => state.board.every((c) => c.cells.every((x) => x.used));
const multiplier = (teamId) => (state.current && state.current.doubled.includes(teamId) ? 2 : 1);

function advanceTurn() {
  const ids = joinedIds();
  if (!ids.length) { state.turn = null; return; }
  if (state.turn === null) { state.turn = ids[0]; return; }
  const next = ids.find((id) => id > state.turn);
  state.turn = next !== undefined ? next : ids[0];
}
function ensureTurn() {
  if (state.turn === null || !state.teams[state.turn].joined) {
    const ids = joinedIds();
    state.turn = ids.length ? ids[0] : null;
  }
}

// ───────────────────────── الشبكة ─────────────────────────
const app = express();
app.set('trust proxy', true);
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 8000 });

const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { index: false, maxAge: '1h' }));
app.get('/', (_req, res) => res.sendFile(path.join(pub, 'index.html')));
app.get('/host', (_req, res) => res.sendFile(path.join(pub, 'host.html')));
app.get('/play', (_req, res) => res.sendFile(path.join(pub, 'play.html')));
app.get('/control', (_req, res) => res.sendFile(path.join(pub, 'control.html')));
app.get('/settings', (_req, res) => res.sendFile(path.join(pub, 'settings.html')));
app.get('/healthz', (_req, res) => res.send('ok'));

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return null;
}
function playUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL + '/play';
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0].trim();
  let host = String(req.headers['x-forwarded-host'] || req.get('host'));
  // عند التشغيل المحلي نعرض عنوان الشبكة الداخلية حتى تقدر الجوالات تفتحه
  if (/^(localhost|127\.0\.0\.1)(:|$)/.test(host)) {
    const ip = lanAddress();
    if (ip) host = host.replace(/^(localhost|127\.0\.0\.1)/, ip);
  }
  return `${proto}://${host}/play`;
}
app.get('/api/qr', async (req, res) => {
  const url = playUrl(req);
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b0630', light: '#ffffff' } });
  res.json({ url, svg });
});

// ───────────────────────── عرض الحالة لكل جهاز ─────────────────────────
function connectedTeamIds() {
  const set = new Set();
  for (const s of io.sockets.sockets.values()) if (s.data.team !== null && s.data.team !== undefined) set.add(s.data.team);
  return set;
}

function viewFor(sock) {
  const role = sock.data.role;
  const isControl = role === 'control' && sock.data.authed;
  const myTeam = sock.data.team;
  const connected = connectedTeamIds();
  const s = state;
  const c = s.current;
  const f = s.final;
  const finalQVisible = isControl || ['finalQuestion', 'finalJudge', 'winner'].includes(s.phase);
  const finalAVisible = isControl || f.revealed || s.phase === 'winner';

  const finalTeams = {};
  for (const t of s.teams) {
    const judged = f.judged[t.id];
    const showAll = isControl || !!judged || s.phase === 'winner' || myTeam === t.id;
    finalTeams[t.id] = {
      wagerSubmitted: f.wagers[t.id] !== undefined,
      answerSubmitted: f.answers[t.id] !== undefined && f.answers[t.id] !== '',
      wager: showAll ? (f.wagers[t.id] ?? null) : null,
      answer: showAll ? (f.answers[t.id] ?? null) : null,
      judged: judged ? { correct: judged.correct, delta: judged.delta } : null,
    };
  }

  return {
    now: Date.now(),
    role,
    authed: !!sock.data.authed,
    myTeam: myTeam ?? null,
    phase: s.phase,
    turn: s.turn,
    picker: s.picker,
    settings: s.settings,
    autoNextAt: s.phase === 'reveal' ? s.autoNextAt || null : null,
    autoRevealAt: s.phase === 'question' && c ? c.autoRevealAt || null : null,
    config: { BUZZ_SECONDS, ANSWER_SECONDS, FRIEND_BONUS, FINAL_SECONDS, AUTO_NEXT_SECONDS },
    teams: s.teams.map((t) => ({
      id: t.id, name: t.name, color: t.color, score: t.score, joined: t.joined, active: t.id < s.settings.teamCount,
      taken: !!t.owner, connected: connected.has(t.id), cards: t.cards, doubleArmed: t.doubleArmed,
    })),
    board: s.board.map((cat) => ({ name: cat.name, cells: cat.cells.map((x) => ({ points: x.points, used: x.used, left: cellLeft(x) })) })),
    current: c ? {
      cat: c.cat, idx: c.idx, catName: c.catName, points: c.points, q: c.q,
      a: isControl || c.revealed ? c.a : null,
      doubled: c.doubled, lockedOut: c.lockedOut,
      buzzOpen: c.buzzOpen, buzzDeadline: c.buzzDeadline, buzzTotal: c.buzzTotal, buzzTimeUp: c.buzzTimeUp,
      buzzedTeam: c.buzzedTeam, answerDeadline: c.answerDeadline, answerTotal: c.answerTotal, answerTimeUp: c.answerTimeUp,
      revealed: c.revealed, result: c.result, pickedBy: c.pickedBy,
    } : null,
    final: {
      q: finalQVisible ? f.q : null,
      a: finalAVisible ? f.a : null,
      deadline: f.deadline, revealed: f.revealed, teams: finalTeams,
    },
  };
}

let pendingFx = [];
const fx = (type, data = {}) => pendingFx.push({ type, ...data });

function commit() {
  for (const sock of io.sockets.sockets.values()) {
    if (sock.data.role) sock.emit('state', viewFor(sock));
  }
  const list = pendingFx;
  pendingFx = [];
  for (const e of list) io.emit('fx', e);
  saveSoon();
}

// ───────────────────────── منطق اللعبة ─────────────────────────
function pickQuestion(catIdx, cellIdx) {
  if (state.phase !== 'board') return 'ليس وقت اختيار سؤال';
  const cat = state.board[catIdx];
  const cell = cat && cat.cells[cellIdx];
  if (!cell) return 'هذا السؤال غير متاح';
  if (cellLeft(cell) <= 0) return 'انتهت أسئلة هذا الرقم، اختر رقماً آخر';
  const item = cell.pool[cell.times];
  const repeat = cell.used;
  cell.times += 1;
  cell.used = true;
  const doubled = state.teams.filter((t) => t.joined && t.doubleArmed).map((t) => t.id);
  state.teams.forEach((t) => { t.doubleArmed = false; });
  const now = Date.now();
  state.current = {
    cat: catIdx, idx: cellIdx, catName: cat.name, points: cell.points, q: item.q, a: item.a, repeat,
    doubled, lockedOut: [],
    buzzOpen: true, buzzDeadline: now + BUZZ_SECONDS * 1000, buzzTotal: BUZZ_SECONDS, buzzTimeUp: false,
    buzzedTeam: null, answerDeadline: null, answerTotal: ANSWER_SECONDS, answerTimeUp: false,
    revealed: false, result: null, pickedBy: state.picker ?? state.turn,
  };
  state.phase = 'question';
  fx('select');
  return null;
}

function buzz(teamId) {
  const c = state.current;
  if (state.phase !== 'question' || !c || !c.buzzOpen || c.buzzedTeam !== null) return false;
  if (c.lockedOut.includes(teamId) || !state.teams[teamId].joined) return false;
  c.buzzedTeam = teamId;
  c.buzzOpen = false;
  c.answerDeadline = Date.now() + ANSWER_SECONDS * 1000;
  c.answerTotal = ANSWER_SECONDS;
  c.answerTimeUp = false;
  fx('buzz', { team: teamId });
  return true;
}

function judgeCorrect() {
  const c = state.current;
  if (state.phase !== 'question' || !c || c.buzzedTeam === null) return 'لا يوجد فريق يجيب';
  const t = c.buzzedTeam;
  const pts = c.points * multiplier(t);
  state.teams[t].score += pts;
  c.result = { team: t, correct: true, points: pts };
  c.revealed = true;
  c.buzzOpen = false;
  c.answerDeadline = null;
  state.phase = 'reveal';
  state.autoNextAt = Date.now() + AUTO_NEXT_SECONDS * 1000;
  fx('correct', { team: t, points: pts });
  return null;
}

function judgeWrong(timeout = false) {
  const c = state.current;
  if (state.phase !== 'question' || !c || c.buzzedTeam === null) return 'لا يوجد فريق يجيب';
  const t = c.buzzedTeam;
  const loss = Math.round((c.points * multiplier(t)) / 2);
  state.teams[t].score -= loss;
  c.lockedOut.push(t);
  c.buzzedTeam = null;
  c.answerDeadline = null;
  c.answerTimeUp = false;
  c.lastWrong = { team: t, points: loss };
  const remaining = joinedIds().filter((id) => !c.lockedOut.includes(id));
  if (remaining.length) {
    c.buzzOpen = true; // فرصة السرقة للبقية
    c.buzzDeadline = Date.now() + BUZZ_SECONDS * 1000;
    c.buzzTimeUp = false;
  } else {
    c.buzzOpen = false;
    c.buzzTimeUp = true;
    c.autoRevealAt = Date.now() + AUTO_REVEAL_SECONDS * 1000;
  }
  fx('wrong', { team: t, points: loss, steal: remaining.length > 0, timeout });
  return null;
}

function reveal() {
  const c = state.current;
  if (state.phase !== 'question' || !c) return 'لا يوجد سؤال مفتوح';
  c.revealed = true;
  c.buzzOpen = false;
  c.answerDeadline = null;
  c.result = c.result || { team: null, correct: false, points: 0 };
  state.phase = 'reveal';
  state.autoNextAt = Date.now() + AUTO_NEXT_SECONDS * 1000;
  fx('reveal');
  return null;
}

function finishQuestion() {
  if (!['question', 'reveal'].includes(state.phase)) return 'لا يوجد سؤال لإنهائه';
  state.current = null;
  state.picker = null;
  state.autoNextAt = null;
  advanceTurn();
  if (allUsed()) enterFinal();
  else state.phase = 'board';
  return null;
}

function enterFinal() {
  state.phase = 'finalWager';
  state.current = null;
  state.picker = null;
  state.final.wagers = {};
  state.final.answers = {};
  state.final.judged = {};
  state.final.deadline = null;
  state.final.revealed = false;
  fx('final');
}

function useCard(teamId, type) {
  const t = state.teams[teamId];
  if (!t.joined) return 'فريقك غير منضم';
  if (!t.cards[type]) return 'استخدمتم هذه البطاقة من قبل';
  if (type === 'double') {
    if (state.phase !== 'board') return 'تُفعَّل «ضاعف النقاط» قبل فتح السؤال فقط';
    t.doubleArmed = true;
  } else if (type === 'steal') {
    if (state.phase !== 'board') return 'تُستخدم «اسرق الدور» وقت اختيار السؤال';
    if (state.turn === teamId) return 'الدور دوركم أصلاً!';
    if (state.picker !== null) return 'فريق آخر سرق الدور قبلكم';
    state.picker = teamId;
  } else if (type === 'friend') {
    const c = state.current;
    if (state.phase !== 'question' || !c || c.buzzedTeam !== teamId) return 'تُستخدم «استشر صاحب» وقت إجابتكم فقط';
    if (c.answerTimeUp) return 'انتهى الوقت';
    c.answerDeadline += FRIEND_BONUS * 1000;
    c.answerTotal += FRIEND_BONUS;
  } else return 'بطاقة غير معروفة';
  t.cards[type] = false;
  fx('card', { team: teamId, card: type });
  return null;
}

function releaseTeam(teamId) {
  const t = state.teams[teamId];
  t.owner = null;
  if (state.phase === 'lobby') t.joined = false;
  for (const s of io.sockets.sockets.values()) {
    if (s.data.team === teamId) { s.data.team = null; s.emit('kicked'); }
  }
  ensureTurn();
}

function judgeFinal(teamId, correct) {
  const f = state.final;
  if (!['finalJudge', 'finalQuestion'].includes(state.phase)) return 'ليس وقت التحكيم';
  if (!state.teams[teamId].joined) return 'الفريق غير منضم';
  const prev = f.judged[teamId];
  if (prev) state.teams[teamId].score -= prev.delta; // تصحيح حكم سابق
  const wager = f.wagers[teamId] || 0;
  const delta = correct ? wager : -wager;
  state.teams[teamId].score += delta;
  f.judged[teamId] = { correct: !!correct, delta };
  state.phase = 'finalJudge';
  f.deadline = null;
  fx(correct ? 'correct' : 'wrong', { team: teamId, points: Math.abs(delta), final: true });
  return null;
}

function controlAction(a) {
  const tid = Number(a.teamId);
  switch (a.type) {
    case 'setTeamCount': {
      const n = Number(a.count);
      if (!TEAM_COUNTS.includes(n)) return 'عدد الفرق لازم يكون 2 أو 3 أو 4';
      if (state.phase !== 'lobby') return 'غيّر عدد الفرق قبل بدء اللعبة (أو أعد تعيين اللعبة أولاً)';
      state.settings.teamCount = n;
      for (const t of state.teams) if (t.id >= n && (t.joined || t.owner)) releaseTeam(t.id);
      return null;
    }
    case 'start':
      if (state.phase !== 'lobby') return 'اللعبة بدأت بالفعل';
      if (!joinedIds().length) return 'لا يوجد أي فريق منضم بعد';
      state.turn = null; advanceTurn();
      state.phase = 'board';
      fx('start');
      return null;
    case 'pick': return pickQuestion(Number(a.cat), Number(a.idx));
    case 'correct': return judgeCorrect();
    case 'wrong': return judgeWrong();
    case 'reveal': return reveal();
    case 'skip': return finishQuestion();
    case 'next': return finishQuestion();
    case 'holdNext':
      if (state.phase !== 'reveal') return 'لا يوجد انتقال جارٍ';
      state.autoNextAt = null; return null;
    case 'toFinal':
      if (state.phase !== 'board') return 'انتقل للجولة الأخيرة من شاشة اللوحة';
      enterFinal(); return null;
    case 'showFinal': {
      if (state.phase !== 'finalWager') return 'ليس وقت عرض السؤال النهائي';
      for (const id of joinedIds()) if (state.final.wagers[id] === undefined) state.final.wagers[id] = 0;
      state.final.deadline = Date.now() + FINAL_SECONDS * 1000;
      state.phase = 'finalQuestion';
      fx('select');
      return null;
    }
    case 'endFinal':
      if (state.phase !== 'finalQuestion') return 'لا يوجد وقت جارٍ';
      state.phase = 'finalJudge'; state.final.deadline = null; fx('timeUp');
      return null;
    case 'judgeFinal': return validTeam(tid) ? judgeFinal(tid, !!a.correct) : 'فريق غير صحيح';
    case 'revealFinal':
      if (!['finalQuestion', 'finalJudge'].includes(state.phase)) return 'ليس وقت الكشف';
      state.final.revealed = true; fx('reveal');
      return null;
    case 'announce':
      if (!state.phase.startsWith('final')) return 'أنهِ الجولة الأخيرة أولاً';
      state.phase = 'winner'; state.final.deadline = null; fx('winner');
      return null;
    case 'adjust': {
      if (!validTeam(tid)) return 'فريق غير صحيح';
      const d = Math.trunc(Number(a.delta));
      if (!Number.isFinite(d)) return 'قيمة غير صحيحة';
      state.teams[tid].score += d; return null;
    }
    case 'setScore': {
      if (!validTeam(tid)) return 'فريق غير صحيح';
      const v = Math.trunc(Number(a.value));
      if (!Number.isFinite(v)) return 'قيمة غير صحيحة';
      state.teams[tid].score = v; return null;
    }
    case 'release':
      if (!validTeam(tid)) return 'فريق غير صحيح';
      releaseTeam(tid); return null;
    case 'reset': {
      const release = !!a.releaseTeams;
      if (release) for (const s of io.sockets.sockets.values()) if (s.data.team !== null && s.data.team !== undefined) { s.data.team = null; s.emit('kicked'); }
      state = freshState(state, release);
      fx('reset');
      return null;
    }
    default: return 'أمر غير معروف';
  }
}

// ───────────────────────── المؤقتات ─────────────────────────
setInterval(() => {
  const now = Date.now();
  const c = state.current;
  let changed = false;
  if (state.phase === 'question' && c) {
    if (c.buzzOpen && now >= c.buzzDeadline) {
      c.buzzOpen = false; c.buzzTimeUp = true; c.autoRevealAt = now + AUTO_REVEAL_SECONDS * 1000; fx('timeUp'); changed = true;
    }
    if (c.buzzedTeam !== null && c.answerDeadline && !c.answerTimeUp && now >= c.answerDeadline) {
      judgeWrong(true); changed = true; // انتهاء وقت الإجابة = إجابة خاطئة
    }
  }
  if (state.phase === 'finalQuestion' && state.final.deadline && now >= state.final.deadline + FINAL_GRACE_MS) {
    state.phase = 'finalJudge'; state.final.deadline = null; fx('timeUp'); changed = true;
  }
  // كشف تلقائي إذا ما بقي أحد يجيب
  if (state.phase === 'question' && c && c.autoRevealAt && !c.buzzOpen && c.buzzedTeam === null && now >= c.autoRevealAt) {
    c.autoRevealAt = null; reveal(); changed = true;
  }
  // انتقال تلقائي للوحة بعد الكشف
  if (state.phase === 'reveal' && state.autoNextAt && now >= state.autoNextAt) {
    finishQuestion(); changed = true;
  }
  if (changed) commit();
}, 100);

// ───────────────────────── الاتصالات ─────────────────────────
const cleanToken = (t) => (typeof t === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(t) ? t : null);

io.on('connection', (sock) => {
  sock.data.role = null;
  sock.data.team = null;
  sock.data.authed = false;
  sock.data.pinFails = 0;
  sock.data.pinLockUntil = 0;

  const reply = (msg) => { if (msg) sock.emit('toast', msg); };

  sock.on('hello', (p = {}) => {
    const role = ['host', 'play', 'control'].includes(p.role) ? p.role : null;
    if (!role) return;
    sock.data.role = role;
    if (role === 'play') {
      const token = cleanToken(p.token);
      sock.data.token = token;
      const t = token && state.teams.find((x) => x.owner === token);
      sock.data.team = t ? t.id : null;
    }
    if (role === 'control' && typeof p.pin === 'string' && p.pin === CONTROL_PIN) sock.data.authed = true;
    commit();
  });

  // ── جوال الفريق ──
  sock.on('play:join', (p = {}) => {
    if (sock.data.role !== 'play') return;
    const token = cleanToken(p.token) || sock.data.token;
    const id = Number(p.teamId);
    if (!token || !validTeam(id)) return reply('طلب غير صحيح');
    if (!activeTeam(id)) return reply('هذا الفريق غير مفعّل في هذه اللعبة');
    const t = state.teams[id];
    if (t.owner && t.owner !== token) return reply('هذا الفريق محجوز بجوال آخر');
    // لو كان الجوال مسجلاً في فريق آخر نحرره
    for (const other of state.teams) if (other.owner === token && other.id !== id) releaseTeam(other.id);
    sock.data.token = token;
    t.owner = token;
    const isNew = !t.joined;
    t.joined = true;
    sock.data.team = id;
    ensureTurn();
    if (isNew) fx('join', { team: id });
    commit();
  });

  sock.on('play:leave', () => {
    const id = sock.data.team;
    if (sock.data.role !== 'play' || id === null) return;
    if (state.phase !== 'lobby') return reply('لا يمكن تغيير الفريق بعد بدء اللعبة');
    releaseTeam(id);
    commit();
  });

  sock.on('play:buzz', () => {
    const id = sock.data.team;
    if (sock.data.role !== 'play' || id === null) return;
    if (buzz(id)) commit();
  });

  sock.on('play:card', (p = {}) => {
    const id = sock.data.team;
    if (sock.data.role !== 'play' || id === null) return;
    const err = useCard(id, p.card);
    if (err) return reply(err);
    commit();
  });

  sock.on('play:wager', (p = {}) => {
    const id = sock.data.team;
    if (sock.data.role !== 'play' || id === null) return;
    if (state.phase !== 'finalWager') return reply('انتهى وقت الرهان');
    const max = Math.max(0, state.teams[id].score);
    const v = Math.trunc(Number(p.amount));
    if (!Number.isFinite(v) || v < 0 || v > max) return reply(`الرهان لازم يكون من 0 إلى ${max}`);
    state.final.wagers[id] = v;
    commit();
  });

  sock.on('play:answer', (p = {}) => {
    const id = sock.data.team;
    if (sock.data.role !== 'play' || id === null) return;
    if (state.phase !== 'finalQuestion' || Date.now() > state.final.deadline + FINAL_GRACE_MS) return reply('انتهى الوقت');
    state.final.answers[id] = String(p.text || '').trim().slice(0, 200);
    commit();
  });

  // ── جوال المعلم ──
  sock.on('control:auth', (p = {}) => {
    if (sock.data.role !== 'control') return;
    const now = Date.now();
    if (now < sock.data.pinLockUntil) return sock.emit('auth', { ok: false, msg: 'محاولات كثيرة، انتظر قليلاً' });
    if (String(p.pin || '') === CONTROL_PIN) {
      sock.data.authed = true;
      sock.data.pinFails = 0;
      sock.emit('auth', { ok: true });
      commit();
    } else {
      sock.data.pinFails += 1;
      if (sock.data.pinFails >= 5) { sock.data.pinLockUntil = now + 30000; sock.data.pinFails = 0; }
      sock.emit('auth', { ok: false, msg: 'الرمز غير صحيح' });
    }
  });

  sock.on('control:action', (a = {}) => {
    if (sock.data.role !== 'control' || !sock.data.authed) return reply('غير مصرح');
    const err = controlAction(a);
    if (err) return reply(err);
    commit();
  });

  sock.on('disconnect', () => {
    if (sock.data.team !== null) setTimeout(commit, 50); // تحديث حالة الاتصال
  });
});

server.listen(PORT, () => {
  const ip = lanAddress();
  console.log(`🎯 لوحة التحدي تعمل على المنفذ ${PORT}`);
  console.log(`   الشاشة:   http://localhost:${PORT}/host`);
  if (ip) console.log(`   الجوالات: http://${ip}:${PORT}/play`);
  console.log(`   التحكم:   http://localhost:${PORT}/control  (PIN: ${CONTROL_PIN === '1234' ? '1234 الافتراضي' : 'مضبوط من CONTROL_PIN'})`);
});

module.exports = { server };
