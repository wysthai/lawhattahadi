/* محاكاة لعبة كاملة: شاشة + تحكم + 4 جوالات، مع إعادة تشغيل السيرفر في المنتصف */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { io } = require('socket.io-client');
const QDATA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'questions.json'), 'utf8'));
const srvPoolSize = (cat, pts) => QDATA.categories[cat].questions.filter((q) => q.points === pts).length;

const PORT = 3999;
const URL = `http://localhost:${PORT}`;
const STATE_FILE = path.join(os.tmpdir(), `lt-test-${process.pid}.json`);
let srv;
let failures = 0;
const ok = (cond, msg) => { if (cond) console.log('  ✔', msg); else { failures++; console.log('  ✘', msg); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  return new Promise((resolve) => {
    srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT, CONTROL_PIN: '4321', STATE_FILE }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    srv.stdout.on('data', (d) => { if (String(d).includes('تعمل')) resolve(); });
  });
}
const stopServer = () => new Promise((r) => { srv.once('exit', r); srv.kill(); });

function client(role, hello) {
  const s = io(URL, { reconnectionDelay: 200, reconnectionDelayMax: 500, forceNew: true });
  const c = { s, hello, state: null, toasts: [], fx: [], auth: null };
  s.on('connect', () => s.emit('hello', { role, ...c.hello }));
  s.on('state', (st) => { c.state = st; });
  s.on('toast', (m) => c.toasts.push(m));
  s.on('fx', (e) => c.fx.push(e));
  s.on('auth', (a) => { c.auth = a; });
  return c;
}
async function waitFor(fn, label, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch (_) {} await sleep(20); }
  ok(false, 'انتظار: ' + label);
  return false;
}
const act = (ctl, type, extra = {}) => ctl.s.emit('control:action', { type, ...extra });

