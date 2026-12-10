/* كل الأصوات تتولد بـ Web Audio API — بدون أي ملفات صوت */
window.SFX = (function () {
  let ctx = null;
  let master = null;

  function ac() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.7;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp).connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, start, dur, { type = 'sine', vol = 0.3, to = null, attack = 0.01 } = {}) {
    const c = ac(); if (!c) return;
    const t0 = c.currentTime + start;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(master);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  function noise(start, dur, { vol = 0.3, freq = 1000, q = 1, type = 'bandpass' } = {}) {
    const c = ac(); if (!c) return;
    const t0 = c.currentTime + start;
    const len = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(master);
    src.start(t0);
  }

  const TEAM_BASE = [392, 494, 587, 698]; // نغمة مميزة لكل فريق

  return {
    unlock() { const c = ac(); return !!c && c.state !== 'suspended'; },
    get ready() { return !!ctx && ctx.state === 'running'; },

    buzz(team = 0) {
      const f = TEAM_BASE[team] || 440;
      tone(f, 0, 0.5, { type: 'square', vol: 0.22 });
      tone(f * 1.5, 0, 0.5, { type: 'sawtooth', vol: 0.12 });
      tone(f * 2, 0.08, 0.45, { type: 'square', vol: 0.12 });
      noise(0, 0.12, { vol: 0.25, freq: 3000 });
    },
    click() { tone(900, 0, 0.08, { type: 'square', vol: 0.25 }); },
    correct() {
      [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.35, { type: 'triangle', vol: 0.3 }));
      tone(1568, 0.36, 0.5, { type: 'sine', vol: 0.18 });
    },
    wrong() {
      tone(220, 0, 0.35, { type: 'sawtooth', vol: 0.28, to: 180 });
      tone(165, 0.32, 0.55, { type: 'sawtooth', vol: 0.28, to: 110 });
    },
    tick() { tone(1200, 0, 0.06, { type: 'square', vol: 0.18 }); },
    timeUp() {
      tone(330, 0, 0.25, { type: 'square', vol: 0.25 });
      tone(330, 0.3, 0.25, { type: 'square', vol: 0.25 });
      tone(247, 0.6, 0.7, { type: 'square', vol: 0.25 });
    },
    select() {
      tone(200, 0, 0.45, { type: 'sawtooth', vol: 0.14, to: 900 });
      noise(0, 0.45, { vol: 0.15, freq: 1500, q: 0.6 });
      tone(880, 0.45, 0.3, { type: 'triangle', vol: 0.25 });
    },
    reveal() {
      [1047, 1319, 1568, 2093].forEach((f, i) => tone(f, i * 0.06, 0.4, { type: 'sine', vol: 0.18 }));
    },
    join() { tone(660, 0, 0.12, { type: 'triangle', vol: 0.3 }); tone(990, 0.12, 0.18, { type: 'triangle', vol: 0.3 }); },
    card() {
      tone(400, 0, 0.6, { type: 'sine', vol: 0.2, to: 1600 });
      tone(600, 0.05, 0.6, { type: 'triangle', vol: 0.15, to: 2400 });
      noise(0, 0.5, { vol: 0.12, freq: 6000, q: 2 });
    },
    start() {
      [392, 523, 659, 784].forEach((f, i) => tone(f, i * 0.12, 0.3, { type: 'square', vol: 0.18 }));
      tone(1047, 0.5, 0.6, { type: 'square', vol: 0.2 });
    },
    final() {
      [196, 233, 262].forEach((f, i) => { tone(f, i * 0.4, 0.5, { type: 'sawtooth', vol: 0.2 }); noise(i * 0.4, 0.3, { vol: 0.3, freq: 120, type: 'lowpass' }); });
      tone(392, 1.2, 1.0, { type: 'sawtooth', vol: 0.22 });
    },
    fanfare() {
      const notes = [[523, 0], [523, .15], [523, .3], [659, .45], [784, .8], [659, 1.05], [784, 1.25], [1047, 1.5]];
      notes.forEach(([f, t]) => { tone(f, t, 0.35, { type: 'square', vol: 0.16 }); tone(f / 2, t, 0.35, { type: 'triangle', vol: 0.2 }); });
      for (let i = 0; i < 8; i++) noise(i * 0.25, 0.15, { vol: i % 2 ? 0.15 : 0.35, freq: i % 2 ? 5000 : 150, type: i % 2 ? 'highpass' : 'lowpass' });
      [1047, 1319, 1568].forEach((f) => tone(f, 1.5, 1.4, { type: 'triangle', vol: 0.14 }));
    },
  };
})();
