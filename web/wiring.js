/* CardioChain wiring test.
   A live, no-sign-in check of the ESP32 → AD8232 wiring and the three
   electrode pads, judged once a second from the firmware's stream:
     a number per sample at 250 Hz ("-1" = leads off),
     "#S lop= lon= min= max= mean= pwr=" once a second (firmware v2/v3),
     the CARDIOCHAIN-ECG banner at boot.
   Transports are the console's: the tools/serve.py bridge (Server-Sent Events)
   or Web Serial in Chrome. Nothing here is simulated.

   What the stream can and cannot prove, so the page never over-claims:
     - LO+ / LO− wires: proven once each has been seen both high (pad off) and
       low (pad on). A wire only ever seen low could be floating.
     - OUTPUT and 3.3V: proven once OUTPUT is driven, either parked on the top
       rail with the pads off, or moving mid-range with both pads on.
     - GND: proven once both pads read on and OUTPUT moves mid-range; the
       comparators and the amplifier can't do that without a ground.
     - Green (RL) has no lead-off detector. With red and yellow on, it is
       judged by mains hum: RL's job is to cancel it. */
(function () {
  'use strict';
  const FS = 250;

  /* ---------------- analysis (no DOM; also loads under node for tests) ---------------- */

  // Power of the DFT of y at frequency f (Hz), any f, not just bin centres.
  function dftPower(y, f) {
    const w = 2 * Math.PI * f / FS;
    let re = 0, im = 0;
    for (let n = 0; n < y.length; n++) { re += y[n] * Math.cos(w * n); im -= y[n] * Math.sin(w * n); }
    return re * re + im * im;
  }

  // Share of the signal's power sitting at mains frequency (50 or 60 Hz), 0..1.
  function humShare(x) {
    const N = x.length;
    if (N < FS) return null;
    let m = 0;
    for (let i = 0; i < N; i++) m += x[i];
    m /= N;
    const y = new Float64Array(N);
    let E = 0;
    for (let i = 0; i < N; i++) { y[i] = x[i] - m; E += y[i] * y[i]; }
    if (E / N < 1) return null;                 // flat line: nothing to judge
    const df = FS / N;                          // neighbouring bins catch 49.9 Hz leakage
    const band = f => dftPower(y, f - df) + dftPower(y, f) + dftPower(y, f + df);
    const p50 = band(50), p60 = band(60);
    return { share: Math.min(1, 2 * Math.max(p50, p60) / (N * E)), hz: p60 > p50 ? 60 : 50 };
  }

  const padOf = pct => pct >= 95 ? 'on' : pct >= 50 ? 'weak' : 'off';

  function Analyzer() { this.reset(); }
  Analyzer.prototype.reset = function () {
    this.sec = [];                              // every sample since the last status line
    this.run = [];                              // newest unbroken on-contact samples (≤ 2 s)
    this.hist = [];                             // one judged entry per second, newest last
    this.warm = 0;                              // status lines to ignore after a (re)boot
    this.proof = { gnd: 0, v33: 0, out: 0, lopHi: 0, lopLo: 0, lonHi: 0, lonLo: 0 };
    this.last = null;
    this.mains = 50;
  };
  Analyzer.prototype.sample = function (v) {
    this.sec.push(v);
    if (v >= 0) {
      this.run.push(v);
      if (this.run.length > 2 * FS) this.run.splice(0, this.run.length - 2 * FS);
    } else this.run.length = 0;
  };
  Analyzer.prototype.status = function (st, now) {
    const all = this.sec, on = all.filter(v => v >= 0);
    this.sec = [];
    const hum = this.run.length >= FS ? humShare(this.run) : null;
    if (hum) this.mains = hum.hz;
    const s = {
      at: now, st,
      onFrac: all.length ? on.length / all.length : 0,
      sat: on.length ? on.filter(v => v <= 8 || v >= 4087).length / on.length : null,
      hum: hum ? hum.share : null,
      warm: this.warm > 0
    };
    if (this.warm > 0) this.warm--;
    else this.judge(s, now);
    this.hist.push(s);
    if (this.hist.length > 60) this.hist.shift();
    this.last = s;
    return s;
  };
  Analyzer.prototype.judge = function (s, now) {
    const st = s.st, P = this.proof;
    s.pwr = st.pwr || 'ok';                     // v2 firmware sends no pwr field
    const contact = st.lop <= 5 && st.lon <= 5;
    const railHigh = st.min >= 3900;
    const moving = st.max - st.min > 20 && st.mean > 150 && st.mean < 3950;
    s.contact = contact;
    if (s.pwr === 'ok') {
      // "Low" only counts while OUTPUT moves: an unpowered sensor also drops
      // both LO pins to 0, which would otherwise pass for contact.
      if (st.lop >= 95) P.lopHi = now;
      if (st.lop <= 5 && moving) P.lopLo = now;
      if (st.lon >= 95) P.lonHi = now;
      if (st.lon <= 5 && moving) P.lonLo = now;
      if (contact && moving) P.gnd = P.v33 = P.out = now;
      else if (!contact && railHigh) P.v33 = P.out = now;
    }
    s.red = padOf(100 - st.lon);                // RA (red) drives LO−
    s.yellow = padOf(100 - st.lop);             // LA (yellow) drives LO+
    if (s.red !== 'on' || s.yellow !== 'on') s.green = 'unknown';
    else if (s.sat != null && s.sat > 0.9) s.green = 'stuck';     // pinned: no waveform to judge
    else if (s.hum == null) s.green = 'wait';
    else if (s.hum > 0.6 || (s.hum > 0.3 && s.sat > 0.25)) s.green = 'bad';   // hum big enough to clip
    else if (s.hum > 0.3 || (s.sat != null && s.sat > 0.05)) s.green = 'weak';
    else s.green = 'on';
    s.amp = s.pwr === 'overload' ? 'short'
      : s.pwr === 'settling' ? 'settling'
      : contact && st.max === 0 ? 'zero'
      : contact && s.sat != null && s.sat > 0.9 ? 'pinned'
      : contact && s.sat != null && s.sat > 0.2 ? 'clipping'
      : contact && moving ? 'measuring'
      : !contact && railHigh ? 'parked'
      : contact ? 'flat'
      : 'swinging';
  };
  // Consecutive newest seconds with OUTPUT dead at 0 while both pads read on.
  Analyzer.prototype.zeroRun = function () {
    let n = 0;
    for (let k = this.hist.length - 1; k >= 0 && this.hist[k].amp === 'zero'; k--) n++;
    return n;
  };
  // Times a pad went from on to not-on in the last minute.
  Analyzer.prototype.drops = function (key) {
    let n = 0, prev = null;
    for (const s of this.hist) {
      if (s.warm || !s[key]) { prev = null; continue; }
      if (prev === 'on' && s[key] !== 'on') n++;
      prev = s[key];
    }
    return n;
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Analyzer, humShare, FS };
    return;
  }

  /* ---------------- link to the board ---------------- */

  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const STATUS = /^#S lop=(\d+) lon=(\d+) min=(\d+) max=(\d+) mean=(\d+)(?: pwr=(\w+))?/;
  const A = new Analyzer();
  const L = {
    via: null, connected: false, es: null, port: null, reader: null, keep: false,
    lastData: 0, count: 0, rate: 0, banner: '', portName: '', err: '', bridge: null,
    retry: null, retrying: false, server: true
  };
  const webSerial = typeof navigator !== 'undefined' && 'serial' in navigator;

  async function probe() {
    try {
      const r = await fetch('/bridge/status', { cache: 'no-store' });
      L.bridge = await r.json(); L.server = true;
    } catch (e) { L.bridge = null; L.server = false; }
    return L.bridge;
  }

  function closeAll() {
    L.keep = false;
    if (L.es) { try { L.es.close(); } catch (e) {} L.es = null; }
    if (L.reader) { try { L.reader.cancel(); } catch (e) {} }
    if (L.port) { const p = L.port; setTimeout(() => p.close().catch(() => {}), 50); }
    L.port = null; L.reader = null; L.connected = false;
  }

  function begin(via) {
    L.via = via; L.connected = true; L.retrying = false; L.err = '';
    L.lastData = Date.now(); L.count = 0;
    A.reset(); A.warm = 2;                      // opening the port can restart the ESP32
    trace.clear();
    render();
  }

  function openBridge() {
    closeAll();
    L.es = new EventSource('/bridge/stream');
    L.es.onmessage = ev => { if (ev.data) ev.data.split('|').forEach(x => line(x.trim())); };
    L.es.onerror = () => { if (L.es && L.es.readyState === 2) retryBridge('The bridge stream closed.'); };
    L.portName = (L.bridge && L.bridge.port) || '';
    begin('bridge');
  }

  // Keep trying until the board is back: replugging the USB recovers by itself.
  function retryBridge(why) {
    closeAll();
    L.via = 'bridge'; L.retrying = true; L.err = why;
    clearTimeout(L.retry);
    L.retry = setTimeout(async () => {
      const b = await probe();
      if (b && b.available) openBridge();
      else retryBridge(!L.server ? 'The CardioChain server is not running.' : !b.pyserial ? 'The server has no pyserial, so its bridge is off.' : 'The ESP32 is not on USB.');
    }, 2500);
    render();
  }

  const BRIDGE_ERR = {
    port_busy_or_unavailable: 'The USB port is busy: close the Arduino Serial Monitor, the self-test, or another page using the board.',
    no_ESP32_serial_port_found: 'The ESP32 is not on USB.',
    read_stopped: 'The USB link dropped. Unplug and replug the ESP32 if this repeats.',
    pyserial_missing: 'The server has no pyserial, so its bridge is off.'
  };

  async function useUsb() {
    let p;
    try { p = await navigator.serial.requestPort(); }
    catch (e) { toast('warn', 'No board picked', 'Pick “CP2102 USB to UART” or usbserial in the list.'); return; }
    clearTimeout(L.retry);
    closeAll();
    for (let i = 0; ; i++) {                    // the bridge needs ~1.5 s to let go of the port
      try { await p.open({ baudRate: 115200 }); break; }
      catch (e) {
        if (i >= 8) { L.err = 'The port is busy. Close the Arduino Serial Monitor, the self-test, or another tab using the board.'; render(); return; }
        await new Promise(r => setTimeout(r, 500));
      }
    }
    L.port = p; L.keep = true;
    begin('usb');
    const dec = new TextDecoder();
    let buf = '';
    try {
      L.reader = p.readable.getReader();
      while (L.keep) {
        const { value, done } = await L.reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) { line(buf.slice(0, nl).trim()); buf = buf.slice(nl + 1); }
      }
    } catch (e) {
      L.err = 'USB read stopped: ' + (e.message || e);
    } finally {
      try { L.reader && L.reader.releaseLock(); } catch (e) {}
      if (L.via === 'usb') { closeAll(); render(); }
    }
  }

  function line(x) {
    if (!x) return;
    L.lastData = Date.now();
    if (x.charCodeAt(0) === 35) {               // '#'
      if (x.startsWith('#BRIDGE open=')) { L.portName = x.slice(13); return; }
      if (x.startsWith('#BRIDGE error=')) { const k = x.slice(14); retryBridge(BRIDGE_ERR[k] || 'Bridge: ' + k.replace(/_/g, ' ')); return; }
      const m = STATUS.exec(x);
      if (m) {
        A.status({ lop: +m[1], lon: +m[2], min: +m[3], max: +m[4], mean: +m[5], pwr: m[6] || null }, Date.now());
        render();
      }
      return;
    }
    if (x.startsWith('CARDIOCHAIN-')) { L.banner = x; A.warm = 5; return; }   // a reboot: LO± read falsely clean for ~3 s
    const v = Number(x);
    if (!Number.isFinite(v)) return;            // boot ROM text, stray bytes
    A.sample(v | 0);
    trace.push(v | 0);
    L.count++;
  }

  setInterval(() => {
    L.rate = L.count; L.count = 0;
    const quiet = L.connected ? Date.now() - L.lastData : 0;
    if (L.connected && L.via === 'bridge' && quiet > 6000) retryBridge('No data from the ESP32 for 6 s. If the red light is on, unplug and replug its USB.');
    else render();
  }, 1000);

  /* ---------------- live trace ---------------- */

  const trace = (() => {
    const N = FS * 6;
    const raw = new Int16Array(N).fill(-2);     // -2 = nothing yet, -1 = leads off
    const clean = new Float32Array(N).fill(NaN);
    let i = 0, dirty = true, mode = 'raw';
    // Display-only filters: a notch at mains, a 35 Hz low-pass, a slow baseline.
    const biquad = (b0, b1, b2, a0, a1, a2) => ({ b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 });
    const notchFor = f => { const w = 2 * Math.PI * f / FS, al = Math.sin(w) / (2 * 4); return biquad(1, -2 * Math.cos(w), 1, 1 + al, -2 * Math.cos(w), 1 - al); };
    const lowpass = (() => { const w = 2 * Math.PI * 35 / FS, al = Math.sin(w) / Math.SQRT2, c = Math.cos(w); return biquad((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al); })();
    let notch = notchFor(50), notchHz = 50, base = 0, fresh = true;
    const step = (q, x) => { const y = q.b0 * x + q.b1 * q.x1 + q.b2 * q.x2 - q.a1 * q.y1 - q.a2 * q.y2; q.x2 = q.x1; q.x1 = x; q.y2 = q.y1; q.y1 = y; return y; };
    const settle = (q, v) => { q.x1 = q.x2 = q.y1 = q.y2 = v; };
    return {
      clear() { raw.fill(-2); clean.fill(NaN); fresh = true; dirty = true; },
      push(v) {
        raw[i] = v;
        if (v < 0) { clean[i] = NaN; fresh = true; }
        else {
          if (notchHz !== A.mains) { notch = notchFor(A.mains); notchHz = A.mains; fresh = true; }
          if (fresh) { settle(notch, v); settle(lowpass, v); base = v; fresh = false; }
          const y = step(lowpass, step(notch, v));
          base += (y - base) / (0.6 * FS);
          clean[i] = y - base;
        }
        i = (i + 1) % N; dirty = true;
      },
      setMode(m) { mode = m; dirty = true; },
      get mode() { return mode; },
      draw() {
        requestAnimationFrame(() => this.draw());
        if (!dirty) return;
        dirty = false;
        const c = $('#trace'), dpr = window.devicePixelRatio || 1;
        const W = c.clientWidth, H = c.clientHeight;
        if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
        const x = c.getContext('2d');
        x.setTransform(dpr, 0, 0, dpr, 0, 0);
        x.clearRect(0, 0, W, H);
        const css = getComputedStyle(document.documentElement), col = n => css.getPropertyValue(n).trim();
        // millimetre paper: minor every 8 px, major every 40 px
        for (let gx = 0; gx <= W; gx += 8) { x.fillStyle = gx % 40 ? col('--grid-minor') : col('--grid-major'); x.fillRect(gx, 0, 1, H); }
        for (let gy = 0; gy <= H; gy += 8) { x.fillStyle = gy % 40 ? col('--grid-minor') : col('--grid-major'); x.fillRect(0, gy, W, 1); }
        const pad = 14, top = pad, bot = H - pad;
        let yOf, scale = 0;
        if (mode === 'raw') {
          yOf = v => bot - (v / 4095) * (bot - top);
          x.setLineDash([5, 5]); x.strokeStyle = col('--caution'); x.lineWidth = 1;
          x.beginPath(); x.moveTo(0, top); x.lineTo(W, top); x.moveTo(0, bot); x.lineTo(W, bot); x.stroke(); x.setLineDash([]);
          x.font = '600 11px ' + col('--mono'); x.fillStyle = col('--caution');
          x.fillText('TOP RAIL 4095', 6, top + 13); x.fillText('BOTTOM RAIL 0', 6, bot - 5);
        } else {
          for (let k = 0; k < N; k++) if (clean[k] === clean[k]) scale = Math.max(scale, Math.abs(clean[k]));
          scale = Math.max(scale, 20);
          const mid = (top + bot) / 2;
          yOf = v => mid - (v / scale) * ((bot - top) / 2);
        }
        const px = W / N;
        x.strokeStyle = col('--ink'); x.lineWidth = 1.6; x.lineJoin = 'round';
        x.beginPath();
        let pen = false, offFrom = -1;
        const offs = [];
        for (let k = 0; k < N; k++) {
          const idx = (i + k) % N, r = raw[idx];
          const v = mode === 'raw' ? r : clean[idx];
          if (r === -1) { if (offFrom < 0) offFrom = k; pen = false; continue; }
          if (offFrom >= 0) { offs.push([offFrom, k]); offFrom = -1; }
          if (r < -1 || v !== v) { pen = false; continue; }
          const X = k * px, Y = yOf(v);
          if (pen) x.lineTo(X, Y); else { x.moveTo(X, Y); pen = true; }
        }
        if (offFrom >= 0) offs.push([offFrom, N]);
        x.stroke();
        // leads-off spans: a dashed line and a printed note
        x.setLineDash([4, 6]); x.strokeStyle = col('--stamp'); x.lineWidth = 1.5;
        x.font = '700 12px ' + col('--mono'); x.fillStyle = col('--stamp');
        for (const [a, b] of offs) {
          const Y = (top + bot) / 2;
          x.beginPath(); x.moveTo(a * px, Y); x.lineTo(b * px, Y); x.stroke();
          if ((b - a) * px > 96) x.fillText('PADS OFF', a * px + 6, Y - 6);
        }
        x.setLineDash([]);
        $('#trace-l').innerHTML = mode === 'raw'
          ? '<b>Raw ADC</b> · 0–4095 counts · last 6 s · a flat line on a rail means the amplifier is saturated'
          : `<b>Hum removed</b> · ${notchHz} Hz notch, 35 Hz low-pass, auto-scaled ±${Math.round(scale)} counts · display only`;
        const s = A.last;
        $('#trace-r').textContent = s && !s.warm && s.hum != null ? `mains hum ${Math.round(s.hum * 100)}% of signal · clipping ${Math.round((s.sat || 0) * 100)}%` : '';
      }
    };
  })();

  /* ---------------- reading the evidence ---------------- */

  const ago = (t, now) => { const s = Math.round((now - t) / 1000); return s < 2 ? 'now' : s < 90 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; };

  function wires(now) {
    const P = A.proof, s = A.last, short = s && !s.warm && s.pwr === 'overload';
    const loWire = (id, name, pin, pad, hi, lo) => {
      const ok = hi && lo;
      return {
        id, name, pin, state: ok ? 'ok' : 'wait',
        word: ok ? 'working' : 'not proven yet',
        note: ok ? `Seen ${pad} pad off and on: the wire carries both states.`
          : lo ? `Only seen the ${pad} pad on. To prove this wire, lift the ${pad} pad for 2 s and press it back.`
          : hi ? `Only seen the ${pad} pad off. Press the ${pad} pad onto skin to prove this wire.`
          : 'No reading yet.'
      };
    };
    return [
      short ? { id: 'gnd', name: 'GND', pin: 'GND', state: 'bad', word: 'short', note: '3.3V and GND are touching, or their two wires are swapped. GPIO25 has switched the sensor off to protect the board.' }
        : P.gnd ? { id: 'gnd', name: 'GND', pin: 'GND', state: 'ok', word: 'working', note: 'Both pads read on and OUTPUT moved: that needs a ground. Last proven ' + ago(P.gnd, now) + '.' }
        : { id: 'gnd', name: 'GND', pin: 'GND', state: 'wait', word: 'not proven yet', note: 'Proven when red and yellow are both on skin and OUTPUT moves.' },
      short ? { id: 'v33', name: '3.3V', pin: 'G25', state: 'bad', word: 'short', note: 'GPIO25 could not hold 3.3 V: the sensor draws far too much. Check that 3.3V and GND are not swapped or bridged.' }
        : P.v33 ? { id: 'v33', name: '3.3V', pin: 'G25', state: 'ok', word: 'working', note: 'The sensor is driving OUTPUT, so it has power. Last proven ' + ago(P.v33, now) + '.' }
        : { id: 'v33', name: '3.3V', pin: 'G25', state: 'wait', word: 'not proven yet', note: 'GPIO25 reports no short. Proven once the sensor drives OUTPUT.' },
      P.out ? { id: 'out', name: 'OUTPUT', pin: 'G34', state: 'ok', word: 'working', note: 'G34 is reading a driven signal. Last proven ' + ago(P.out, now) + '.' }
        : { id: 'out', name: 'OUTPUT', pin: 'G34', state: 'wait', word: 'not proven yet', note: 'Proven when OUTPUT sits on the top rail with the pads off, or moves with both pads on.' },
      loWire('lon', 'LO−', 'G33', 'red', P.lonHi, P.lonLo),
      loWire('lop', 'LO+', 'G32', 'yellow', P.lopHi, P.lopLo)
    ];
  }

  const PAD_WORD = { on: 'on', weak: 'flickering', off: 'off' };
  function padInfo(s) {
    if (!s || s.warm || !s.red) return null;
    const st = s.st;
    const zero = s.amp === 'zero';              // "on" may just be an unpowered sensor
    const red = { cls: zero ? 'warn' : s.red === 'on' ? 'ok' : s.red === 'weak' ? 'warn' : 'bad', word: zero ? 'unconfirmed' : PAD_WORD[s.red], pct: 100 - st.lon };
    const yellow = { cls: zero ? 'warn' : s.yellow === 'on' ? 'ok' : s.yellow === 'weak' ? 'warn' : 'bad', word: zero ? 'unconfirmed' : PAD_WORD[s.yellow], pct: 100 - st.lop };
    const hum = s.hum == null ? '' : ` · hum ${Math.round(s.hum * 100)}%`;
    const green = {
      unknown: { cls: 'wait', word: 'judged once red and yellow are on' },
      wait: { cls: 'wait', word: 'measuring hum…' },
      bad: { cls: 'bad', word: 'likely loose: mains hum' + hum },
      stuck: { cls: 'warn', word: 'can’t judge: signal stuck on a rail' },
      weak: { cls: 'warn', word: 'some hum' + hum },
      on: { cls: 'ok', word: 'on: hum is low' + hum }
    }[s.green];
    return { red, yellow, green };
  }

  function headline(now) {
    if (!L.connected) {
      if (L.retrying) return ['bad', L.server ? 'Board not reachable' : 'Server not running', L.err + ' Retrying every few seconds.'];
      if (L.err) return ['bad', 'Board not connected', L.err];
      return ['idle', 'Connecting to the board', 'Looking for the CardioChain server and the ESP32 on USB.'];
    }
    if (now - L.lastData > 2500) return ['bad', 'No data from the ESP32', 'The USB link is open but nothing is arriving. If the board’s red light is on, unplug and replug its USB.'];
    const s = A.last;
    if (!s) return ['idle', 'Waiting for the sensor', 'The first status line arrives within a second.'];
    if (s.warm) return ['idle', 'Sensor starting up', 'The ESP32 restarted when the link opened. Its pad readings are not trustworthy for the first few seconds.'];
    if (s.pwr === 'overload') return ['bad', 'Short on the sensor’s power', 'The AD8232’s 3.3V is touching GND, or those two wires are swapped. GPIO25 switched the sensor off; the ESP32 is safe.'];
    if (s.pwr === 'settling') return ['warn', 'Sensor powering up', 'GPIO25 is switching the sensor on.'];
    if (s.amp === 'zero') {
      const n = A.zeroRun();
      return [n >= 8 ? 'bad' : 'warn', n >= 8 ? 'Sensor looks unpowered' : 'OUTPUT stuck at 0',
        `For ${n} s both pads have read “on” while OUTPUT sat at exactly 0. An AD8232 that has lost its 3.3V reads exactly like this, because its LO pins drop to 0 too. A loose header is the usual cause. Test: lift the red pad for 2 s. If the red pad doesn’t turn OFF here, the sensor has no power: reseat the header or the 3.3V wire. If it does turn OFF, the sensor is fine and the amplifier is still settling, so hold still.`];
    }
    if (s.red === 'off' && s.yellow === 'off') return ['bad', 'Red and yellow pads off', 'Neither pad is touching skin, or the electrode cable is out of the AD8232’s jack. Push the plug fully in and press both pads down.'];
    if (s.red === 'off') return ['bad', 'Red pad off', 'Right arm. Press the pad down and click its snap fully onto the red lead.'];
    if (s.yellow === 'off') return ['bad', 'Yellow pad off', 'Left arm. Press the pad down and click its snap fully onto the yellow lead.'];
    if (s.red === 'weak' || s.yellow === 'weak') {
      const which = s.red === 'weak' && s.yellow === 'weak' ? 'Red and yellow pads' : s.red === 'weak' ? 'Red pad' : 'Yellow pad';
      return ['warn', which + ' flickering', 'Contact keeps breaking. Press the pad down, check its snap, keep the arm still. If every pad flickers together, the sensor’s header is loose.'];
    }
    if (s.green === 'bad') return ['warn', 'Mains hum is drowning the signal', `Red and yellow are on, but ${Math.round(s.hum * 100)}% of the signal is ${A.mains} Hz hum from the room’s wiring. Check the green pad: snap clicked on, pad stuck down, or move it to your right ankle. Keep the cable away from power leads.`];
    if (s.amp === 'pinned' || s.amp === 'flat') return ['warn', 'Pads on, signal stuck', 'Both pads read on but OUTPUT is not moving. The amplifier settles a few seconds after the pads touch: hold still. If it stays stuck, the pads are dry; use fresh gel pads.'];
    if (s.green === 'weak' || s.amp === 'clipping') return ['warn', 'Pads on, some hum', 'Contact is good. Some hum or clipping is left: keep the cable away from power leads and the laptop charger out.'];
    const left = wires(now).filter(w => w.state !== 'ok');
    if (left.length) return ['ok', 'All three pads on', left.map(w => w.name).join(', ') + (left.length > 1 ? ' are' : ' is') + ' not proven yet. ' + left.map(w => w.note).filter((n, k, a) => a.indexOf(n) === k)[0]];
    return ['ok', 'All wiring working · all three pads on', 'The AD8232 is measuring. Switch the trace to “Hum removed” and look for a regular spike: that is the heartbeat.'];
  }

  /* ---------------- drawing the page ---------------- */

  function setCls(el, base, cls) { if (el) el.setAttribute('class', base + ' ' + cls); }
  function word(cls, text) { return `<tspan class="${cls}-t">${esc(text)}</tspan>`; }

  function render() {
    const now = Date.now(), s = A.last, live = L.connected && now - L.lastData <= 2500;

    // top bar link state and actions
    const dot = live ? 'on' : L.connected ? 'off' : L.retrying ? 'off' : 'wait';
    $('#link').innerHTML = `<span class="state ${dot === 'wait' ? 'wait' : dot}"><i></i>${live ? 'Live' : L.connected ? 'No data' : L.retrying ? 'Reconnecting' : 'Not connected'}</span>
      <span class="meta">${live ? (L.via === 'usb' ? 'Web Serial' : 'bridge') + ' · ' + L.rate + '/s' : ''}</span>`;
    const acts = [];
    if (!L.connected && !L.retrying) acts.push('<button class="btn primary" id="a-bridge">Connect to the board</button>');
    if (webSerial && L.via !== 'usb') acts.push('<button class="btn pen" id="a-usb">Use Chrome USB instead</button>');
    acts.push('<button class="btn" id="a-reset" title="Forget what has been proven, e.g. after rewiring">Re-check wiring</button>');
    $('#actions').innerHTML = acts.join('');

    // headline
    const [hc, ht, hn] = headline(now);
    const h = $('#headline');
    h.className = 'statement ' + (hc === 'warn' ? 'bad' : hc);
    if (hc === 'warn') h.style.color = 'var(--caution)'; else h.style.color = '';
    h.textContent = ht;
    $('#headline-note').textContent = hn;
    const W = wires(now), pads = padInfo(s);
    const nOk = W.filter(w => w.state === 'ok').length;
    const nPads = pads ? [pads.red, pads.yellow, pads.green].filter(p => p.cls === 'ok').length : 0;
    $('#tally').innerHTML = `<div>wires proven<b>${nOk}/5</b></div><div>pads on<b>${pads ? nPads : '–'}/3</b></div>`;

    // diagram: USB and ESP32
    setCls($('#w-usb'), 'wire', live ? 'ok' : L.connected ? 'bad' : 'wait');
    $('#esp-port').textContent = L.portName ? L.portName.replace('/dev/cu.', '') : 'DevKit';
    $('#esp-t').innerHTML = live ? word('ok', `streaming ${L.rate} samples/s`) : L.connected ? word('bad', 'no data') : word('wait', 'not connected');
    for (const w of W) {
      setCls($('#w-' + w.id), 'wire', live ? w.state : 'wait');
      $('#wl-' + w.id).innerHTML = `<tspan class="n">${esc(w.name)}</tspan> ${word(live ? w.state : 'wait', live ? w.word : '—')}`;
    }

    // diagram: AD8232
    const known = live && s && !s.warm && s.pwr;
    const PWR = { ok: ['ok', 'powered · no short'], overload: ['bad', 'POWER SHORT'], settling: ['warn', 'powering up'] };
    const AMP = {
      measuring: ['ok', 'measuring'], parked: ['wait', 'idle: pads off'], clipping: ['warn', 'clipping'],
      pinned: ['warn', 'stuck on a rail'], flat: ['warn', 'output flat'], swinging: ['warn', 'output swinging'],
      zero: ['bad', 'output dead at 0'],
      short: ['bad', 'off'], settling: ['warn', 'starting']
    };
    $('#mod-pwr').innerHTML = known ? word(...PWR[s.pwr] || ['wait', s.pwr]) : word('wait', s && s.warm ? 'starting up' : 'power unknown');
    $('#mod-amp').innerHTML = known ? word(...AMP[s.amp]) : '';

    // diagram: pads
    const padSet = (key, p, note) => {
      setCls($('#r-' + key), 'ring', live && p ? p.cls : 'wait');
      setCls($('#l-' + key), 'lead', live && p && p.cls !== 'bad' ? '' : 'off');
      $('#t-' + key).innerHTML = live && p ? word(p.cls, note) : word('wait', live ? 'waiting' : '—');
    };
    padSet('red', pads && pads.red, pads ? `${pads.red.word} · ${pads.red.pct}% contact` : '');
    padSet('yellow', pads && pads.yellow, pads ? `${pads.yellow.word} · ${pads.yellow.pct}% contact` : '');
    padSet('green', pads && pads.green, pads ? pads.green.word : '');

    // wires panel
    const STAMP = { ok: 'pass', bad: '', warn: 'warn', wait: 'quiet' };
    $('#wires').innerHTML = W.map(w => `<div class="check">
        <div><b>${esc(w.name)}</b><span class="k">→ ${esc(w.pin)}</span></div>
        <span class="stamp ${STAMP[live ? w.state : 'wait']}">${esc(live ? w.word : 'no data')}</span>
        <p class="note">${esc(w.note)}</p></div>`).join('') + `<div class="check">
        <div><b>SDN</b><span class="k">→ nothing</span></div><span class="stamp quiet">not connected</span>
        <p class="note">Correct: left unconnected, the sensor keeps itself switched on.</p></div>`;

    // module panel
    const st = s && s.st;
    const ampNote = !known ? '—' : {
      measuring: 'Measuring: both pads on and OUTPUT is moving.',
      parked: 'Idle on the top rail. Normal while the pads are off.',
      clipping: `Hitting a rail ${Math.round(s.sat * 100)}% of the time: hum or movement is bigger than the input range.`,
      pinned: 'Pads on but OUTPUT is stuck on a rail. It settles a few seconds after the pads touch.',
      flat: 'Pads on but OUTPUT barely moves.',
      zero: 'OUTPUT is exactly 0 and both LO pins read low. Either it is saturated low, or the sensor has no 3.3V (a loose header). Lift a pad to tell which.',
      swinging: 'Pads read off but OUTPUT swings: hum on loose leads, or the sensor is losing power (loose header).',
      short: 'Switched off by GPIO25 because of the short.',
      settling: 'GPIO25 is switching the sensor on.'
    }[s.amp];
    $('#module').innerHTML = `<dl class="kv">
      <dt>Power (G25)</dt><dd>${known ? `<span class="${s.pwr === 'ok' ? 'ok' : s.pwr === 'overload' ? 'bad' : 'warn'}-ink">${esc(s.pwr === 'ok' ? 'on, no short' : s.pwr === 'overload' ? 'short: switched off' : 'switching on')}</span>` : '—'}</dd>
      <dt>Amplifier</dt><dd>${esc(ampNote)}</dd>
      <dt>OUTPUT, last second</dt><dd class="num">${st && live ? `${st.min}–${st.max} · mean ${st.mean}` : '—'}</dd>
      <dt>Mains hum</dt><dd>${known && s.hum != null ? `<span class="${s.hum > 0.6 ? 'bad' : s.hum > 0.3 ? 'warn' : 'ok'}-ink">${Math.round(s.hum * 100)}%</span> of the signal at ${A.mains} Hz` : known ? (s.contact ? 'nothing to measure: OUTPUT is flat' : 'measured once both pads are on') : '—'}</dd>
      <dt>Firmware</dt><dd>${esc(L.banner ? L.banner.replace('CARDIOCHAIN-ECG ', 'CardioChain ECG ') : st ? (st.pwr ? 'v3 (banner prints only at boot)' : 'v2') : '—')}</dd>
      <dt>Link</dt><dd>${live ? (L.via === 'usb' ? 'Chrome Web Serial' : 'server bridge') + ' · ' + L.rate + ' samples/s' : esc(L.err || 'not connected')}</dd>
    </dl>`;

    // pads panel
    const padRow = (chip, name, where, p, extra) => `<div class="check">
        <div><span class="chip" style="background:${chip}"></span><b>${name}</b><span class="k">${where}</span></div>
        <span class="stamp ${p ? STAMP[p.cls] : 'quiet'}">${esc(p ? p.word.split(':')[0].split(' · ')[0] : 'no data')}</span>
        ${extra}</div>`;
    const bar = p => p ? `<div class="bar ${p.cls === 'ok' ? '' : 'bad'}"><i style="--v:${p.pct / 100}"></i></div>` : '';
    const drops = k => { const n = A.drops(k); return n ? ` Dropped out ${n}× in the last minute.` : ''; };
    const why = s && s.amp === 'zero' ? ' Reads on, but OUTPUT is dead at 0, so this may just be an unpowered sensor.' : '';
    $('#pads').innerHTML =
      padRow('#D2372C', 'Red', 'right arm · RA · LO−', live && pads && pads.red, bar(live && pads && pads.red) + `<p class="note">${live && pads ? `${pads.red.pct}% contact.${why}${drops('red')}` : 'Inside of the right forearm, just above the wrist.'}</p>`) +
      padRow('#E9B400', 'Yellow', 'left arm · LA · LO+', live && pads && pads.yellow, bar(live && pads && pads.yellow) + `<p class="note">${live && pads ? `${pads.yellow.pct}% contact.${why}${drops('yellow')}` : 'Inside of the left forearm, just above the wrist.'}</p>`) +
      padRow('#23934A', 'Green', 'right forearm · RL', live && pads && pads.green, `<p class="note">${live && pads ? esc(pads.green.word.charAt(0).toUpperCase() + pads.green.word.slice(1)) + '. The sensor can’t detect this pad directly; it is judged by how much mains hum gets through.' : 'A hand-width above the red pad, or on the right ankle.'}</p>`);

    // 60-second history
    const H = A.hist, cells = fn => {
      const out = [];
      for (let k = 0; k < 60 - H.length; k++) out.push('<i></i>');
      for (const e of H) out.push(`<i class="${e.warm ? '' : fn(e)}" title="${new Date(e.at).toLocaleTimeString()}"></i>`);
      return `<div class="cells">${out.join('')}</div>`;
    };
    const padCls = (v, e) => e.amp === 'zero' ? 'warn' : v === 'on' ? 'ok' : v === 'weak' ? 'warn' : v === 'off' ? 'bad' : '';
    const greenCls = v => v === 'on' ? 'ok' : v === 'bad' ? 'bad' : v === 'weak' || v === 'stuck' ? 'warn' : '';
    const ampCls = v => v === 'measuring' ? 'ok' : v === 'parked' ? 'quiet' : v === 'short' || v === 'zero' ? 'bad' : v ? 'warn' : '';
    const count = (k, f) => H.filter(e => !e.warm && f(e[k], e)).length;
    const onSure = (v, e) => v === 'on' && e.amp !== 'zero';
    $('#history').innerHTML = `
      <span class="lbl"><span class="chip" style="background:#D2372C"></span>Red pad</span>${cells(e => padCls(e.red, e))}<span class="cnt">${count('red', onSure)} s on · ${A.drops('red')} drops</span>
      <span class="lbl"><span class="chip" style="background:#E9B400"></span>Yellow pad</span>${cells(e => padCls(e.yellow, e))}<span class="cnt">${count('yellow', onSure)} s on · ${A.drops('yellow')} drops</span>
      <span class="lbl"><span class="chip" style="background:#23934A"></span>Green pad (hum)</span>${cells(e => greenCls(e.green))}<span class="cnt">${count('green', v => v === 'on')} s quiet</span>
      <span class="lbl">AD8232 output</span>${cells(e => ampCls(e.amp))}<span class="cnt">${count('amp', v => v === 'measuring')} s measuring</span>
      <div class="axis"><span>60 s ago</span><span>now</span></div>`;
  }

  function toast(kind, title, msg) {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.innerHTML = `<b>${esc(title)}</b><span>${esc(msg)}</span>`;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }

  document.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.id === 'a-bridge') { clearTimeout(L.retry); probe().then(r => r && r.available ? openBridge() : retryBridge(!L.server ? 'The CardioChain server is not running.' : 'The ESP32 is not on USB.')); }
    if (b.id === 'a-usb') useUsb();
    if (b.id === 'a-reset') { A.reset(); trace.clear(); toast('ok', 'Re-checking', 'Every wire goes back to “not proven” until the stream proves it again.'); render(); }
    if (b.id === 'v-raw' || b.id === 'v-clean') {
      trace.setMode(b.id === 'v-raw' ? 'raw' : 'clean');
      $('#v-raw').classList.toggle('on', b.id === 'v-raw'); $('#v-raw').setAttribute('aria-pressed', b.id === 'v-raw');
      $('#v-clean').classList.toggle('on', b.id === 'v-clean'); $('#v-clean').setAttribute('aria-pressed', b.id === 'v-clean');
    }
  });

  // Start: prefer the server's bridge (no picker); fall back to Chrome USB on a click.
  render();
  trace.draw();
  probe().then(b => {
    if (b && b.available) openBridge();
    else if (!L.server) { L.err = webSerial ? 'The CardioChain server is not running. Double-click start_mac.command, or connect with Chrome USB.' : 'The CardioChain server is not running. Double-click start_mac.command.'; render(); }
    else retryBridge(b && !b.pyserial ? 'The server has no pyserial, so its bridge is off.' : 'The ESP32 is not on USB.');
  });
})();