(async () => {
  try { fs.unlinkSync(STATE_FILE); } catch (_) {}
  await startServer();
  console.log('▶ السيرفر شغال');

  const host = client('host', {});
  const ctl = client('control', { pin: '' });
  const tokens = ['tokenTeamRed01', 'tokenTeamBlue02', 'tokenTeamGreen3', 'tokenTeamYell04'];
  const phones = tokens.map((token) => client('play', { token }));
  await waitFor(() => host.state && ctl.state && phones.every((p) => p.state), 'اتصال كل الأجهزة');

  console.log('\n• حماية PIN');
  act(ctl, 'start');
  await waitFor(() => ctl.toasts.includes('غير مصرح'), 'رفض أمر بدون PIN');
  ok(ctl.state.current === null && !ctl.state.authed, 'التحكم غير مصرح قبل الرمز');
  ctl.s.emit('control:auth', { pin: '0000' });
  await waitFor(() => ctl.auth && ctl.auth.ok === false, 'رفض رمز خاطئ');
  ctl.s.emit('control:auth', { pin: '4321' });
  await waitFor(() => ctl.state.authed, 'قبول الرمز الصحيح');
  ctl.hello.pin = '4321'; // مثل الصفحة: الرمز محفوظ ويُرسل عند إعادة الاتصال

  console.log('\n• الإعدادات: عدد الفرق');
  ok(ctl.state.settings.teamCount === 4, 'الافتراضي 4 فرق');
  act(ctl, 'setTeamCount', { count: 2 });
  await waitFor(() => host.state.settings.teamCount === 2 && host.state.teams.filter((t) => t.active).length === 2, 'تغيير إلى فريقين');
  phones[3].s.emit('play:join', { teamId: 3, token: tokens[3] });
  await waitFor(() => phones[3].toasts.some((t) => t.includes('غير مفعّل')), 'رفض الانضمام لفريق غير مفعّل');
  act(ctl, 'setTeamCount', { count: 5 });
  await waitFor(() => ctl.toasts.some((t) => t.includes('2 أو 3 أو 4')), 'رفض عدد غير مسموح');
  act(ctl, 'setTeamCount', { count: 4 });
  await waitFor(() => host.state.settings.teamCount === 4, 'رجوع إلى 4 فرق');

  console.log('\n• الانضمام');
  phones.forEach((p, i) => p.s.emit('play:join', { teamId: i, token: tokens[i] }));
  await waitFor(() => phones.every((p, i) => p.state.myTeam === i), 'كل جوال في فريقه');
  ok(host.state.teams.every((t) => t.joined && t.connected), 'الشاشة ترى 4 فرق متصلة');
  const intruder = client('play', { token: 'intruderToken99' });
  await waitFor(() => intruder.state, 'اتصال جوال خامس');
  intruder.s.emit('play:join', { teamId: 0, token: 'intruderToken99' });
  await waitFor(() => intruder.toasts.length, 'رفض جوال خامس لفريق محجوز');
  ok(intruder.state.myTeam === null, 'الجوال الخامس لم يأخذ الفريق');
  intruder.s.close();

  console.log('\n• البداية واللوحة');
  act(ctl, 'start');
  await waitFor(() => host.state.phase === 'board', 'المرحلة board');
  ok(host.state.turn === 0, 'الدور يبدأ بالفريق 1');
  ok(host.state.board.length === 5 && host.state.board.every((c) => c.cells.length === 5), 'لوحة 5×5');
  ok(host.state.current === null && !JSON.stringify(host.state).includes('"a":"'), 'الشاشة لا تستلم أي إجابات');

  console.log('\n• بطاقات القوة قبل السؤال');
  phones[0].s.emit('play:card', { card: 'steal' });
  await waitFor(() => phones[0].toasts.length, 'منع سرقة الدور من صاحب الدور');
  phones[1].s.emit('play:card', { card: 'steal' });
  phones[2].s.emit('play:card', { card: 'double' });
  phones[1].s.emit('play:card', { card: 'friend' });
  await waitFor(() => host.state.picker === 1 && host.state.teams[2].doubleArmed, 'السرقة والمضاعفة مفعلتان');
  await waitFor(() => phones[1].toasts.length, 'منع «استشر صاحب» خارج وقت الإجابة');
  phones[3].s.emit('play:card', { card: 'steal' });
  await waitFor(() => phones[3].toasts.some((t) => t.includes('قبلكم')), 'منع سرقة ثانية لنفس الاختيار');

  host.s.emit('host:pick', { cat: 0, idx: 0 });
  await sleep(200);
  ok(host.state.phase === 'board', 'الشاشة لا تقدر تختار سؤالاً (المعلم فقط)');

  console.log('\n• السؤال الأول وسباق الأجراس');
  act(ctl, 'pick', { cat: 0, idx: 0 });
  await waitFor(() => host.state.phase === 'question', 'فتح السؤال');
  const lastQ00 = host.state.current.q;
  ok(host.state.current.a === null, 'الإجابة مخفية عن الشاشة');
  ok(typeof ctl.state.current.a === 'string' && ctl.state.current.a.length > 0, 'المعلم يرى الإجابة');
  ok(host.state.current.doubled.includes(2) && host.state.current.pickedBy === 1, 'المضاعفة للفريق 3 والاختيار للفريق 2');
  ok(host.state.current.buzzOpen, 'الأجراس مفتوحة');
  phones.forEach((p) => p.s.emit('play:buzz'));
  await waitFor(() => host.state.current.buzzedTeam !== null, 'تحديد أول من ضغط');
  await sleep(150);
  const first = host.state.current.buzzedTeam;
  ok(host.fx.filter((e) => e.type === 'buzz').length === 1, `جرس واحد فقط مقبول (الفريق ${first + 1})`);

  act(ctl, 'wrong');
  await waitFor(() => host.state.current.lockedOut.includes(first) && host.state.current.buzzOpen, 'خطأ ← قفل الفريق وفتح السرقة');
  ok(host.state.teams[first].score === -50 * (first === 2 ? 2 : 1), 'خصم نصف النقاط');
  phones[first].s.emit('play:buzz');
  await sleep(150);
  ok(host.state.current.buzzedTeam === null, 'الفريق المقفول لا يقدر يضغط');
  const stealer = [0, 1, 2, 3].find((i) => i !== first);
  phones[stealer].s.emit('play:buzz');
  await waitFor(() => host.state.current.buzzedTeam === stealer, 'فريق آخر يسرق');
  const dl = host.state.current.answerDeadline;
  phones[stealer].s.emit('play:card', { card: 'friend' });
  await waitFor(() => host.state.current.answerDeadline === dl + 10000 && host.state.current.answerTotal === 25, '«استشر صاحب» تضيف 10 ثواني');
  const before = host.state.teams[stealer].score;
  act(ctl, 'correct');
  await waitFor(() => host.state.phase === 'reveal', 'صح ← كشف');
  ok(host.state.teams[stealer].score === before + 100 * (stealer === 2 ? 2 : 1), 'إضافة النقاط (مع المضاعفة إن وجدت)');
  ok(typeof host.state.current.a === 'string', 'الإجابة تظهر على الشاشة بعد الكشف');
  act(ctl, 'next');
  await waitFor(() => host.state.phase === 'board', 'رجوع للوحة');
  ok(host.state.turn === 1 && host.state.picker === null, 'الدور انتقل للفريق 2 والسرقة انتهت');
  ok(host.state.board[0].cells[0].used, 'السؤال المأخوذ مُعلَّم');

  console.log('\n• إعادة اختيار رقم مأخوذ ← سؤال مختلف');
  const cell00 = host.state.board[0].cells[0];
  ok(cell00.left === srvPoolSize(0, 100) - 1, `متبقي ${cell00.left} سؤال لهذا الرقم`);
  const seenQs = [lastQ00];
  while (host.state.board[0].cells[0].left > 0) {
    act(ctl, 'pick', { cat: 0, idx: 0 });
    await waitFor(() => host.state.phase === 'question', 'إعادة اختيار نفس الرقم');
    ok(!seenQs.includes(host.state.current.q), 'طلع سؤال مختلف');
    seenQs.push(host.state.current.q);
    act(ctl, 'skip');
    await waitFor(() => host.state.phase === 'board', 'رجوع للوحة');
  }
  act(ctl, 'pick', { cat: 0, idx: 0 });
  await waitFor(() => ctl.toasts.some((t) => t.includes('انتهت أسئلة')), 'رفض الرقم بعد انتهاء أسئلته');
  ok(host.state.teams.every((t) => !t.doubleArmed) && !host.state.teams[2].cards.double, 'بطاقة المضاعفة استُهلكت');

  console.log('\n• الانقطاع وإعادة الاتصال');
  phones[2].s.close();
  await waitFor(() => host.state.teams[2].connected === false, 'الشاشة ترى الفريق منقطع');
  phones[2] = client('play', { token: tokens[2] });
  await waitFor(() => phones[2].state && phones[2].state.myTeam === 2, 'الجوال رجع لفريقه تلقائياً');
  await waitFor(() => host.state.teams[2].connected, 'الفريق متصل مجدداً');

  console.log('\n• انتهاء وقت الأجراس بدون ضغط (15 ث)');
  const turnT = host.state.turn;
  act(ctl, 'pick', { cat: 1, idx: 0 });
  await waitFor(() => host.state.phase === 'question', 'فتح سؤال');
  await waitFor(() => host.state.current.buzzTimeUp && !host.state.current.buzzOpen, 'إغلاق الأجراس بعد 15 ث', 17000);
  phones[0].s.emit('play:buzz');
  await sleep(150);
  ok(host.state.current.buzzedTeam === null, 'لا ضغط بعد انتهاء الوقت');
  await waitFor(() => host.state.phase === 'reveal' && host.state.current.a, 'الإجابة تنكشف تلقائياً بعد 3 ث', 5000);
  ok(host.state.autoNextAt > Date.now(), 'عدّاد الانتقال التلقائي ظاهر');
  await waitFor(() => host.state.phase === 'board' && host.state.turn === (turnT + 1) % 4, 'رجوع تلقائي للوحة والدور ينتقل', 10000);

  console.log('\n• انتهاء وقت الإجابة = خطأ تلقائي (15 ث)');
  act(ctl, 'pick', { cat: 3, idx: 0 });
  await waitFor(() => host.state.phase === 'question', 'فتح سؤال');
  const sc2 = host.state.teams[2].score;
  phones[2].s.emit('play:buzz');
  await waitFor(() => host.state.current.buzzedTeam === 2, 'الفريق 3 ضغط');
  await waitFor(() => host.state.current.lockedOut.includes(2) && host.state.current.buzzOpen, 'بعد 15 ث: خطأ تلقائي وفتح السرقة', 17000);
  ok(host.state.teams[2].score === sc2 - 50, 'خصم نصف النقاط تلقائياً');
  await waitFor(() => host.fx.some((e) => e.type === 'wrong' && e.timeout), 'الشاشة تعرض «انتهى الوقت»');
  act(ctl, 'reveal');
  await waitFor(() => host.state.phase === 'reveal', 'كشف');
  act(ctl, 'next');
  await waitFor(() => host.state.phase === 'board', 'رجوع للوحة');

  console.log('\n• إيقاف الانتقال التلقائي للنقاش');
  act(ctl, 'pick', { cat: 1, idx: 1 });
  await waitFor(() => host.state.phase === 'question', 'فتح سؤال');
  const turnHold = host.state.turn;
  act(ctl, 'reveal');
  await waitFor(() => host.state.phase === 'reveal' && host.state.autoNextAt, 'كشف مع عدّاد');
  act(ctl, 'holdNext');
  await waitFor(() => host.state.autoNextAt === null, 'المعلم أوقف العدّاد');
  await sleep(8500);
  ok(host.state.phase === 'reveal', 'بقي على الإجابة بعد مرور الوقت');
  act(ctl, 'next');
  await waitFor(() => host.state.phase === 'board' && host.state.turn === (turnHold + 1) % 4, 'السؤال التالي يدوياً والدور ينتقل');

  console.log('\n• إعادة تشغيل السيرفر وسط سؤال (الحالة محفوظة)');
  act(ctl, 'pick', { cat: 2, idx: 0 });
  await waitFor(() => host.state.phase === 'question', 'فتح سؤال');
  phones[3].s.emit('play:buzz');
  await waitFor(() => host.state.current.buzzedTeam === 3, 'الفريق 4 ضغط');
  const turnBeforeRestart = host.state.turn;
  const scoresBefore = host.state.teams.map((t) => t.score).join(',');
  await sleep(500);
  await stopServer();
  await startServer();
  await waitFor(() => phones.every((p) => p.s.connected) && host.s.connected && ctl.s.connected, 'الكل رجع اتصل', 8000);
  await sleep(300);
  ok(host.state.phase === 'question' && host.state.current.buzzedTeam === 3, 'السؤال والجرس كما هما');
  ok(host.state.teams.map((t) => t.score).join(',') === scoresBefore, 'النقاط كما هي');
  ok(phones.every((p, i) => p.state.myTeam === i), 'كل الجوالات في فرقها');
  ok(ctl.state.authed, 'التحكم مصرح تلقائياً');
  act(ctl, 'correct');
  await waitFor(() => host.state.phase === 'reveal', 'الحكم يعمل بعد الإعادة');
  act(ctl, 'next');

  console.log('\n• إنهاء بقية اللوحة');
  await waitFor(() => host.state.phase === 'board', 'اللوحة');
  ok(host.state.turn === (turnBeforeRestart + 1) % 4, 'الدور انتقل للفريق التالي');
  let guard = 0;
  while (host.state.phase === 'board' && guard++ < 30) {
    let ci = -1, ri = -1;
    host.state.board.some((c, i) => c.cells.some((x, j) => (!x.used ? ((ci = i), (ri = j), true) : false)));
    const turnBefore = host.state.turn;
    act(ctl, 'pick', { cat: ci, idx: ri });
    await waitFor(() => host.state.phase === 'question', 'سؤال');
    const b = turnBefore; // صاحب الدور يضغط ويجيب صح
    phones[b].s.emit('play:buzz');
    await waitFor(() => host.state.current.buzzedTeam === b, 'ضغط');
    act(ctl, 'correct');
    await waitFor(() => host.state.phase === 'reveal', 'كشف');
    act(ctl, 'next');
    await waitFor(() => host.state.phase !== 'reveal', 'التالي');
  }
  ok(host.state.phase === 'finalWager', 'بعد انتهاء اللوحة ← الجولة الأخيرة');
  ok(host.state.board.every((c) => c.cells.every((x) => x.used)), 'كل الأسئلة انأخذت (25)');

  console.log('\n• الجولة الأخيرة');
  ok(host.state.final.q === null, 'السؤال النهائي مخفي قبل الرهان');
  const scores = host.state.teams.map((t) => t.score);
  phones[0].s.emit('play:wager', { amount: Math.max(0, scores[0]) + 1 });
  await waitFor(() => phones[0].toasts.some((t) => t.includes('الرهان')), 'رفض رهان أكبر من النقاط');
  const wagers = scores.map((s) => Math.max(0, Math.floor(s / 2)));
  phones.forEach((p, i) => p.s.emit('play:wager', { amount: wagers[i] }));
  await waitFor(() => host.state.teams.every((t) => host.state.final.teams[t.id].wagerSubmitted), 'كل الرهانات وصلت');
  ok(host.state.final.teams[0].wager === null, 'الشاشة لا ترى قيمة الرهانات');
  ok(phones[0].state.final.teams[0].wager === wagers[0] && phones[0].state.final.teams[1].wager === null, 'الفريق يرى رهانه فقط');
  act(ctl, 'showFinal');
  await waitFor(() => host.state.phase === 'finalQuestion' && host.state.final.q, 'ظهور السؤال النهائي');
  ok(host.state.final.a === null, 'الإجابة النهائية مخفية عن الشاشة');
  ok(Math.abs(host.state.final.deadline - Date.now() - 30000) < 1500, 'مؤقت 30 ثانية');
  const answers = ['الربع الخالي', 'إياس', 'لا أعرف', ''];
  phones.forEach((p, i) => answers[i] && p.s.emit('play:answer', { text: answers[i] }));
  await waitFor(() => ctl.state.final.teams[0].answer === answers[0] && ctl.state.final.teams[2].answerSubmitted, 'المعلم يرى الإجابات');
  ok(host.state.final.teams[0].answer === null, 'الشاشة لا ترى الإجابات قبل الحكم');
  act(ctl, 'endFinal');
  await waitFor(() => host.state.phase === 'finalJudge', 'بدء التحكيم');
  phones[3].s.emit('play:answer', { text: 'متأخر' });
  await waitFor(() => phones[3].toasts.some((t) => t.includes('انتهى')), 'رفض إجابة بعد انتهاء الوقت');
  act(ctl, 'judgeFinal', { teamId: 0, correct: true });
  act(ctl, 'judgeFinal', { teamId: 1, correct: true });
  act(ctl, 'judgeFinal', { teamId: 1, correct: false }); // تصحيح حكم
  act(ctl, 'judgeFinal', { teamId: 2, correct: false });
  act(ctl, 'judgeFinal', { teamId: 3, correct: false });
  await waitFor(() => host.state.teams.every((t) => host.state.final.teams[t.id].judged), 'الحكم على الكل');
  const expected = scores.map((s, i) => s + (i === 0 ? wagers[i] : -wagers[i]));
  ok(host.state.teams.map((t) => t.score).join(',') === expected.join(','), `النقاط النهائية صحيحة (${expected.join('، ')})`);
  ok(host.state.final.teams[0].answer === answers[0], 'الشاشة ترى الإجابة بعد الحكم');
  act(ctl, 'revealFinal');
  await waitFor(() => host.state.final.a, 'كشف الإجابة النهائية');
  act(ctl, 'announce');
  await waitFor(() => host.state.phase === 'winner', 'شاشة الفوز');
  ok(host.fx.some((e) => e.type === 'winner'), 'حدث الاحتفال وصل للشاشة');

  console.log('\n• تعديل يدوي وإعادة تعيين');
  const s0 = host.state.teams[0].score;
  act(ctl, 'adjust', { teamId: 0, delta: 100 });
  await waitFor(() => host.state.teams[0].score === s0 + 100, 'تعديل +100');
  act(ctl, 'setScore', { teamId: 1, value: 777 });
  await waitFor(() => host.state.teams[1].score === 777, 'ضبط قيمة');
  act(ctl, 'reset', { releaseTeams: false });
  await waitFor(() => host.state.phase === 'lobby', 'رجوع للبداية');
  ok(host.state.teams.every((t) => t.score === 0 && t.joined && t.cards.double && t.cards.steal && t.cards.friend), 'تصفير النقاط والبطاقات مع بقاء الفرق');
  ok(phones.every((p, i) => p.state.myTeam === i), 'الجوالات ما زالت مرتبطة');
  act(ctl, 'release', { teamId: 3 });
  await waitFor(() => phones[3].state.myTeam === null && !host.state.teams[3].joined, 'فك ربط جوال');

  console.log(failures ? `\n✘ فشل ${failures} اختبار` : '\n✔ كل الاختبارات نجحت');
  [host, ctl, ...phones].forEach((c) => c.s.close());
  await stopServer();
  try { fs.unlinkSync(STATE_FILE); } catch (_) {}
  process.exit(failures ? 1 : 0);
})().catch(async (e) => { console.error(e); try { await stopServer(); } catch (_) {} process.exit(1); });
