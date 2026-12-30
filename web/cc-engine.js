/* Run mode. Port 8000 = HARDWARE mode: the ECG comes only from the AD8232 over
   Web Serial and nothing is synthesised. Port 8001 (or ?mode=sim) = SIMULATION
   mode, a clearly bannered rehearsal copy with the full modelled fleet. */
const HW_ONLY = location.port !== '8001' && !/[?&]mode=sim\b/.test(location.search);
/* =====================================================================
   CardioChain — core engine
   Layers kept deliberately separate so each maps to a real artefact:
     Physio   -> ECG front end + R-peak firmware
     Device   -> STM32 node firmware (identity, session, AEAD, counter)
     Link     -> the hostile channel (this is where attacks are injected)
     Gateway  -> laptop gateway: 9-stage check pipeline + policy
     Ledger   -> SHA-256 hash chain (SQLite in the real build)
     Shamir   -> 2-of-3 offline recovery-key custody
   Crypto is real WebCrypto, not theatre: P-256 ECDH + ECDSA + HKDF + AES-GCM.
   ===================================================================== */
const CC = (function () {
  'use strict';
  const S = crypto.subtle;
  const te = new TextEncoder();
  const td = new TextDecoder();

  /* ---------------- byte helpers ---------------- */
  const rnd = n => crypto.getRandomValues(new Uint8Array(n));
  const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  const unhex = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
  const cat = (...as) => {
    let n = 0; as.forEach(a => n += a.length);
    const o = new Uint8Array(n); let i = 0;
    as.forEach(a => { o.set(a, i); i += a.length; });
    return o;
  };
  const u64be = n => { const b = new Uint8Array(8); let v = BigInt(n); for (let i = 7; i >= 0; i--) { b[i] = Number(v & 255n); v >>= 8n; } return b; };
  const sha256 = async b => new Uint8Array(await S.digest('SHA-256', b));
  // deterministic serialisation: the associated data must be byte-identical on
  // both sides or the tag check fails for the wrong reason.
  const canon = o => {
    if (o === null || typeof o !== 'object') return JSON.stringify(o);
    if (Array.isArray(o)) return '[' + o.map(canon).join(',') + ']';
    return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
  };
  const now = () => performance.now() / 1000;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const r2 = v => Math.round(v * 100) / 100;
  const r3 = v => Math.round(v * 1000) / 1000;

  /* ---------------- HKDF ---------------- */
  async function hkdf(secretBytes, salt, info, len) {
    const k = await S.importKey('raw', secretBytes, 'HKDF', false, ['deriveBits']);
    const bits = await S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode(info) }, k, len * 8);
    return new Uint8Array(bits);
  }

  /* =====================================================================
     1. Physiology: ECG source, conditioning, Algorithm 1 and the freshness
     record. Units are millivolts at the skin in both modes, so the paper's
     amplitude floor (θ ≥ 0.1 mV) and width gate (w ≥ 12 ms) mean the same
     thing for the simulator and for the AD8232.
     ===================================================================== */
  // AD8232 module: total gain ≈ 1100 (in-amp 100 × output stage 11); ESP32
  // ADC at 11 dB ≈ 3.3 V over 4095 counts. 1 count ≈ 0.73 µV at the skin.
  const ADC_MV_AT_SKIN = (3300 / 4095) / 1100;
  const FRESH = { tau: 0.6, aMax: 4, window: 8, wMin: 12, thetaMin: 0.1 };

  /* The paper's revised score (6): s′ = g_k · g_rr · g_a · g_q′ · g_w.
     The gateway recomputes this from the record itself; it never trusts a
     score the device writes into the packet. */
  function freshnessScore(e) {
    const gk = e.beats >= 4 ? 1 : 0.15;
    const grr = (e.meanRR >= 0.3 && e.meanRR <= 2) ? 1 : 0.1;
    const ga = e.age < 2 ? 1 : e.age < 4 ? 0.6 : 0.1;
    const q2 = (e.amp ?? 0) < FRESH.thetaMin ? 0 : (e.quality ?? 0);
    const gq = 0.5 + 0.5 * q2;
    const gw = (e.width ?? 0) >= FRESH.wMin ? 1 : 0.1;
    return { s: Math.round(clamp(gk * grr * ga * gq * gw, 0, 1) * 100) / 100, gk, grr, ga, gq: Math.round(gq * 100) / 100, gw, q2 };
  }

  // RBJ biquad, used for the 50 Hz and 60 Hz mains notches and the 40 Hz low-pass.
  class Biquad {
    constructor(type, f0, fs, Q) {
      const w = 2 * Math.PI * f0 / fs, c = Math.cos(w), al = Math.sin(w) / (2 * Q);
      let b0, b1, b2, a0, a1, a2;
      if (type === 'notch') { b0 = 1; b1 = -2 * c; b2 = 1; }
      else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
      a0 = 1 + al; a1 = -2 * c; a2 = 1 - al;
      Object.assign(this, { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 });
      this.reset();
    }
    reset(x = 0) { this.x1 = this.x2 = x; this.y1 = this.y2 = (this.b0 + this.b1 + this.b2) / (1 + this.a1 + this.a2) * x; }
    step(x) {
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      return y;
    }
  }

  class Physio {
    constructor() {
      this.fs = 250;
      this.t = 0;
      this.mode = 'nsr';        // nsr | af | brady | tachy (simulation only)
      this.noise = 0.015;
      this.hrTarget = 72;
      this.beatStart = 0;
      this.rr = 60 / this.hrTarget;
      this.buf = new Float32Array(2500);   // 10 s ring buffer, mV
      this.dbuf = new Float32Array(2500);  // detector input (no 40 Hz low-pass), for QRS width
      this.off = new Uint8Array(2500);     // 1 where that sample was leads-off
      this.head = 0;
      this.n = 0;                          // samples written to buf
      this.peaks = [];                     // detector output: { t, w (ms), v (mV) }
      this.theta = 0.6;                    // Algorithm 1: decaying peak estimate θ (mV)
      this.cand = null;
      this.frozen = false;                 // sensor-freeze fault injection
      this.lastSample = 0;
      this.source = 'sim';                 // 'sim' | 'live'  (live = real ECG over serial)
      this.resetLive();
    }
    resetLive() {
      this.leadsOff = false;
      // Monotonic sample index -> even sample clock. Kept across reconnects: the gateway
      // refuses evidence whose window moves backwards, so restarting at 0 would lock out
      // the real device for the rest of the session.
      this.sampleN = this.sampleN || 0;
      this.sTime = this.sampleN / this.fs; // seconds on the sample clock (sampleN / fs)
      this.wallLast = performance.now() / 1000;
      this.hpX = null; this.hpY = 0;       // 0.5 Hz DC blocker
      this.notch50 = new Biquad('notch', 50, this.fs, 4);
      this.notch60 = new Biquad('notch', 60, this.fs, 4);
      this.lp40 = new Biquad('lp', 40, this.fs, Math.SQRT1_2);
      this.settle = 0;                     // samples to ignore after contact returns
      this.polarity = 1; this.polVotes = 0;
      this.win = [];                       // per-sample contact flags over the 8 s window
      this.posMax = 0; this.negMax = 0;    // 3 s envelope for the polarity check
      this.raw = { min: 4095, max: 0, sum: 0, n: 0, sat: 0, last: 0 };
      this.rawStats = null;                // last completed one-second ADC summary
      this.status = null;                  // last '#S' line from v2 firmware
      this.noiseRms = 0;
    }
    // "Now" for evidence: the sample clock when live (evenly spaced, burst-proof),
    // the virtual clock when simulating.
    clock() { return this.source === 'live' ? this.sTime : this.t; }
    setLive(on) {
      this.source = on ? 'live' : 'sim';
      this.peaks = []; this.cand = null; this.theta = on ? 0 : 0.6;   // live: no amplitude until a real beat sets it
      this.buf.fill(0); this.dbuf.fill(0); this.off.fill(0);
      this.resetLive();
    }
    write(v, off = 0, d = v) { this.buf[this.head] = v; this.dbuf[this.head] = d; this.off[this.head] = off; this.head = (this.head + 1) % this.buf.length; this.n++; }
    at(n) { return this.dbuf[((n % this.dbuf.length) + this.dbuf.length) % this.dbuf.length]; }

    /* One raw ADC reading from the ESP32 (0..4095), or -1 for leads-off.
       Time comes from the sample index at the known rate — never from the wall
       clock — because USB delivers samples in bursts. The reading is converted
       to mV at the skin, high-passed at 0.5 Hz (as in the paper's MIT-BIH
       preparation), notched at 50 and 60 Hz, polarity-corrected, and handed to
       the same Algorithm 1 the simulator uses. The 40 Hz low-pass shapes only
       the drawn trace: run before the detector it widens single-sample noise
       spikes past the 12 ms width gate and lets white noise score as live. */
    pushSample(raw) {
      this.wallLast = performance.now() / 1000;
      this.sampleN++;
      const t = this.sampleN / this.fs;
      this.sTime = t;
      const R = this.raw;
      if (raw < 0) {
        this.win.push(0);
        if (!this.leadsOff) { this.leadsOff = true; this.cand = null; this.theta = 0; }
        this.write(0, 1);
      } else {
        this.win.push(raw <= 4 || raw >= 4091 ? 0.5 : 1);
        R.min = Math.min(R.min, raw); R.max = Math.max(R.max, raw); R.sum += raw; R.n++; R.last = raw;
        if (raw <= 4 || raw >= 4091) R.sat++;
        if (this.leadsOff || this.hpX === null) {   // contact (re)established: restart the filters cleanly
          this.leadsOff = false;
          const x0 = raw * ADC_MV_AT_SKIN;
          this.hpX = x0; this.hpY = 0;
          this.notch50.reset(0); this.notch60.reset(0); this.lp40.reset(0);
          this.settle = this.fs;            // 1 s ≈ 3 time constants of the 0.5 Hz high-pass
          this.cand = null;
        }
        const x = raw * ADC_MV_AT_SKIN;
        this.hpY = 0.987 * (this.hpY + x - this.hpX); this.hpX = x;
        let d = this.notch60.step(this.notch50.step(this.hpY));
        let v = this.lp40.step(d);
        this.envelope(d);
        d *= this.polarity; v *= this.polarity;
        this.write(v, 0, d);
        if (this.settle > 0) { if (!--this.settle) this.theta = 0.3; }
        else this.detect(d, t);
        this.lastSample = v;
      }
      while (this.win.length > this.fs * FRESH.window) this.win.shift();
      if (this.sampleN % this.fs === 0) {
        this.rawStats = R.n ? { min: R.min, max: R.max, mean: Math.round(R.sum / R.n), sat: R.sat / R.n, on: R.n / this.fs } : { min: 0, max: 0, mean: 0, sat: 0, on: 0 };
        this.raw = { min: 4095, max: 0, sum: 0, n: 0, sat: 0, last: R.last };
        this.checkPolarity();
      }
      while (this.peaks.length && t - this.peaks[0].t > 12) this.peaks.shift();
    }
    /* Electrodes swapped (RA↔LA) turn every QRS upside down and Algorithm 1,
       which looks for positive peaks, goes blind. Track the 3 s envelope of the
       un-flipped signal and flip when the negative deflection clearly dominates. */
    envelope(v) {
      const k = Math.exp(-1 / (this.fs * 3));
      this.posMax = Math.max(v, this.posMax * k);
      this.negMax = Math.max(-v, this.negMax * k);
      this.noiseRms = Math.sqrt(0.998 * this.noiseRms ** 2 + 0.002 * v * v);
    }
    checkPolarity() {
      if (this.leadsOff || this.settle) return;
      const want = this.negMax > 1.5 * this.posMax ? -1 : this.posMax > 1.5 * this.negMax ? 1 : this.polarity;
      this.polVotes = want !== this.polarity ? this.polVotes + 1 : 0;
      if (this.polVotes >= 2) { this.polarity = want; this.polVotes = 0; this.theta = 0.3; this.cand = null; }
    }
    feedGap() { return this.source === 'live' ? performance.now() / 1000 - this.wallLast : 0; }
    nextRR() {
      const base = 60 / this.hrTarget;
      if (this.mode === 'af') return clamp(base * (1 + (Math.random() - 0.5) * 0.55), 0.34, 1.6);
      // occasional premature beat, followed by a compensatory pause
      if (this._comp) { const c = this._comp; this._comp = 0; return c; }
      if (Math.random() < 0.04) { this._comp = base * 1.25; return base * 0.72; }
      // sinus arrhythmia: breathing modulation + slow drift + beat-to-beat jitter
      return base * (1 + 0.08 * Math.sin(this.t * 0.9) + 0.04 * Math.sin(this.t * 0.11) + (Math.random() - 0.5) * 0.09);
    }
    /* One beat in absolute time (s since the beat began), so the QRS keeps a
       physiological width at any rate: R half-height width ≈ 26 ms, close to
       the 28 ms median the paper measured on its own data. ~1 mV R wave. */
    wave(p) {
      const tb = p * this.rr;
      const g = (c, a, w) => a * Math.exp(-((tb - c) ** 2) / (2 * w * w));
      const tT = 0.24 + 0.27 * this.rr, wT = 0.04 * Math.min(1, this.rr / 0.8);
      let v = 0;
      if (this.mode !== 'af') v += g(0.10, 0.11, 0.02);    // P wave (absent in AF)
      else v += (Math.random() - 0.5) * 0.05;              // fibrillatory baseline
      v += g(0.212, -0.12, 0.008);                         // Q
      v += g(0.24, 1.00 * (this.amp || 1), 0.011);         // R (height varies a little beat to beat)
      v += g(0.27, -0.25, 0.01);                           // S
      v += g(tT, 0.28, wT);                                // T
      return v;
    }
    step(dt) {
      if (this.source === 'live') {        // samples arrive from serial, not synthesised here
        while (this.peaks.length && this.sTime - this.peaks[0].t > 12) this.peaks.shift();
        return;
      }
      if (HW_ONLY) {                       // hardware mode, no sensor attached: flat line, no beats, never synthesised
        const n = Math.max(1, Math.round(dt * this.fs));
        for (let i = 0; i < n; i++) { this.t += 1 / this.fs; this.write(0); }
        this.peaks = []; this.cand = null;
        return;
      }
      const n = Math.max(1, Math.round(dt * this.fs));
      for (let i = 0; i < n; i++) {
        this.t += 1 / this.fs;
        let v;
        if (this.frozen) {
          v = this.lastSample;                       // sensor frozen: flat line
        } else {
          if (this.t - this.beatStart >= this.rr) { this.beatStart += this.rr; this.rr = this.nextRR(); this.amp = 0.88 + Math.random() * 0.24; }
          const p = (this.t - this.beatStart) / this.rr;
          v = this.wave(p)
            + 0.03 * Math.sin(this.t * 1.7)               // baseline wander
            + (Math.random() - 0.5) * this.noise * 2;
          this.lastSample = v;
        }
        this.write(v);
        this.detect(v, this.t);
      }
      while (this.peaks.length && this.t - this.peaks[0].t > 12) this.peaks.shift();
    }
    /* Algorithm 1, per sample v at time t (paper, Section IV-B):
       θ ← max(v, 0.9995θ); candidate above 0.55θ outside a 250 ms refractory;
       commit when v falls below 0.275θ; w ← width above c.v/2. Samples above
       8 mV are motion or electrode-pop artefacts, not QRS, and never raise θ. */
    detect(v, t) {
      if (v < 8) this.theta = Math.max(v, this.theta * 0.9995);
      else this.theta *= 0.9995;
      const thr = 0.55 * this.theta;
      const last = this.peaks.length ? this.peaks[this.peaks.length - 1].t : -9;
      if (v > thr && v < 8 && t - last > 0.25) {
        if (!this.cand || v > this.cand.v) this.cand = { v, t, n: this.n - 1 };
      } else if (this.cand && v < 0.275 * this.theta) {
        const c = this.cand, half = c.v / 2;
        let a = 0, b = 0;
        while (a < 40 && this.at(c.n - a - 1) > half) a++;
        while (b < 40 && c.n + b + 1 < this.n && this.at(c.n + b + 1) > half) b++;
        this.peaks.push({ t: c.t, w: Math.round((a + b + 1) * 1000 / this.fs), v: c.v });
        this.cand = null;
      }
    }
    trace(nSamples) {
      const out = new Float32Array(nSamples), off = new Uint8Array(nSamples), L = this.buf.length;
      for (let i = 0; i < nSamples; i++) { const j = (this.head - nSamples + i + L * 2) % L; out[i] = this.buf[j]; off[i] = this.off[j]; }
      out.off = off;
      return out;
    }
    /* Contact quality q ∈ [0,1]: share of the last 8 s with both electrodes on
       and the ADC off its rails; zero while the leads are off right now. */
    quality() {
      if (this.source !== 'live') return clamp(1 - this.noise * 12, 0, 1);
      if (this.leadsOff || this.feedGap() > 1.5 || !this.win.length) return 0;
      return clamp(this.win.reduce((a, b) => a + b, 0) / (this.fs * FRESH.window), 0, 1);
    }
    /* Freshness record e = (k, µ, σ, a, q) over the last 8 s, plus θ and the
       median QRS width w that the revised score needs. Never secret, never a
       key — it travels in the packet's authenticated associated data. */
    evidence() {
      const t = this.clock();
      const w = this.peaks.filter(p => t - p.t <= FRESH.window);
      const rrs = []; for (let i = 1; i < w.length; i++) rrs.push(w[i].t - w[i - 1].t);
      const mean = rrs.length ? rrs.reduce((a, b) => a + b) / rrs.length : 0;
      const sd = rrs.length > 1 ? Math.sqrt(rrs.reduce((a, b) => a + (b - mean) ** 2, 0) / (rrs.length - 1)) : 0;
      const age = w.length ? t - w[w.length - 1].t : 99;
      const widths = w.map(p => p.w).sort((a, b) => a - b);
      const e = {
        beats: w.length, meanRR: r3(mean), sdRR: r3(sd), age: r2(Math.min(age, 99)),
        quality: r2(this.quality()), amp: r2(this.theta), width: widths.length ? widths[widths.length >> 1] : 0,
        ts: r2(t)
      };
      e.score = freshnessScore(e).s;
      return e;
    }
    /* Electrode check, in words, for the sensor panel. */
    contact() {
      if (this.source !== 'live') return null;
      const st = this.status, rs = this.rawStats, e = this.evidence();
      const r = { leadsOff: this.leadsOff, lop: st ? st.lop : null, lon: st ? st.lon : null,
        adc: rs, ampMv: r2(this.theta), noiseMv: r2(this.noiseRms), polarity: this.polarity, q: e.quality, beats: e.beats, width: e.width };
      if (this.feedGap() > 1.5) r.verdict = ['bad', 'No samples arriving', 'The board stopped streaming. Check the USB cable, or that no other program holds the port.'];
      else if (st && st.pwr === 'overload') {
        r.leadNote = 'no power';
        r.verdict = ['bad', 'Sensor power overload', 'GPIO25 could not hold 3.3 V and switched itself off, which is why the board stayed on. The module’s 3.3V and GND are shorted, or its 3.3V and GND wires are swapped. With USB unplugged, swap those two wires at the module; if this stays, the module is damaged and needs replacing.'];
      }
      else if (st && st.lop >= 90 && st.lon >= 90 && st.mean > 3900) {
        r.leadNote = 'needs GND';
        r.verdict = ['bad', 'Sensor has no ground', 'Every AD8232 output sits at the 3.3 V rail, so LO+, LO− and OUTPUT can’t be judged yet. With USB unplugged, wire AD8232 GND to a pin printed GND (38-pin board: 6th pin from V5, between G13 and G12; the pin beside 3V3 is EN, the reset pin). If the red power LED then goes out, the module’s 3.3V and GND are joined; move its 3.3V wire to GPIO25 and this panel names the fault without the board switching off.'];
      }
      else if (st && st.lop >= 20 && st.lop <= 80 && st.lon >= 20 && st.lon <= 80 && st.max - st.min > 1500) {
        r.leadNote = 'no power';
        r.verdict = ['bad', 'Sensor has no power', 'LO+ and LO− flicker and OUTPUT swings rail to rail: the module’s 3.3V pin isn’t connected. With USB unplugged, wire AD8232 3.3V to GPIO25 (protected) or 3V3.'];
      }
      else if (st && st.lop >= 90 && st.lon >= 90) r.verdict = ['bad', 'No electrode contact', 'Both inputs report off. Pads on the skin? 3.5 mm plug pushed fully into the AD8232? GND wire connected?'];
      else if (st && st.lop >= 50) r.verdict = ['bad', 'LO+ reports off', 'The + input (LA, usually the yellow lead) has no contact, or the LO+ → GPIO32 wire is missing. Press the pad down or use a fresh one.'];
      else if (st && st.lon >= 50) r.verdict = ['bad', 'LO− reports off', 'The − input (RA, usually the red lead) has no contact. Press the pad down or use a fresh one.'];
      else if (this.leadsOff) r.verdict = ['bad', 'Leads off', 'An electrode is not making contact. Fresh gel pads, clean dry skin, all three snaps clicked on.'];
      else if (st && st.lop <= 5 && st.lon <= 5 && st.max === 0) {
        // An AD8232 that loses its 3.3V drops LO+ and LO− to 0 as well, which passes for contact.
        r.leadNote = 'unconfirmed';
        r.verdict = ['bad', 'OUTPUT dead at 0', 'Both pads read on, but OUTPUT sits at exactly 0. A sensor that has lost its 3.3V (often a loose header) reads exactly like this. Lift the red pad for 2 s: if LO− doesn’t report off, reseat the header or the 3.3V wire; if it does, the amplifier is settling, so hold still.'];
      }
      else if (rs && rs.sat > 0.05) r.verdict = ['warn', 'Signal clipping', 'The ADC is hitting its rail. Sit still, relax the arms, and check the RL (green) reference pad.'];
      else if (this.settle) r.verdict = ['warn', 'Settling', 'Contact just returned; the filters are settling.'];
      else if (this.theta < FRESH.thetaMin) r.verdict = ['warn', 'Signal too small', 'QRS under 0.1 mV. Chest placement gives a larger signal than wrists.'];
      else if (this.noiseRms > 0.6 * this.theta && e.beats < 4) r.verdict = ['warn', 'Noisy signal', 'Muscle or mains noise. Relax, rest the arms, unplug the laptop charger.'];
      else if (e.beats < 4) r.verdict = ['warn', 'Acquiring', 'Waiting for four clear beats in the 8 s window.'];
      // Same width gate as G6, so this panel never calls clean what the gateway refuses as noise.
      else if (e.width < FRESH.wMin) r.verdict = ['warn', 'Spikes, not heartbeats', `The detector’s peaks are only ${e.width} ms wide; a real QRS is at least ${FRESH.wMin} ms (normally 60–100 ms). These are electrode pops, movement or mains spikes. Sit still, rest the arms, press each pad down and check the green pad.`];
      else if (e.score < FRESH.tau) r.verdict = ['warn', 'Beats not steady yet', `Beats are found but the freshness score s′ ${e.score} is under τ ${FRESH.tau}, so G6 still refuses. Hold still for 10 s.`];
      else r.verdict = ['ok', 'Good contact', this.polarity < 0 ? 'Beats detected. QRS was inverted (RA/LA swapped) and is being corrected automatically.' : 'Beats detected and the signal is clean.'];
      return r;
    }
  }

  /* =====================================================================
     2. Device node (firmware model)
     Identity = an enrolled ECDSA P-256 credential generated on-device, bound
     to a 16-byte enrollment nonce. (The SRAM-PUF root of the earlier draft is
     removed; a device-generated random credential is what we can honestly
     claim on commodity hardware.)
     ===================================================================== */
  const RANGE = {
    pacemaker: { hr: [25, 200], leadZ: [200, 1500], batt: [2.4, 3.2], baseRate: [30, 120] },
    pump: { glucose: [20, 500], iob: [0, 25], basal: [0, 3.5], reservoir: [0, 300] },
    monitor: { hr: [25, 200], afBurden: [0, 100], hrv: [0, 300] }
  };

  class Device {
    constructor(cfg, gw) {
      Object.assign(this, cfg);
      this.gw = gw;
      this.physio = new Physio();
      this.physio.hrTarget = cfg.hr0 ?? 72;
      this.counter = 0n;
      this.session = null;
      this.fwHash = hex(rnd(4));
      this.safeMode = true;             // local therapy loop, independent of the link
      this.lastPacket = null;
      this.state = this.initState();
    }
    initState() {
      if (this.type === 'pacemaker') return {
        mode: 'DDD', baseRate: 60, upperRate: 130, pacedA: 42, pacedV: 8,
        leadZ: 540, batt: 2.94, therapy: 'ACTIVE', magnet: false
      };
      if (this.type === 'pump') return {
        glucose: 128, trend: 0, iob: 1.4, basal: 0.85, reservoir: 186,
        occlusion: false, lastBolus: 0, alarms: []
      };
      return HW_ONLY ? { rhythm: '—', hrv: 0 } : { rhythm: 'NSR', afBurden: 3.2, hrv: 42, episodes: 0 };
    }
    async enroll() {
      const kp = await S.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      this.priv = kp.privateKey;
      this.pubRaw = new Uint8Array(await S.exportKey('raw', kp.publicKey));
      this.enrollNonce = rnd(16);
      // the "unique code" the gateway pins the device to
      this.fingerprint = hex(await sha256(cat(this.pubRaw, this.enrollNonce))).slice(0, 16);
      await this.gw.register(this);
      return this.fingerprint;
    }
    /* Authenticated ephemeral ECDH session. The KEM of the original design is
       replaced by standard ECDHE; the transcript is signed with the enrolled
       credential so a bare key exchange can never authenticate a peer. */
    async openSession(opts = {}) {
      const t0 = performance.now();
      const eph = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      const ephRaw = new Uint8Array(await S.exportKey('raw', eph.publicKey));
      const sid = rnd(4);
      const transcript = cat(te.encode('cardiochain/v1|' + this.id + '|'), sid, ephRaw);
      let sig = new Uint8Array(await S.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.priv, transcript));
      if (opts.forgeSignature) sig = rnd(64);          // attack: unsigned/forged transcript
      const res = await this.gw.handshake({
        v: 1, deviceId: opts.spoofId || this.id, sid: hex(sid), ephPub: hex(ephRaw), sig: hex(sig)
      });
      if (!res.ok) return res;
      const shared = new Uint8Array(await S.deriveBits(
        { name: 'ECDH', public: await S.importKey('raw', unhex(res.gwEphPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []) },
        eph.privateKey, 256));
      const keyBytes = await hkdf(shared, sid, 'cardiochain/v1 aead-key', 16);
      this.session = {
        sid, key: await S.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']),
        keyId: hex(await sha256(keyBytes)).slice(0, 8), opened: now()
      };
      this.counter = 0n;
      return { ok: true, ms: Math.round((performance.now() - t0) * 10) / 10, keyId: this.session.keyId };
    }
    tick(dt) {
      this.physio.step(dt);
      const hr = this.hr();
      if (this.type === 'pacemaker') {
        const s = this.state;
        s.leadZ = clamp(s.leadZ + (Math.random() - 0.5) * 6, 480, 620);
        s.batt = clamp(s.batt - 0.0000008 * dt * 1000, 2.55, 3.0);
        const paced = hr <= s.baseRate + 1;
        s.pacedV = clamp(s.pacedV + (paced ? 0.05 : -0.03), 2, 99);
        s.pacedA = clamp(s.pacedA + (paced ? 0.06 : -0.02), 5, 99);
        s.therapy = 'ACTIVE';
      } else if (this.type === 'pump') {
        const s = this.state;
        const drift = (Math.random() - 0.5) * 1.6 + (s.iob > 1 ? -0.35 : 0.18);
        s.glucose = clamp(s.glucose + drift, 55, 320);
        s.trend = r2(drift);
        s.iob = clamp(s.iob - 0.0016 * dt * 60 + (s.lastBolus > 0 ? s.lastBolus : 0), 0, 20);
        s.lastBolus = 0;
        s.reservoir = clamp(s.reservoir - 0.002, 0, 300);
        s.alarms = s.glucose < 70 ? ['LOW_GLUCOSE'] : s.glucose > 250 ? ['HIGH_GLUCOSE'] : [];
      } else {
        const s = this.state;
        if (HW_ONLY) {                     // derived only from the measured R-R intervals
          const ev = this.physio.evidence();
          s.hrv = clamp(Math.round(ev.sdRR * 1000), 0, 300);
          s.rhythm = ev.beats < 4 ? '—' : (ev.meanRR > 0 && ev.sdRR / ev.meanRR > 0.15 ? 'IRREGULAR' : 'REGULAR');
          return;
        }
        s.rhythm = this.physio.mode === 'af' ? 'AF' : 'NSR';
        if (s.rhythm === 'AF') { s.afBurden = clamp(s.afBurden + 0.02, 0, 100); }
        s.hrv = clamp(s.hrv + (Math.random() - 0.5) * 2, 12, 180);
      }
    }
    /* Heart rate from the median of the plausible R-R intervals in the last
       8 s, so one missed or extra beat does not swing the number. */
    hr() {
      const ph = this.physio, t = ph.clock();
      const p = ph.peaks.filter(x => t - x.t <= 8);
      if (p.length < 3 || (t - p[p.length - 1].t) > 4) return 0;
      const rr = [];
      for (let i = 1; i < p.length; i++) { const d = p[i].t - p[i - 1].t; if (d >= 0.3 && d <= 2) rr.push(d); }
      if (rr.length < 2) return 0;
      rr.sort((a, b) => a - b);
      return Math.round(60 / rr[rr.length >> 1]);
    }
    payload() {
      const hr = this.hr();
      if (this.type === 'pacemaker') return {
        hr, mode: this.state.mode, baseRate: this.state.baseRate,
        pacedA: r2(this.state.pacedA), pacedV: r2(this.state.pacedV),
        leadZ: Math.round(this.state.leadZ), batt: r2(this.state.batt), therapy: this.state.therapy
      };
      if (this.type === 'pump') return {
        hr, glucose: Math.round(this.state.glucose), trend: this.state.trend,
        iob: r2(this.state.iob), basal: this.state.basal,
        reservoir: Math.round(this.state.reservoir), alarms: this.state.alarms
      };
      if (HW_ONLY) {                      // live monitor: only what the AD8232 actually measures
        // No clean heartbeat (s′ under τ): claim no rate rather than send a rate counted from noise.
        if (this.physio.evidence().score < FRESH.tau) return { rhythm: '—' };
        return { hr, rhythm: this.state.rhythm, hrv: Math.round(this.state.hrv) };
      }
      return {
        hr, rhythm: this.state.rhythm, afBurden: r2(this.state.afBurden),
        hrv: Math.round(this.state.hrv), episodes: this.state.episodes
      };
    }
    /* Build one authenticated telemetry packet.
       nonce = sessionId(4) || counter(8) — unique for every packet under one key. */
    async makePacket(mut = {}) {
      if (!this.session) return null;
      this.counter += 1n;
      let counter = this.counter;
      if (mut.rollback) counter = counter > 6n ? counter - 6n : 0n;
      const evidence = mut.evidence || this.physio.evidence();
      let payload = this.payload();
      if (mut.payload) payload = Object.assign(payload, mut.payload);
      const ad = { v: 1, deviceId: this.id, counter: counter.toString(), evidence };
      const nonce = cat(this.session.sid, u64be(counter));
      const ct = new Uint8Array(await S.encrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: te.encode(canon(ad)), tagLength: 128 },
        this.session.key, te.encode(canon(payload))));
      const pkt = {
        v: 1, deviceId: this.id, sid: hex(this.session.sid), counter: counter.toString(),
        evidence, nonce: hex(nonce), ct: hex(ct), sentAt: now(), keyId: this.session.keyId
      };
      this.lastPacket = pkt;
      return pkt;
    }
  }

  /* =====================================================================
     3. Link — the hostile channel. Every attack is a mutation applied HERE,
     after the device signed/sealed and before the gateway sees anything.
     The gateway is never told an attack happened; it has to detect it.
     ===================================================================== */
  const Link = {
    async deliver(gw, pkt, label) { return gw.ingest(pkt, label); },
    flipBit(pkt) {
      const b = unhex(pkt.ct);
      const i = Math.floor(Math.random() * b.length);
      b[i] ^= 1 << Math.floor(Math.random() * 8);
      return Object.assign({}, pkt, { ct: hex(b) });
    },
    editEvidence(pkt) {
      const ev = Object.assign({}, pkt.evidence, { beats: pkt.evidence.beats + 9, score: 0.99 });
      return Object.assign({}, pkt, { evidence: ev });
    },
    stripCrypto(pkt) {
      return Object.assign({}, pkt, { ct: hex(te.encode(canon({ hr: 210, therapy: 'OFF' }))), downgrade: true });
    },
    swapNonce(pkt) {
      return Object.assign({}, pkt, { nonce: hex(cat(unhex(pkt.sid), u64be(BigInt(pkt.counter) + 99n))) });
    }
  };

  /* =====================================================================
     4. Ledger — append-only SHA-256 hash chain
     ===================================================================== */
  class Ledger {
    constructor() { this.rows = []; this.root = '0'.repeat(64); }
    async append(deviceId, type, payload) {
      const prev = this.rows.length ? this.rows[this.rows.length - 1].hash : '0'.repeat(64);
      const row = { seq: this.rows.length + 1, ts: new Date().toISOString().slice(11, 23), deviceId, type, payload, prev };
      row.hash = hex(await sha256(te.encode(canon({ seq: row.seq, ts: row.ts, deviceId, type, payload, prev }))));
      this.rows.push(row); this.root = row.hash;
      return row;
    }
    async verify() {
      let prev = '0'.repeat(64);
      for (const r of this.rows) {
        const h = hex(await sha256(te.encode(canon({ seq: r.seq, ts: r.ts, deviceId: r.deviceId, type: r.type, payload: r.payload, prev }))));
        if (r.prev !== prev || h !== r.hash) return { ok: false, badSeq: r.seq };
        prev = r.hash;
      }
      return { ok: true, rows: this.rows.length, root: this.root };
    }
  }

  /* =====================================================================
     5. Gateway — the 9-stage check pipeline
     ===================================================================== */
  const STAGES = [
    ['G1', 'Device is enrolled', 'E01 UNKNOWN_DEVICE'],
    ['G2', 'Handshake signature valid', 'E02 BAD_HANDSHAKE_SIG'],
    ['G3', 'Session is open and current', 'E03 SESSION_INVALID'],
    ['G4', 'Counter strictly increasing', 'E04 REPLAY_OR_ROLLBACK'],
    ['G5', 'Nonce equals session ‖ counter', 'E05 NONCE_MISMATCH'],
    ['G6', 'Physiology fresh and unseen', 'E06 STALE_PHYSIOLOGY'],
    ['G7', 'AEAD tag verifies', 'E07 TAG_FAIL'],
    ['G8', 'Payload schema and ranges', 'E08 SCHEMA_RANGE'],
    ['G9', 'Command policy', 'E09 POLICY_DENY']
  ];

  class Gateway {
    constructor() {
      this.devices = new Map();
      this.sessions = new Map();
      this.ledger = new Ledger();
      this.events = [];
      this.seenEvidence = new Set();
      this.batch = new Map();
      this.metrics = { accepted: 0, rejected: 0, handshakes: 0, aeadUs: [], byCode: {} };
      /* Wrist bench test (live hardware only, off by default, bannered on every
         view): G6 accepts a packet whose freshness score is under τ as long as
         the electrodes report live contact. The age, time-order and replay
         checks of G6 and every other gate stay as they are. */
      this.bench = false;
      this.listeners = [];
      this.policy = { pacemaker: { baseRate: [40, 90] }, pump: { basal: [0, 2.0] }, monitor: {} };
    }
    on(fn) { this.listeners.push(fn); }
    emit(e) { this.events.unshift(e); if (this.events.length > 400) this.events.pop(); this.listeners.forEach(f => f(e)); }

    async register(dev) {
      const pub = await S.importKey('raw', dev.pubRaw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      this.devices.set(dev.id, {
        id: dev.id, pub, fingerprint: dev.fingerprint, type: dev.type,
        enrollNonce: hex(dev.enrollNonce), fw: dev.fwHash, lastCounter: -1n, enrolledAt: new Date().toISOString()
      });
      await this.ledger.append(dev.id, 'ENROLL', { fingerprint: dev.fingerprint, fw: dev.fwHash });
      return true;
    }

    async handshake(req) {
      this.metrics.handshakes++;
      const rec = this.devices.get(req.deviceId);
      if (!rec) {
        const e = this.reject(req.deviceId, 'G1', 'E01 UNKNOWN_DEVICE', 'No enrollment record for this device id.');
        await this.ledger.append(req.deviceId, 'SECURITY_REJECT', { stage: 'G1', code: 'E01' });
        return e;
      }
      const transcript = cat(te.encode('cardiochain/v1|' + req.deviceId + '|'), unhex(req.sid), unhex(req.ephPub));
      const ok = await S.verify({ name: 'ECDSA', hash: 'SHA-256' }, rec.pub, unhex(req.sig), transcript);
      if (!ok) {
        const e = this.reject(req.deviceId, 'G2', 'E02 BAD_HANDSHAKE_SIG', 'Key exchange was not signed by the enrolled credential.');
        await this.ledger.append(req.deviceId, 'SECURITY_REJECT', { stage: 'G2', code: 'E02' });
        return e;
      }
      const eph = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const shared = new Uint8Array(await S.deriveBits(
        { name: 'ECDH', public: await S.importKey('raw', unhex(req.ephPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []) },
        eph.privateKey, 256));
      const keyBytes = await hkdf(shared, unhex(req.sid), 'cardiochain/v1 aead-key', 16);
      const key = await S.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
      const keyId = hex(await sha256(keyBytes)).slice(0, 8);
      this.sessions.set(req.deviceId, { sid: req.sid, key, keyId, lastCounter: -1n, opened: now() });
      await this.ledger.append(req.deviceId, 'SESSION_OPEN', { sid: req.sid, keyId, suite: 'ECDHE-P256 / HKDF-SHA256 / AES-GCM-128' });
      this.emit({ t: new Date(), kind: 'ok', deviceId: req.deviceId, msg: `session open · key ${keyId} · suite ECDHE-P256→AES-GCM-128` });
      return { ok: true, gwEphPub: hex(await S.exportKey('raw', eph.publicKey)), keyId };
    }

    reject(deviceId, stage, code, detail, label) {
      this.metrics.rejected++;
      this.metrics.byCode[code] = (this.metrics.byCode[code] || 0) + 1;
      const e = { ok: false, stage, code, detail, deviceId, label, at: new Date() };
      this.emit({ t: e.at, kind: 'bad', deviceId, msg: `REJECT ${stage} ${code} — ${detail}${label ? ' [' + label + ']' : ''}`, stage, code });
      this.lastVerdict = { deviceId, stage, code, detail, label, at: e.at };
      return e;
    }

    /* Ordered cheapest-first; the counter is only advanced after the tag verifies. */
    async ingest(pkt, label) {
      const t0 = performance.now();
      const trail = [];
      const pass = (s, note) => trail.push(note ? { stage: s, ok: true, note } : { stage: s, ok: true });
      const rec = this.devices.get(pkt.deviceId);
      if (!rec) { const r = this.reject(pkt.deviceId, 'G1', 'E01 UNKNOWN_DEVICE', 'Packet claims a device id that was never enrolled.', label); r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E01', label }); return r; }
      pass('G1'); pass('G2');
      const sess = this.sessions.get(pkt.deviceId);
      if (!sess || sess.sid !== pkt.sid) { const r = this.reject(pkt.deviceId, 'G3', 'E03 SESSION_INVALID', 'No open session matches this session id.', label); r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E03', label }); return r; }
      pass('G3');
      const ctr = BigInt(pkt.counter);
      if (ctr <= sess.lastCounter) {
        const r = this.reject(pkt.deviceId, 'G4', 'E04 REPLAY_OR_ROLLBACK',
          `Counter ${ctr} is not above the last accepted counter ${sess.lastCounter}.`, label);
        r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E04', seen: pkt.counter, expectAbove: sess.lastCounter.toString(), label });
        return r;
      }
      pass('G4');
      if (pkt.nonce !== hex(cat(unhex(pkt.sid), u64be(ctr)))) {
        const r = this.reject(pkt.deviceId, 'G5', 'E05 NONCE_MISMATCH', 'Nonce does not equal session id ‖ counter, so uniqueness cannot be trusted.', label);
        r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E05', label }); return r;
      }
      pass('G5');
      /* Freshness policy. Evidence may repeat only if it is the same record the
         previous packet carried (the sensor has not produced a new beat yet);
         any older record, or a window that moves backwards in time, is a replay. */
      const evKey = pkt.deviceId + ':' + canon(pkt.evidence);
      const fs = freshnessScore(pkt.evidence);     // recomputed here, never taken from the packet
      const why = fs.gk < 1 ? `only ${pkt.evidence.beats} beats in 8 s` : fs.grr < 1 ? `mean RR ${pkt.evidence.meanRR}s is outside 0.3–2 s`
        : fs.gw < 1 ? `QRS width ${pkt.evidence.width} ms is under 12 ms (noise, not a heartbeat)` : fs.q2 === 0 ? (pkt.evidence.quality === 0 ? 'no electrode contact' : `amplitude ${pkt.evidence.amp} mV is under the 0.1 mV floor`)
        : fs.ga < 1 ? `newest R-peak is ${pkt.evidence.age}s old` : 'low contact quality';
      // Live contact stands in for a clean heartbeat. q > 0.5 needs some on-contact samples off the
      // ADC rails: an OUTPUT stuck on a rail for the whole window (q = 0.5) proves nothing.
      const bench = this.bench && fs.s < FRESH.tau && (pkt.evidence.quality ?? 0) > 0.5;
      const q = pkt.evidence.quality ?? 0;
      const benchMiss = !this.bench || fs.s >= FRESH.tau || bench ? ''
        : q >= 0.5 ? 'Wrist bench rule not met: the sensor’s OUTPUT sat at its limit for the whole 8 s, so there is no signal to pass on. An AD8232 that has lost its 3.3V (a loose header) reads exactly like this. '
          : `Wrist bench rule not met: contact quality q = ${q}. A pad lost contact in the last 8 s, or the board was connected under 8 s ago. `;
      const stale = fs.s < FRESH.tau && !bench ? `${benchMiss}Freshness s′ = ${fs.s} is below τ = 0.60 (${why}).`
        // On the bench rule a record with no beats at all is allowed (contact is the evidence),
        // but a record that claims beats must still have a recent one: that is a frozen or looped signal.
        : pkt.evidence.age > FRESH.aMax && !(bench && !pkt.evidence.beats) ? `Newest R-peak is ${pkt.evidence.age}s old — the signal is not live.`
          : pkt.evidence.ts < (sess.lastEvTs ?? -1) ? 'Physiology window moved backwards in time.'
            : (this.seenEvidence.has(evKey) && evKey !== sess.lastEvKey) ? 'This physiology evidence was already accepted earlier — replayed signal.'
              : null;
      if (stale) {
        const r = this.reject(pkt.deviceId, 'G6', 'E06 STALE_PHYSIOLOGY', stale, label);
        r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E06', score: fs.s, label }); return r;
      }
      pass('G6', bench ? 'bench' : undefined);
      let plain;
      try {
        const ad = { v: 1, deviceId: pkt.deviceId, counter: pkt.counter, evidence: pkt.evidence };
        const buf = await S.decrypt(
          { name: 'AES-GCM', iv: unhex(pkt.nonce), additionalData: te.encode(canon(ad)), tagLength: 128 },
          sess.key, unhex(pkt.ct));
        plain = JSON.parse(td.decode(buf));
      } catch (err) {
        const r = this.reject(pkt.deviceId, 'G7', 'E07 TAG_FAIL',
          pkt.downgrade ? 'Payload arrived without a valid authentication tag — unencrypted traffic is never parsed.'
            : 'Authentication tag failed: ciphertext or associated data was modified in transit.', label);
        r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E07', label }); return r;
      }
      pass('G7');
      const bad = this.checkSchema(rec.type, plain);
      if (bad) {
        const r = this.reject(pkt.deviceId, 'G8', 'E08 SCHEMA_RANGE', bad, label);
        r.trail = trail; await this.ledger.append(pkt.deviceId, 'SECURITY_REJECT', { code: 'E08', detail: bad, label }); return r;
      }
      pass('G8'); pass('G9');
      // accepted
      sess.lastCounter = ctr;
      this.seenEvidence.add(evKey);
      sess.lastEvKey = evKey; sess.lastEvTs = pkt.evidence.ts;
      if (this.seenEvidence.size > 4000) this.seenEvidence.clear();
      this.metrics.accepted++;
      const us = Math.round((performance.now() - t0) * 1000);
      this.metrics.aeadUs.push(us); if (this.metrics.aeadUs.length > 200) this.metrics.aeadUs.shift();
      // batched audit: one ledger row per 10 accepted packets, not one per heartbeat
      const b = this.batch.get(pkt.deviceId) || { n: 0, from: pkt.counter, hashes: [], bench: 0 };
      b.n++; b.hashes.push(pkt.ct.slice(0, 8));
      if (bench) b.bench++;
      if (b.n >= 10) {
        await this.ledger.append(pkt.deviceId, 'TELEMETRY_BATCH', Object.assign({
          packets: b.n, counters: `${b.from}–${pkt.counter}`,
          digest: hex(await sha256(te.encode(b.hashes.join('')))).slice(0, 24)
        }, b.bench ? { benchAccepted: b.bench } : {}));   // the audit chain records which packets passed on the bench rule
        this.batch.set(pkt.deviceId, { n: 0, from: (ctr + 1n).toString(), hashes: [], bench: 0 });
      } else this.batch.set(pkt.deviceId, b);
      this.lastAccepted = { deviceId: pkt.deviceId, plain, evidence: pkt.evidence, counter: pkt.counter, keyId: pkt.keyId, us, at: new Date(), trail, bench };
      return { ok: true, plain, trail, us, bench };
    }

    checkSchema(type, p) {
      const R = RANGE[type];
      for (const k in R) {
        if (p[k] === undefined) continue;
        const [lo, hi] = R[k];
        if (typeof p[k] !== 'number' || p[k] < lo || p[k] > hi)
          return `Field "${k}" = ${p[k]} is outside the accepted range ${lo}–${hi}.`;
      }
      if (type === 'pacemaker' && !['DDD', 'VVI', 'AAI', 'DDI'].includes(p.mode)) return `Unknown pacing mode "${p.mode}".`;
      return null;
    }

    /* Decommission: the enrollment record and any live session are removed, so
       traffic that still claims this identity is refused at G1. */
    async revoke(deviceId, reason) {
      this.devices.delete(deviceId);
      this.sessions.delete(deviceId);
      await this.ledger.append(deviceId, 'DEVICE_REVOKED', { reason: reason || 'decommissioned' });
      this.emit({ t: new Date(), kind: 'warn', deviceId, msg: `enrollment revoked — ${reason || 'decommissioned'}` });
      return { ok: true };
    }

    /* Remote programming — the only path that can change device behaviour. */
    async command(deviceId, field, value, opts = {}) {
      const rec = this.devices.get(deviceId);
      const sess = this.sessions.get(deviceId);
      if (!rec) return this.reject(deviceId, 'G1', 'E01 UNKNOWN_DEVICE', 'Command names a device that is not enrolled.', opts.label);
      if (!sess || opts.unauthenticated) {
        const r = this.reject(deviceId, 'G3', 'E03 SESSION_INVALID', 'Remote programming requires an authenticated session.', opts.label);
        await this.ledger.append(deviceId, 'COMMAND_DENY', { field, value, code: 'E03' }); return r;
      }
      const range = (this.policy[rec.type] || {})[field];
      if (!range) { const r = this.reject(deviceId, 'G9', 'E09 POLICY_DENY', `"${field}" is not a remotely programmable parameter.`, opts.label); await this.ledger.append(deviceId, 'COMMAND_DENY', { field, value, code: 'E09' }); return r; }
      if (value < range[0] || value > range[1]) {
        const r = this.reject(deviceId, 'G9', 'E09 POLICY_DENY', `${field} = ${value} is outside the safe programming envelope ${range[0]}–${range[1]}.`, opts.label);
        await this.ledger.append(deviceId, 'COMMAND_DENY', { field, value, code: 'E09', envelope: range });
        return r;
      }
      const row = await this.ledger.append(deviceId, 'COMMAND_APPLY', { field, value, by: opts.by || 'clinician' });
      this.emit({ t: new Date(), kind: 'ok', deviceId, msg: `command accepted · ${field} → ${value} · ledger #${row.seq}` });
      return { ok: true, field, value, seq: row.seq };
    }
  }

  /* =====================================================================
     6. Shamir 2-of-3 over GF(256) — offline recovery-key custody only
     ===================================================================== */
  const GF = (() => {
    const exp = new Uint8Array(512), log = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
    const mul = (a, b) => (a && b) ? exp[log[a] + log[b]] : 0;
    const div = (a, b) => a ? exp[log[a] + 255 - log[b]] : 0;
    return { mul, div };
  })();

  const Shamir = {
    split(secret, n = 3, k = 2) {
      const shares = Array.from({ length: n }, (_, i) => ({ x: i + 1, y: new Uint8Array(secret.length) }));
      for (let j = 0; j < secret.length; j++) {
        const coef = [secret[j], ...rnd(k - 1)];
        shares.forEach(s => {
          let acc = 0;
          for (let d = coef.length - 1; d >= 0; d--) acc = GF.mul(acc, s.x) ^ coef[d];
          s.y[j] = acc;
        });
      }
      return shares;
    },
    combine(shares) {
      const len = shares[0].y.length, out = new Uint8Array(len);
      for (let j = 0; j < len; j++) {
        let acc = 0;
        for (let i = 0; i < shares.length; i++) {
          let num = 1, den = 1;
          for (let m = 0; m < shares.length; m++) {
            if (m === i) continue;
            num = GF.mul(num, shares[m].x);
            den = GF.mul(den, shares[i].x ^ shares[m].x);
          }
          acc ^= GF.mul(shares[i].y[j], GF.div(num, den));
        }
        out[j] = acc;
      }
      return out;
    }
  };


  /* =====================================================================
     7. Accounts and access control
     Passwords are never stored: PBKDF2-SHA-256, 120k iterations, per-account
     salt. Clinician sign-up is vetted three ways before an account exists.
     ===================================================================== */
  const MEDICAL_REGISTER = [
    { reg: 'KMC-2014-38210', name: 'Meera Iyer', council: 'Karnataka Medical Council', spec: 'Cardiac electrophysiology' },
    { reg: 'KMC-2017-44902', name: 'Samuel Fernandes', council: 'Karnataka Medical Council', spec: 'Endocrinology' },
    { reg: 'NMC-2011-90117', name: 'Arjun Bhat', council: 'National Medical Commission', spec: 'Cardiology' },
    { reg: 'KMC-2020-51733', name: 'Nisha Kulkarni', council: 'Karnataka Medical Council', spec: 'Cardiology' }
  ];
  const HOSPITAL_DOMAINS = ['hospital.in', 'bmsch.in', 'cardiochain.health'];

  const Store = {
    read(k, fb) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } },
    write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* memory-only session */ } }
  };

  const Auth = {
    accounts: null,
    load() { if (!this.accounts) this.accounts = Store.read('cc-accounts', null) || []; return this.accounts; },
    save() { Store.write('cc-accounts', this.accounts); },
    find(email) { return this.load().find(a => a.email.toLowerCase() === String(email || '').trim().toLowerCase()); },
    async derive(pw, saltHex) {
      const k = await S.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
      const bits = await S.deriveBits({ name: 'PBKDF2', salt: unhex(saltHex), iterations: 120000, hash: 'SHA-256' }, k, 256);
      return hex(bits);
    },
    async create(a) {
      const salt = hex(rnd(16));
      const acc = {
        email: String(a.email).trim().toLowerCase(), name: a.name, role: a.role,
        patientId: a.patientId || null, reg: a.reg || null, council: a.council || null,
        institution: a.institution || null, spec: a.spec || null,
        salt, hash: await this.derive(a.password, salt),
        createdAt: new Date().toISOString(), status: a.role === 'clinician' ? 'verified' : 'active'
      };
      this.load().push(acc); this.save();
      return acc;
    },
    async signIn(email, password) {
      const a = this.find(email);
      if (!a) return { ok: false, why: 'No account is registered with that email address.' };
      const h = await this.derive(password, a.salt);
      if (h !== a.hash) return { ok: false, why: 'That password does not match this account.' };
      return { ok: true, account: a };
    },
    checkRegister(reg, name) {
      const r = MEDICAL_REGISTER.find(x => x.reg.toUpperCase() === String(reg || '').trim().toUpperCase());
      if (!r) return { ok: false, why: 'That number is not in the medical council register.' };
      const surname = String(name || '').trim().split(/\s+/).pop().toLowerCase();
      if (!surname || !r.name.toLowerCase().includes(surname)) return { ok: false, why: `Registration ${r.reg} is held under a different name.` };
      return { ok: true, record: r };
    },
    checkDomain(email) {
      const d = (String(email || '').split('@')[1] || '').toLowerCase();
      return HOSPITAL_DOMAINS.includes(d) ? { ok: true }
        : { ok: false, why: 'Clinician accounts need a hospital-issued address (' + HOSPITAL_DOMAINS.join(', ') + ').' };
    },
    newCode() { return String(Math.floor(100000 + Math.random() * 900000)); },
    can(role, action) {
      const M = {
        patient: ['view.self'],
        clinician: ['view.self', 'view.patients', 'device.add', 'device.remove', 'device.program', 'audit.read'],
        ops: ['view.patients', 'audit.read', 'security.console', 'security.drill', 'key.recovery']
      };
      return (M[role] || []).indexOf(action) >= 0;
    }
  };

  return { S, te, td, rnd, hex, unhex, cat, u64be, sha256, canon, hkdf, now, clamp, r2, r3, FRESH, freshnessScore, ADC_MV_AT_SKIN, Physio, Device, Link, Ledger, Gateway, Shamir, STAGES, RANGE, Auth, MEDICAL_REGISTER, HOSPITAL_DOMAINS };
})();
