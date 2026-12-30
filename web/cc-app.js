/* =====================================================================
   CardioChain — application + UI
   The console is a 12-lead printout that keeps printing: a printed header
   block, a Lead I rhythm strip in real units, and the gateway's verdict for
   every second of it.
   ===================================================================== */
(function () {
  'use strict';
  const { Gateway, Device, Link, hex, canon, STAGES, Auth, FRESH, freshnessScore } = CC;

  /* ---------------- clinical data (demonstration identities) ---------------- */
  const DOCTORS = [
    { id: 'DR-01', name: 'Dr. Meera Iyer', spec: 'Cardiac electrophysiology', unit: 'Device clinic, Ward 4B' }
  ];
  const PATIENTS = [
    { id: 'PT-1041', name: 'Ananya Rao', age: 64, sex: 'F', mrn: 'MRN 41-0993', dx: 'Complete heart block; paroxysmal AF', doctor: 'DR-01', since: '2024-06-11' },
    { id: 'PT-1077', name: 'Rahul Menon', age: 38, sex: 'M', mrn: 'MRN 41-1204', dx: 'Type 1 diabetes on closed-loop pump', doctor: 'DR-01', since: '2025-02-03' },
    { id: 'PT-1092', name: 'Fatima Sheikh', age: 71, sex: 'F', mrn: 'MRN 41-1518', dx: 'Sick sinus syndrome', doctor: 'DR-01', since: '2023-11-27' }
  ];
  const DEVICE_CFG = HW_ONLY ? [
    // hardware mode: one device, fed only by the AD8232 on the presenter
    { id: 'CC-ICM-2210', type: 'monitor', model: 'CardioChain ICM-20 insertable cardiac monitor', patient: 'PT-1041', hr0: 71, implanted: '11 Jun 2024', fw: '1.2.9' }
  ] : [
    { id: 'CC-ICM-2210', type: 'monitor', model: 'CardioChain ICM-20 insertable cardiac monitor', patient: 'PT-1041', hr0: 71, implanted: '11 Jun 2024', fw: '1.2.9' },
    { id: 'CC-PM-0431', type: 'pacemaker', model: 'CardioChain PM-100 dual-chamber pacemaker', patient: 'PT-1041', hr0: 71, implanted: '11 Jun 2024', fw: '1.4.2' },
    { id: 'CC-IP-7788', type: 'pump', model: 'CardioChain IP-200 insulin pump with CGM', patient: 'PT-1077', hr0: 78, implanted: '03 Feb 2025', fw: '2.0.1' },
    { id: 'CC-PM-0512', type: 'pacemaker', model: 'CardioChain PM-100 dual-chamber pacemaker', patient: 'PT-1092', hr0: 63, implanted: '27 Nov 2023', fw: '1.4.2' }
  ];
  const TYPE_NAME = { pacemaker: 'Pacemaker', pump: 'Insulin pump', monitor: 'Cardiac monitor' };
  const MODEL = {
    pacemaker: 'CardioChain PM-100 dual-chamber pacemaker',
    pump: 'CardioChain IP-200 insulin pump with CGM',
    monitor: 'CardioChain ICM-20 insertable cardiac monitor'
  };
  const PREFIX = { pacemaker: 'CC-PM', pump: 'CC-IP', monitor: 'CC-ICM' };
  let DEVICE_LIST = DEVICE_CFG.slice();
  const LIVE_ID = 'CC-ICM-2210';

  /* ---------------- state ---------------- */
  const gw = new Gateway();
  const devices = new Map();
  const state = {
    role: null, patientId: 'PT-1041', view: 'login',
    device: null, patient: null, booted: false,
    ledgerTampered: false,
    account: null, auth: { tab: 'signin', role: 'patient', step: 1, draft: {}, code: null, error: '', notice: '' },
    attackerOnline: false, lastIntrusion: null, confirmRemove: null, addError: '',
    liveDeviceId: null, serial: { connected: false, via: null, rate: 0, count: 0, err: '', banner: '' },
    sel: null,              // a packet picked on the strip: { deviceId, at }
    drill: null,            // last drill result shown on the drills page
    matrix: null,           // last full campaign
    chainResult: null,
    perDevice: new Map()    // rolling UI history per device
  };
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const patientOf = id => PATIENTS.find(p => p.id === id);
  const devicesOf = pid => DEVICE_LIST.filter(d => d.patient === pid).map(d => devices.get(d.id)).filter(Boolean);
  const allDevices = () => DEVICE_LIST.map(d => devices.get(d.id)).filter(Boolean);
  const can = action => state.account && Auth.can(state.account.role, action);
  const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* All traffic goes through one queue so a drill packet and a scheduled
     packet can never overtake each other on the wire. */
  let chain = Promise.resolve();
  function serial(fn) { const p = chain.then(fn, fn); chain = p.then(() => {}, () => {}); return p; }
  const tx = (d, mut, label, mutate) => serial(async () => {
    let p = await d.makePacket(mut || {});
    if (!p) return { ok: false, code: 'no session' };
    if (mutate) p = mutate(p);
    const res = await Link.deliver(gw, p, label);
    res.pkt = p;
    return res;
  });

  function ui(dev) {
    if (!state.perDevice.has(dev.id)) state.perDevice.set(dev.id, { glucose: [], rejects: [], accepted: 0, rejected: 0, lastVerdict: null, lastTrail: null, lastPkt: null, captured: null, beat: 0, history: [], trend: [] });
    return state.perDevice.get(dev.id);
  }

  /* ---------------- boot ---------------- */
  async function seedAccounts() {
    if (Auth.load().length) return;
    await Auth.create({ email: 'ananya@example.com', name: 'Ananya Rao', password: 'demo1234', role: 'patient', patientId: 'PT-1041' });
    await Auth.create({ email: 'rahul@example.com', name: 'Rahul Menon', password: 'demo1234', role: 'patient', patientId: 'PT-1077' });
    await Auth.create({ email: 'm.iyer@hospital.in', name: 'Dr. Meera Iyer', password: 'demo1234', role: 'clinician',
      reg: 'KMC-2014-38210', council: 'Karnataka Medical Council', spec: 'Cardiac electrophysiology', institution: 'City Heart Institute' });
    await Auth.create({ email: 'secops@hospital.in', name: 'Device security desk', password: 'demo1234', role: 'ops', institution: 'City Heart Institute' });
  }

  async function boot() {
    readTokens();
    await seedAccounts();
    Bridge.init();
    for (const cfg of DEVICE_LIST) {
      const d = new Device(cfg, gw);
      d.model = cfg.model; d.patient = cfg.patient; d.implanted = cfg.implanted; d.fwVer = cfg.fw;
      await d.enroll();
      devices.set(d.id, d);
      for (let i = 0; i < 40; i++) d.tick(0.25);   // warm the physiology buffer
      await d.openSession();
    }
    if (!HW_ONLY) {
      devices.get(LIVE_ID).physio.mode = 'af';    // one patient in AF, so freshness is tested on arrhythmia
      devices.get(LIVE_ID).state.rhythm = 'AF';
      document.title = '[SIMULATION] ' + document.title;
      document.body.insertAdjacentHTML('afterbegin', '<div class="sim-banner">SIMULATION MODE · simulated signals, no sensor · live console is on port 8000</div>');
    }
    if (HW_ONLY) try { gw.bench = localStorage.getItem('cc-bench') === '1'; } catch (e) {}
    state.booted = true;
    gw.on(onGatewayEvent);
    setInterval(simTick, 200);
    setInterval(liveUpdate, 450);
    requestAnimationFrame(drawLoop);
    render();
    if (HW_ONLY) Serial.watch(LIVE_ID);   // reopen an already-granted ECG board without a click
  }

  function onGatewayEvent(e) {
    const u = state.perDevice.get(e.deviceId);
    if (u && e.kind === 'bad') { u.rejects.unshift(e); if (u.rejects.length > 40) u.rejects.pop(); }
  }

  /* ---------------- telemetry loop: one packet per device per second ---------------- */
  let acc = 0;
  async function simTick() {
    const dt = 0.2;
    for (const d of devices.values()) {
      d.tick(dt);
      if (d.type === 'pump') {
        const u = ui(d);
        u.glucose.push(d.state.glucose);
        if (u.glucose.length > 240) u.glucose.shift();
      }
    }
    acc += dt;
    if (acc < 1) return;
    acc = 0;
    for (const d of devices.values()) {
      if (!d.session) continue;
      if (HW_ONLY && d.physio.source !== 'live') continue;   // no sensor, no telemetry
      const u = ui(d);
      const out = await serial(async () => {
        const pkt = await d.makePacket();
        if (!pkt) return null;
        return { pkt, res: await Link.deliver(gw, pkt) };
      });
      if (!out || !out.pkt) continue;
      const pkt = out.pkt, res = out.res;
      u.lastPkt = pkt; u.beat = Date.now();
      if (res.ok && !u.captured) u.captured = pkt;      // "the attacker's recording": a genuine accepted frame
      if (state.attackerOnline) Bridge.send({
        type: 'sniff', deviceId: pkt.deviceId, counter: pkt.counter, sid: pkt.sid,
        nonce: pkt.nonce, evidence: pkt.evidence, ct: pkt.ct.slice(0, 72), bytes: pkt.ct.length / 2,
        accepted: res.ok
      });
      u.lastTrail = res.trail; u.lastVerdict = res;
      if (res.ok) { u.accepted++; u.plain = res.plain; u.evidence = pkt.evidence; }
      else u.rejected++;
      record(d, { ts: pkt.evidence.ts, ctr: pkt.counter, ok: res.ok, stage: res.stage, code: res.code, detail: res.detail, trail: res.trail, pkt, us: res.us });
      u.trend.push({ ts: pkt.evidence.ts, hr: d.hr(), ok: res.ok, at: Date.now() });
      if (u.trend.length > 600) u.trend.shift();
    }
  }

  /* Per-device packet history: the strip annotates each second of ECG with the
     verdict of the packet that carried it, and drills are stamped where they hit. */
  function record(d, h) {
    const u = ui(d);
    if (h.drill) h.ok ? u.accepted++ : u.rejected++;   // drills count in the same tally as scheduled packets
    u.history.push(Object.assign({ at: Date.now() }, h));
    if (u.history.length > 160) u.history.shift();
  }

  /* ---------------- drawn marks ---------------- */
  const ICON = {
    check: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/></svg>',
    cross: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>',
    mark: '<svg viewBox="0 0 30 16" aria-hidden="true"><path d="M0 10.5h8l1.6-2.6 1.6 2.6h2.4l1.8-9 2.6 14 1.9-5h10.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>'
  };
  const CODE = c => (c || '').split(' ')[0];
  const stamp = (code, cls = 'solid') => `<span class="stamp ${cls}">${esc(code)}</span>`;
  const passMark = (txt = 'pass') => `<span class="stamp pass">${ICON.check.replace('<svg', '<svg width="12" height="12"')}${esc(txt)}</span>`;
  const fmtTime = d => d.toTimeString().slice(0, 8);
  const fmtMs = s => s ? Math.round(s * 1000) + ' ms' : '—';

  /* ---------------- canvas: the rhythm strip ---------------- */
  /* The canvas reads its colours from the same CSS tokens as the page, so the
     strip and the stylesheet cannot drift apart. Fallbacks are the token values. */
  let INK = '#1B1717', GRID_MIN = '#F6D2CA', GRID_MAJ = '#EBA195', PAPER = '#FFF4F0', STAMP = '#B42318', PASS = '#17663F', PEN = '#2741A8', INK3 = '#7A605B', CAUTION = '#8A5A00';
  function readTokens() {
    const cs = getComputedStyle(document.documentElement), t = (n, fb) => cs.getPropertyValue(n).trim() || fb;
    INK = t('--ink', INK); GRID_MIN = t('--grid-minor', GRID_MIN); GRID_MAJ = t('--grid-major', GRID_MAJ); PAPER = t('--paper', PAPER);
    STAMP = t('--stamp', STAMP); PASS = t('--pass', PASS); PEN = t('--pen', PEN); INK3 = t('--ink-3', INK3); CAUTION = t('--caution', CAUTION);
  }

  function fit(c) {
    const r = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
    const x = c.getContext('2d'); x.setTransform(r, 0, 0, r, 0, 0);
    return { x, w, h };
  }

  /* 25 mm/s, 10 mm/mV, the paper's own grid: 1 mm minor, 5 mm major. The
     left 12 mm carry the lead label and the 1 mV calibration pulse. Under the
     trace, each 1 s packet is printed as a caliper bracket with its verdict;
     drills land above it as stamps. */
  function drawStrip(canvas, dev) {
    const { x, w, h } = fit(canvas);
    if (!w || !h) return;
    const ph = dev.physio, u = ui(dev);
    const secs = w < 560 ? 4 : w < 900 ? 6 : 10;
    const lead = 12;
    const mm = w / (secs * 25 + lead);
    const topBand = Math.max(30, 6.5 * mm), botBand = Math.max(42, 9 * mm);
    const traceTop = topBand, traceH = h - topBand - botBand;
    const base = traceTop + traceH * 0.6;
    const x0 = lead * mm;
    const tEnd = ph.clock(), tStart = tEnd - secs;
    const X = t => x0 + (t - tStart) * 25 * mm;
    canvas._geom = { x0, mm, tStart, secs, dev: dev.id };

    x.fillStyle = PAPER; x.fillRect(0, 0, w, h);
    // grid
    x.lineWidth = 1;
    x.strokeStyle = GRID_MIN; x.beginPath();
    for (let i = 0; i * mm <= w; i++) if (i % 5) { const gx = Math.round(i * mm) + .5; x.moveTo(gx, 0); x.lineTo(gx, h); }
    for (let j = 0; j * mm <= h; j++) if (j % 5) { const gy = Math.round(j * mm) + .5; x.moveTo(0, gy); x.lineTo(w, gy); }
    x.stroke();
    x.strokeStyle = GRID_MAJ; x.beginPath();
    for (let i = 0; i * mm <= w; i += 5) { const gx = Math.round(i * mm) + .5; x.moveTo(gx, 0); x.lineTo(gx, h); }
    for (let j = 0; j * mm <= h; j += 5) { const gy = Math.round(j * mm) + .5; x.moveTo(0, gy); x.lineTo(w, gy); }
    x.stroke();

    // selection wash behind the picked second
    const sel = state.sel && state.sel.deviceId === dev.id ? u.history.find(e => e.at === state.sel.at) : null;
    if (sel && !sel.drill) { x.fillStyle = 'rgba(39,65,168,.10)'; x.fillRect(X(sel.ts - 1), 0, 25 * mm, h); }

    // lead label + calibration pulse (1 mV, 200 ms)
    x.fillStyle = INK; x.font = `700 ${Math.round(Math.max(13, 3.4 * mm))}px Archivo, Arial, sans-serif`;
    x.textBaseline = 'alphabetic'; x.fillText('I', 2 * mm, traceTop + 4.5 * mm);
    x.strokeStyle = INK; x.lineWidth = 1.6; x.lineJoin = 'round'; x.beginPath();
    x.moveTo(1.5 * mm, base); x.lineTo(4 * mm, base); x.lineTo(4 * mm, base - 10 * mm);
    x.lineTo(9 * mm, base - 10 * mm); x.lineTo(9 * mm, base); x.lineTo(lead * mm - 1, base); x.stroke();

    // trace
    const n = Math.min(ph.buf.length, Math.round(secs * ph.fs));
    const tr = ph.trace(n), off = tr.off;
    const pxs = (secs * 25 * mm) / (n - 1);
    x.save(); x.beginPath(); x.rect(x0, 2, w - x0, h - 4); x.clip();
    x.strokeStyle = ph.frozen ? CAUTION : INK; x.lineWidth = 1.7; x.beginPath();
    let pen = false, offFrom = -1;
    const segs = [];
    for (let i = 0; i < n; i++) {
      const px = x0 + i * pxs, py = base - tr[i] * 10 * mm;
      if (off[i]) { if (offFrom < 0) offFrom = i; pen = false; continue; }
      if (offFrom >= 0) { segs.push([offFrom, i]); offFrom = -1; }
      pen ? x.lineTo(px, py) : x.moveTo(px, py); pen = true;
    }
    if (offFrom >= 0) segs.push([offFrom, n]);
    x.stroke();
    // leads-off spans: a dashed baseline and a printed note
    x.setLineDash([3, 4]); x.strokeStyle = STAMP; x.lineWidth = 1.2;
    for (const [a, b] of segs) { x.beginPath(); x.moveTo(x0 + a * pxs, base); x.lineTo(x0 + (b - 1) * pxs, base); x.stroke(); }
    x.setLineDash([]);
    x.fillStyle = STAMP; x.font = `700 ${Math.round(Math.max(11, 2.6 * mm))}px "JetBrains Mono", monospace`;
    for (const [a, b] of segs) if ((b - a) * pxs > 90) x.fillText('LEADS OFF', x0 + a * pxs + 6, base - 3 * mm);
    if (HW_ONLY && ph.source !== 'live') {
      x.fillStyle = INK3; x.fillText('NO SENSOR · CONNECT ECG BOARD', x0 + 8, base - 3 * mm);
    }
    // R-peak ticks: Algorithm 1's detections, printed at the top of the trace area
    x.strokeStyle = INK; x.lineWidth = 1.2; x.beginPath();
    for (const p of ph.peaks) if (p.t >= tStart && p.t <= tEnd) { const px = Math.round(X(p.t)) + .5; x.moveTo(px, traceTop - 1); x.lineTo(px, traceTop + 2.2 * mm); }
    x.stroke();
    x.restore();

    // packet brackets (calipers) and drill stamps
    const yb = h - botBand + 3.2 * mm;
    const small = Math.round(Math.max(10, 2.2 * mm));
    x.textAlign = 'center';
    const now = Date.now();
    for (const e of u.history) {
      if (e.ts < tStart - 1 || e.ts > tEnd + 0.5) continue;
      if (e.drill) continue;
      const a = Math.max(x0 + 2, X(e.ts - 1) + 3), b = X(e.ts) - 3;
      if (b - a < 10) continue;
      const col = e.ok ? INK : STAMP;
      x.strokeStyle = col; x.lineWidth = 1.4; x.beginPath();
      x.moveTo(a, yb - 4); x.lineTo(a, yb); x.lineTo(b, yb); x.lineTo(b, yb - 4); x.stroke();
      const cx = (a + b) / 2;
      if (sel === e) {                     // the clinician's ballpoint ring around the packet being read
        x.strokeStyle = PEN; x.lineWidth = 1.8; x.beginPath();
        x.ellipse(cx, yb + small + 2, (b - a) / 2 + 4, small + 8, -0.04, 0, Math.PI * 2); x.stroke();
      }
      x.font = `500 ${small}px "JetBrains Mono", monospace`; x.fillStyle = INK3;
      if (b - a > 60) x.fillText('#' + e.ctr, cx, yb + small + 2);
      x.font = `700 ${small}px "JetBrains Mono", monospace`;
      const lbl = e.ok ? 'PASS' : CODE(e.code), ly = yb + 2 * small + 6;
      if (e.ok) { x.fillStyle = PASS; x.fillText(lbl, cx, ly); }
      else { const tw = x.measureText(lbl).width + 8; x.fillStyle = STAMP; x.fillRect(cx - tw / 2, ly - small, tw, small + 5); x.fillStyle = PAPER; x.fillText(lbl, cx, ly); }
    }
    for (const e of u.history) {
      if (!e.drill || e.ts < tStart || e.ts > tEnd + 0.5) continue;
      const px = Math.max(x0 + 40, Math.min(w - 40, X(e.ts)));
      x.strokeStyle = e.ok ? CAUTION : STAMP; x.lineWidth = 1.4; x.setLineDash([4, 3]);
      x.beginPath(); x.moveTo(px, topBand - 4); x.lineTo(px, h - botBand); x.stroke(); x.setLineDash([]);
      const age = (now - e.at) / 220, k = reduced() ? 1 : Math.min(1, age);
      const sc = 1 + (1 - k) * 0.35;
      const lbl = e.ok ? 'ACCEPTED' : CODE(e.code) + ' ' + (e.stage || '');
      x.save(); x.translate(px, topBand / 2 + 2); x.scale(sc, sc); x.rotate((1 - k) * -0.07 - 0.02);
      x.globalAlpha = k;
      x.font = `700 ${Math.round(small * 1.15)}px "JetBrains Mono", monospace`;
      const tw = x.measureText(lbl).width + 14, th = small * 1.15 + 8;
      x.fillStyle = e.ok ? CAUTION : STAMP; x.fillRect(-tw / 2, -th / 2, tw, th);
      x.fillStyle = PAPER; x.textBaseline = 'middle'; x.fillText(lbl, 0, 1); x.textBaseline = 'alphabetic';
      x.restore();
    }
    x.textAlign = 'left';
  }

  function drawCgm(canvas, dev) {
    const { x, w, h } = fit(canvas);
    const g = ui(dev).glucose;
    x.fillStyle = PAPER; x.fillRect(0, 0, w, h);
    const lo = 70, hi = 180, min = 40, max = 320;
    const Y = v => h - ((v - min) / (max - min)) * h;
    x.fillStyle = 'rgba(23,102,63,.08)'; x.fillRect(0, Y(hi), w, Y(lo) - Y(hi));
    x.strokeStyle = GRID_MAJ; x.lineWidth = 1;
    [lo, hi, 250].forEach(v => { x.beginPath(); x.moveTo(0, Math.round(Y(v)) + .5); x.lineTo(w, Math.round(Y(v)) + .5); x.stroke(); });
    x.fillStyle = INK3; x.font = '11px "JetBrains Mono", monospace';
    [lo, hi, 250].forEach(v => x.fillText(v, 4, Y(v) - 3));
    if (g.length < 2) return;
    x.strokeStyle = INK; x.lineWidth = 1.8; x.beginPath();
    g.forEach((v, i) => { const px = (i / (g.length - 1)) * w; i ? x.lineTo(px, Y(v)) : x.moveTo(px, Y(v)); });
    x.stroke();
  }

  function drawLoop() {
    const s = $('strip');
    if (s) { const d = devices.get(s.dataset.dev); if (d) drawStrip(s, d); }
    const c = $('cgm');
    if (c) { const d = devices.get(c.dataset.dev); if (d) drawCgm(c, d); }
    requestAnimationFrame(drawLoop);
  }

  /* ---------------- printed blocks ---------------- */
  function verdictOf(d) {
    const u = ui(d);
    const sel = state.sel && state.sel.deviceId === d.id ? u.history.find(e => e.at === state.sel.at) : null;
    if (sel) return { sel: true, ok: sel.ok, stage: sel.stage, code: sel.code, detail: sel.detail, trail: sel.trail, ctr: sel.ctr, label: sel.label, drill: sel.drill, pkt: sel.pkt };
    const v = u.lastVerdict;
    const last = u.history.length ? u.history[u.history.length - 1] : null;
    return v ? { ok: v.ok, stage: v.stage, code: v.code, detail: v.detail, trail: u.lastTrail, ctr: last && last.ctr, label: last && last.label, drill: last && last.drill } : null;
  }

  function statementFor(d) {
    const ph = d.physio, v = verdictOf(d);
    const how = v && v.trail && v.trail.some(t => t.note === 'bench') ? 'G6 on the wrist bench rule' : 'G1–G9 pass';
    if (HW_ONLY && ph.source !== 'live') return ['idle', '** No sensor · connect the ECG board **'];
    if (v && v.sel) return v.ok ? ['ok', `** Packet ${v.ctr} accepted · ${how} **`]
      : ['bad', `** ${v.drill ? 'Drill' : 'Packet ' + (v.ctr || '')} refused at ${v.stage} · ${v.code} **`];
    if (ph.source === 'live' && ph.leadsOff) return ['bad', '** Leads off · check electrodes **'];
    if (!v) return ['idle', '** Waiting for the first packet **'];
    if (v.ok) return ['ok', `** Packet ${v.ctr || ''} accepted · ${how} **`];
    return ['bad', `** ${v.drill ? 'Drill' : 'Packet ' + (v.ctr || '')} refused at ${v.stage} · ${v.code} **`];
  }

  function printHead(d, opts = {}) {
    const u = ui(d), p = patientOf(d.patient) || {}, ph = d.physio;
    const ev = ph.evidence(), bpm = d.hr();
    const live = ph.source === 'live';
    const src = live ? `AD8232 live · ${state.serial.via === 'bridge' ? 'bridge' : 'USB'} · ${state.serial.rate}/s`
      : (HW_ONLY ? 'awaiting sensor' : 'simulated source');
    const [cls, line] = statementFor(d);
    const us = gw.metrics.aeadUs, med = us.length ? us.slice().sort((a, b) => a - b)[us.length >> 1] : 0;
    const v = verdictOf(d);
    const tally = opts.plain ? '' : `<div class="tally"><span><b>${u.accepted}</b>accepted</span><span class="${u.rejected ? 'bad-ink' : ''}"><b>${u.rejected}</b>refused</span></div>`;
    const sub = opts.plain
      ? `Checked about once a second. ${u.accepted} readings accepted today.`
      : `verify <b>${med} µs</b> · chain <b>${gw.ledger.rows.length}</b> rows · root <span class="num">${gw.ledger.root.slice(0, 10)}</span>`
        + (v && v.detail && !v.ok ? `<br>${esc(v.detail)}` : '')
        + (v && v.sel ? `<br><button class="linkbtn" data-unsel="1">Back to the live packet</button>` : '');
    return `<div class="printhead">
      <div class="ph-id">
        <div class="name">${esc(p.name || '—')}</div>
        <div class="row"><span>Patient</span><span>${esc(p.id || '')} · ${esc(p.mrn || '')} · ${p.age || ''}${p.sex || ''}</span></div>
        <div class="row"><span>Device</span><span><span class="num">${d.id}</span> · ${esc(TYPE_NAME[d.type])}</span></div>
        <div class="row"><span>Session</span><span class="num">${d.session ? hex(d.session.sid) + ' · key ' + d.session.keyId : '—'}</span></div>
        <div class="row"><span>Source</span><span>${esc(src)}</span></div>
      </div>
      <div>
        <div class="rate"><div><div class="k">${opts.plain ? 'Heart rate <span class="dim">· last 8 s</span>' : 'Vent. rate <span class="dim">· median R-R, 8 s</span>'}</div><div class="bpm">${bpm || '—'}<small>BPM</small></div></div></div>
        <div class="meas${opts.plain ? ' hide' : ''}" title="Freshness record e, last 8 s">
          <span><span class="lbl">k</span><b>${ev.beats} beats</b></span>
          <span><span class="lbl">µ</span><b>${fmtMs(ev.meanRR)}</b></span>
          <span><span class="lbl">σ</span><b>${ev.beats > 2 ? Math.round(ev.sdRR * 1000) + ' ms' : '—'}</b></span>
          <span><span class="lbl">w</span><b>${ev.width ? ev.width + ' ms' : '—'}</b></span>
          <span><span class="lbl">θ</span><b>${ev.amp} mV</b></span>
          <span><span class="lbl">s′</span><b class="${ev.score >= FRESH.tau ? 'ok-ink' : 'bad-ink'}">${ev.score}</b> <span class="dim">τ 0.60 · q ${ev.quality}</span></span>
        </div>
      </div>
      <div><div class="statement ${cls}">${esc(line)}</div>${tally}<div class="sub">${sub}</div></div>
    </div>`;
  }

  function stripBlock(d, cls = '') {
    const live = d.physio.source === 'live';
    return `<div class="strip ${cls}"><canvas id="strip" data-dev="${d.id}" aria-label="Lead I rhythm strip for ${d.id}" role="img"></canvas>
      <div class="cap"><span><b>Lead I</b> · 25 mm/s · 10 mm/mV · ${live ? 'AD8232 live, 250 Hz' : HW_ONLY ? 'awaiting AD8232' : 'simulated'}</span>
      <span>Ticks = detected beats · brackets = one packet each · click a bracket to inspect it</span></div></div>`;
  }

  /* G1–G9 as interval marks under the strip. */
  function gateRow(v, d) {
    const trail = v && v.trail, failStage = v && !v.ok ? v.stage : null;
    const hits = {};                       // drill refusals in the last 90 s, on the gate that owned them
    if (d) for (const e of ui(d).history) if (e.drill && !e.ok && e.stage && Date.now() - e.at < 90000) (hits[e.stage] = hits[e.stage] || []).push(CODE(e.code));
    const passed = new Set((trail || []).map(t => t.stage));
    const benchAt = new Set((trail || []).filter(t => t.note === 'bench').map(t => t.stage));
    const failIdx = failStage ? STAGES.findIndex(s => s[0] === failStage) : -1;
    return `<div class="gates" role="list">` + STAGES.map(([code, label, err], i) => {
      let cls, verd;
      if (!v) { cls = 'skip'; verd = 'waiting'; }
      else if (failStage === code) { cls = 'fail'; verd = `${ICON.cross}${esc(CODE(err))} refused`; }
      else if (trail ? passed.has(code) : (failIdx < 0 || i < failIdx)) { cls = 'pass'; verd = `${ICON.check}pass`; }
      else if (failIdx >= 0 && i > failIdx) { cls = 'skip'; verd = 'not reached'; }
      else { cls = 'pass'; verd = `${ICON.check}pass`; }
      const h = hits[code];
      if (cls === 'pass' && benchAt.has(code)) { cls = 'pass bench'; verd = `${ICON.check}bench pass`; }
      if (h && cls === 'pass') verd = `${ICON.check}telemetry pass`;
      return `<div class="gate ${cls}${h ? ' hit' : ''}" role="listitem"><span class="code">${code}</span><span class="label">${esc(label)}</span>${h ? `<span class="drillhit">${stamp(h[h.length - 1] + (h.length > 1 ? ' ×' + h.length : ''), 'solid')}<span>drill refused</span></span>` : ''}<span class="verdict">${verd}</span></div>`;
    }).join('') + `</div>`;
  }

  /* The paper's revised freshness score, shown with its inputs. */
  function formulaBlock(d) {
    const ev = d.physio.evidence(), f = freshnessScore(ev);
    const low = g => g < 1 ? 'factor-low' : '';
    const lowQ = f.q2 === 0 ? 'factor-low' : '';
    const ok = f.s >= FRESH.tau && ev.age <= FRESH.aMax;
    return `<div class="formula">
      <div class="eq"><span>s′ = g<sub>k</sub> · g<sub>rr</sub> · g<sub>a</sub> · g<sub>q′</sub> · g<sub>w</sub> =</span>
        <span class="${low(f.gk)}">${f.gk}</span><span class="x">×</span><span class="${low(f.grr)}">${f.grr}</span><span class="x">×</span>
        <span class="${low(f.ga)}">${f.ga}</span><span class="x">×</span><span class="${lowQ}">${f.gq}</span><span class="x">×</span>
        <span class="${low(f.gw)}">${f.gw}</span><span class="x">=</span><b class="${ok ? 'ok-ink' : 'bad-ink'}">${f.s}</b>
        ${ok ? passMark('live') : stamp('below τ', '')}</div>
      <div class="scrollx"><table><thead><tr><th>Factor</th><th>Measured</th><th>Value</th><th>Rule (paper eq. 4–7)</th></tr></thead><tbody>
        <tr><td>g<sub>k</sub> beats</td><td>k = ${ev.beats} in 8 s</td><td class="${low(f.gk)}">${f.gk}</td><td>1 if k ≥ 4, else 0.15</td></tr>
        <tr><td>g<sub>rr</sub> rhythm</td><td>µ = ${ev.meanRR} s</td><td class="${low(f.grr)}">${f.grr}</td><td>1 if 0.3 ≤ µ ≤ 2 s, else 0.1</td></tr>
        <tr><td>g<sub>a</sub> recency</td><td>a = ${ev.age} s</td><td class="${low(f.ga)}">${f.ga}</td><td>1 if a &lt; 2 s · 0.6 if &lt; 4 s · else 0.1</td></tr>
        <tr><td>g<sub>q′</sub> contact</td><td>q = ${ev.quality}, θ = ${ev.amp} mV</td><td class="${lowQ}">${f.gq}</td><td>0.5 + 0.5q′; q′ = 0 if θ &lt; 0.1 mV</td></tr>
        <tr><td>g<sub>w</sub> QRS width</td><td>w = ${ev.width} ms</td><td class="${low(f.gw)}">${f.gw}</td><td>1 if w ≥ 12 ms, else 0.1</td></tr>
      </tbody></table></div>
      <p class="note" style="margin-top:8px">G6 passes when s′ ≥ 0.60 and the newest beat is under 4 s old.</p>
    </div>`;
  }

  /* Electrode check: names the wire or pad at fault. */
  function contactBlock(d) {
    const ph = d.physio;
    if (ph.source !== 'live') {
      return `<p class="note">${HW_ONLY ? 'No board connected.' : 'Simulated device.'} Wiring (unplug USB first):</p>
      <div class="scrollx"><table style="margin-top:8px"><thead><tr><th>AD8232</th><th>ESP32</th><th>Why</th></tr></thead><tbody>
        <tr><td>GND</td><td>GND</td><td>ground return; without it nothing reads</td></tr>
        <tr><td>3.3V</td><td>GPIO25, or 3V3 (never 5V / VIN)</td><td>supply; GPIO25 switches itself off on a short</td></tr>
        <tr><td>OUTPUT</td><td>GPIO34</td><td>the ECG, ADC1 channel 6</td></tr>
        <tr><td>LO−</td><td>GPIO33</td><td>RA (red) lead-off flag</td></tr>
        <tr><td>LO+</td><td>GPIO32</td><td>LA (yellow) lead-off flag</td></tr>
        <tr><td>SDN</td><td>unconnected</td><td>module stays enabled</td></tr>
      </tbody></table></div>
      <p class="note" style="margin-top:8px">If the board resets when a wire goes in, 3.3V is touching GND. Pads: RA right, LA left, RL lower right.</p>`;
    }
    const c = ph.contact(), [vc, vt, vd] = c.verdict;
    const pct = v => v == null ? '—' : v + '%';
    const leadRow = (name, wire, v) => c.leadNote ? `<div class="lead"><div class="k">${name} · ${wire}</div>
      <div class="v dim">${c.leadNote}</div><div class="bar"><i style="--v:0"></i></div></div>` : `<div class="lead"><div class="k">${name} · ${wire}</div>
      <div class="v ${v != null && v >= 50 ? 'bad-ink' : ''}">${v == null ? (ph.leadsOff ? 'off' : 'on') : (v >= 50 ? 'off ' : 'on ') + `<small class="dim">${pct(100 - v)} contact</small>`}</div>
      <div class="bar ${v != null && v >= 50 ? 'bad' : ''}"><i style="--v:${(v == null ? (ph.leadsOff ? 0 : 100) : 100 - v) / 100}"></i></div></div>`;
    const rs = c.adc;
    return `<div class="contact">
      <div class="verdict-line"><h3 class="${vc}">${esc(vt)}</h3><p class="note">${esc(vd)}</p></div>
    </div>
    <div class="leads">
      ${leadRow('LO+', 'LA / GPIO32', c.lop)}
      ${leadRow('LO−', 'RA / GPIO33', c.lon)}
    </div>
    <dl class="kv" style="margin-top:8px">
      <dt>ADC, last second</dt><dd>${!rs ? '—' : !rs.on ? (ph.status ? `no on-contact samples · raw ${ph.status.min}–${ph.status.max} (mean ${ph.status.mean})` : 'no on-contact samples: every sample is flagged leads-off') : `${rs.min}–${rs.max} counts · mean ${rs.mean} · ${Math.round(rs.on * 100)}% on contact${rs.sat > 0.02 ? ' · <span class="bad-ink">clipping ' + Math.round(rs.sat * 100) + '%</span>' : ''}`}</dd>
      <dt>QRS amplitude θ</dt><dd>${c.ampMv} mV ${c.ampMv < FRESH.thetaMin ? '<span class="bad-ink">under 0.1 mV floor</span>' : ''}</dd>
      <dt>Signal RMS</dt><dd>${c.noiseMv} mV</dd>
      <dt>Polarity</dt><dd>${c.polarity < 0 ? '<span class="warn-ink">inverted, auto-corrected</span> (RA and LA swapped)' : 'normal'}</dd>
      <dt>Contact quality q</dt><dd>${c.q} over 8 s</dd>
      <dt>Firmware</dt><dd>${esc(state.serial.banner || (c.lop != null ? `CardioChain ECG ${ph.status.pwr ? 'v3' : 'v2'} (status lines arriving; the banner prints only at boot)` : 'banner not seen'))}${c.lop == null ? ' · per-lead detail needs firmware v2' : ''}</dd>
    </dl>`;
  }

  function packetBlock(d) {
    const u = ui(d), v = verdictOf(d);
    const p = (v && v.sel && v.pkt) || u.lastPkt;
    if (!p) return `<p class="note">No packet yet. ${HW_ONLY ? 'Telemetry starts once the ECG board is connected.' : ''}</p>`;
    const bytes = JSON.stringify(p).length;
    return `<dl class="kv">
      <dt>device_id</dt><dd class="num">${p.deviceId}</dd>
      <dt>session_id</dt><dd class="num">${p.sid}</dd>
      <dt>counter</dt><dd class="num">${p.counter}</dd>
      <dt>nonce = sid ‖ ctr</dt><dd class="num">${p.nonce}</dd>
      <dt>evidence e (AD)</dt><dd class="num">${esc(canon(p.evidence))}</dd>
      <dt>ciphertext</dt><dd class="num">${p.ct.slice(0, 88)}…</dd>
      <dt>tag, 16 B</dt><dd class="num">${p.ct.slice(-32)}</dd>
      <dt>frame size</dt><dd>${bytes} B as JSON <span class="dim">(paper: 361 B JSON, 89 B packed)</span></dd>
    </dl>`;
  }

  function sessionBlock(d) {
    const u = ui(d);
    return `<dl class="kv">
      <dt>Cipher suite</dt><dd>ECDHE-P256 → HKDF-SHA256 → AES-GCM-128</dd>
      <dt>Session key id</dt><dd class="num">${d.session ? d.session.keyId : '—'}</dd>
      <dt>Session id</dt><dd class="num">${d.session ? hex(d.session.sid) : '—'}</dd>
      <dt>Packet counter</dt><dd class="num">${d.counter.toString()}</dd>
      <dt>Credential fp</dt><dd class="num">${d.fingerprint.match(/..../g).join('-').toUpperCase()}</dd>
      <dt>Enrollment nonce r</dt><dd class="num">${hex(d.enrollNonce).slice(0, 24)}…</dd>
      <dt>Firmware</dt><dd>v${d.fwVer} · <span class="num">${d.fwHash}</span></dd>
      <dt>Accepted / refused</dt><dd>${u.accepted} / ${u.rejected}</dd>
    </dl>`;
  }

  function vitalsBlock(d) {
    const u = ui(d), p = u.plain || d.payload();
    const row = (k, v, unit, cls) => `<tr><td>${k}</td><td class="${cls || ''}"><b>${esc(v)}</b> ${unit ? `<span class="dim">${unit}</span>` : ''}</td></tr>`;
    let rows;
    if (d.type === 'pacemaker') rows = row('Heart rate', p.hr || '—', 'bpm') + row('Pacing mode', p.mode) + row('Base rate', p.baseRate, 'bpm')
      + row('Ventricular pacing', p.pacedV, '%') + row('Lead impedance', p.leadZ, 'Ω', (p.leadZ < 300 || p.leadZ > 1200) ? 'warn-ink' : '')
      + row('Battery', p.batt, 'V', p.batt < 2.6 ? 'warn-ink' : '') + row('Therapy', p.therapy);
    else if (d.type === 'pump') rows = row('Glucose', p.glucose, 'mg/dL', p.glucose < 70 || p.glucose > 250 ? 'bad-ink' : p.glucose > 180 ? 'warn-ink' : '')
      + row('Trend', (p.trend > 0 ? '+' : '') + p.trend, 'mg/dL/min') + row('Insulin on board', p.iob, 'U') + row('Basal rate', p.basal, 'U/hr')
      + row('Reservoir', p.reservoir, 'U', p.reservoir < 40 ? 'warn-ink' : '') + row('Heart rate', p.hr || '—', 'bpm')
      + row('Alarms', p.alarms && p.alarms.length ? p.alarms.join(', ') : 'none', '', p.alarms && p.alarms.length ? 'bad-ink' : '');
    else rows = row('Heart rate', p.hr || '—', 'bpm') + row(HW_ONLY ? 'RR regularity' : 'Rhythm', p.rhythm, '', p.rhythm === 'AF' || p.rhythm === 'IRREGULAR' ? 'warn-ink' : '')
      + (HW_ONLY ? '' : row('AF burden', p.afBurden, '%', p.afBurden > 20 ? 'warn-ink' : ''))
      + row('HRV (SDNN)', p.hrv, 'ms') + (HW_ONLY ? '' : row('Episodes stored', p.episodes));
    return `<table><tbody>${rows}</tbody></table>`;
  }

  function rejectTable(u, n = 8) {
    if (!u.rejects.length) return `<p class="note">No refused traffic for this device in this session.</p>`;
    return `<table><tbody>${u.rejects.slice(0, n).map(r => `<tr>
      <td class="num" style="width:84px">${fmtTime(r.t)}</td><td style="width:72px">${stamp(CODE(r.code))}</td>
      <td>${esc(r.msg.replace(/^REJECT \S+ \S+ \S+ — /, '').replace(/^REJECT \S+ \S+ — /, ''))}</td></tr>`).join('')}</tbody></table>`;
  }

  function logBlock() {
    return gw.events.slice(0, 60).map(e =>
      `<div><span class="t">${fmtTime(e.t)}</span> <span class="${e.kind}">${esc(e.msg)}</span></div>`).join('') || '<div class="t">No gateway events yet.</div>';
  }

  /* ---------------- sign in and sign up ---------------- */
  function field(id, label, type, val, ph) {
    return `<label class="field"><span>${label}</span><input id="${id}" type="${type}" value="${val ? esc(val) : ''}" placeholder="${ph || ''}" autocomplete="off"></label>`;
  }

  function viewAuth() {
    const a = state.auth, d = a.draft;
    const msg = (a.error ? `<div class="formerr" role="alert">${esc(a.error)}</div>` : '') + (a.notice ? `<div class="formok">${esc(a.notice)}</div>` : '');
    let form;
    if (a.tab === 'signin') {
      form = `${msg}
        ${field('si-email', 'Email', 'email', d.email, 'you@example.com')}
        ${field('si-pw', 'Password', 'password', '', '')}
        <button class="btn primary wide" id="do-signin">Sign in</button>`;
    } else if (a.role === 'patient') {
      form = `${msg}
        ${field('sp-name', 'Full name', 'text', d.name, 'As printed on your clinic card')}
        ${field('sp-email', 'Email', 'email', d.email, '')}
        ${field('sp-pw', 'Password', 'password', '', 'At least 8 characters')}
        ${field('sp-mrn', 'Medical record number', 'text', d.mrn, 'MRN 41-0993')}
        <button class="btn primary wide" id="do-signup-patient">Create patient account</button>
        <p class="note" style="margin-top:12px">Your name must match the record number on your clinic card.</p>`;
    } else if (a.step === 1) {
      form = `${msg}
        ${field('sd-name', 'Full name', 'text', d.name, 'Dr. Meera Iyer')}
        ${field('sd-email', 'Hospital email', 'email', d.email, 'name@hospital.in')}
        ${field('sd-pw', 'Password', 'password', '', 'At least 8 characters')}
        ${field('sd-reg', 'Medical council registration', 'text', d.reg, 'KMC-2014-38210')}
        ${field('sd-inst', 'Institution', 'text', d.institution, 'City Heart Institute')}
        <button class="btn primary wide" id="do-doc-step1">Verify and continue</button>
        <p class="note" style="margin-top:12px">Needs a hospital email and a council registration number in your name.</p>`;
    } else {
      form = `${msg}
        <div class="inbox"><header>Hospital mail · ${esc(d.email)}</header>
          <p><b>CardioChain device clinic</b>: your verification code is <span class="code6">${a.code}</span></p>
          <p class="note">Shown here for the demo; normally it only goes to the mailbox.</p></div>
        ${field('sd-code', 'Verification code', 'text', '', '6 digits')}
        <div class="actions"><button class="btn primary" id="do-doc-verify">Complete registration</button>
        <button class="btn" id="do-doc-back">Back</button></div>`;
    }
    const tabs = `<div class="tabs" role="tablist">
      <button data-authtab="signin" class="${a.tab === 'signin' ? 'on' : ''}" role="tab" aria-selected="${a.tab === 'signin'}">Sign in</button>
      <button data-authtab="signup" class="${a.tab === 'signup' ? 'on' : ''}" role="tab" aria-selected="${a.tab === 'signup'}">Create account</button></div>`;
    const seg = a.tab === 'signup' ? `<div class="seg">
      <button data-signrole="patient" class="${a.role === 'patient' ? 'on' : ''}">Patient</button>
      <button data-signrole="clinician" class="${a.role === 'clinician' ? 'on' : ''}">Clinician</button></div>` : '';
    const d0 = devices.get(LIVE_ID);
    return `<div class="signin">
      <div class="print">
        <div class="brand" style="border:0;padding:0;margin:0 0 28px">${ICON.mark}<b>CardioChain</b></div>
        <h1>Every heartbeat, checked at nine gates before a clinician sees it.</h1>
        <p class="lede">Each reading is verified, encrypted, checked for a live heartbeat and logged. ${HW_ONLY ? 'The ECG below is live from the AD8232.' : 'This copy uses simulated signals.'}</p>
        ${d0 ? stripBlock(d0, 'short') : ''}
        <div class="meas four" style="margin-top:14px" id="boot-meas"></div>
        <p class="foot">Capstone prototype, BMS College of Engineering. Not a medical device.</p>
      </div>
      <div class="form">${tabs}${seg}${form}
        <div class="region">
          <header><h2>Demo accounts</h2></header>
          <table class="creds"><thead><tr><th>Role</th><th>Email</th><th>Password</th></tr></thead><tbody>
            <tr><td>Security desk</td><td class="num">secops@hospital.in</td><td class="num">demo1234</td></tr>
            <tr><td>Clinician</td><td class="num">m.iyer@hospital.in</td><td class="num">demo1234</td></tr>
            <tr><td>Patient</td><td class="num">ananya@example.com</td><td class="num">demo1234</td></tr>
          </tbody></table>
          <p class="note" style="margin-top:8px">To sign up: patient Fatima Sheikh, <span class="num">MRN 41-1518</span>; clinician Samuel Fernandes, <span class="num">KMC-2017-44902</span>.</p>
        </div>
      </div>
    </div>`;
  }

  function readDraft(map) {
    const d = {};
    for (const k in map) { const el = $(map[k]); d[k] = el ? el.value.trim() : ''; }
    return d;
  }

  function signedIn(acc) {
    state.account = acc; state.role = acc.role; state.sel = null;
    state.auth = { tab: 'signin', role: 'patient', step: 1, draft: {}, code: null, error: '', notice: '' };
    if (acc.role === 'patient') {
      state.patientId = acc.patientId;
      const ds = devicesOf(acc.patientId);
      state.device = ds.length ? ds[0].id : null;
      go('p-list');
    } else if (acc.role === 'clinician') {
      const d0 = allDevices()[0];
      state.device = d0 ? d0.id : null;
      go('d-list');
    } else {
      const d0 = allDevices()[0];
      state.device = d0 ? d0.id : null;
      go('o-live');
    }
    toast('ok', 'Signed in', `${acc.name} · ${acc.role === 'ops' ? 'security desk' : acc.role}`);
  }

  async function doSignIn() {
    const d = readDraft({ email: 'si-email', pw: 'si-pw' });
    state.auth.draft = { email: d.email };
    const btn = $('do-signin'); if (btn) { btn.classList.add('busy'); btn.textContent = 'Checking…'; }
    const res = await Auth.signIn(d.email, d.pw);
    if (!res.ok) { state.auth.error = res.why; state.auth.notice = ''; return render(); }
    signedIn(res.account);
  }

  async function doSignUpPatient() {
    const d = readDraft({ name: 'sp-name', email: 'sp-email', pw: 'sp-pw', mrn: 'sp-mrn' });
    state.auth.draft = { name: d.name, email: d.email, mrn: d.mrn };
    const fail = w => { state.auth.error = w; state.auth.notice = ''; render(); };
    if (!d.name || !d.email.includes('@')) return fail('Enter your full name and a valid email address.');
    if (d.pw.length < 8) return fail('Choose a password of at least 8 characters.');
    if (Auth.find(d.email)) return fail('An account already exists for that email address.');
    const surname = d.name.split(/\s+/).pop().toLowerCase();
    const rec = PATIENTS.find(p => p.mrn.toLowerCase().replace(/\s+/g, '') === d.mrn.toLowerCase().replace(/\s+/g, ''));
    if (!rec) return fail('No clinic record matches that number. Check the card your clinic gave you.');
    if (!rec.name.toLowerCase().includes(surname)) return fail('That record number is registered to a different name.');
    if (Auth.load().some(a => a.patientId === rec.id)) return fail('That record already has an account. Sign in instead.');
    const acc = await Auth.create({ email: d.email, name: d.name, password: d.pw, role: 'patient', patientId: rec.id });
    signedIn(acc);
  }

  function doDoctorStep1() {
    const d = readDraft({ name: 'sd-name', email: 'sd-email', pw: 'sd-pw', reg: 'sd-reg', institution: 'sd-inst' });
    state.auth.draft = Object.assign({}, d, { pw: '' });
    const fail = w => { state.auth.error = w; state.auth.notice = ''; render(); };
    if (!d.name || !d.institution) return fail('Enter your full name and institution.');
    if (d.pw.length < 8) return fail('Choose a password of at least 8 characters.');
    if (Auth.find(d.email)) return fail('An account already exists for that email address.');
    const dom = Auth.checkDomain(d.email); if (!dom.ok) return fail(dom.why);
    const reg = Auth.checkRegister(d.reg, d.name); if (!reg.ok) return fail(reg.why);
    state.auth.draft = Object.assign({}, d, { council: reg.record.council, spec: reg.record.spec });
    state.auth.step = 2;
    state.auth.code = Auth.newCode();
    state.auth.error = '';
    state.auth.notice = `${reg.record.reg} confirmed with the ${reg.record.council}. A code has been sent to ${d.email}.`;
    render();
  }

  async function doDoctorVerify() {
    const entered = ($('sd-code') || {}).value || '';
    const d = state.auth.draft;
    if (entered.trim() !== state.auth.code) {
      state.auth.error = 'That code does not match the one sent to your hospital address.'; state.auth.notice = '';
      return render();
    }
    const acc = await Auth.create({
      email: d.email, name: d.name, password: d.pw, role: 'clinician',
      reg: d.reg, council: d.council, spec: d.spec, institution: d.institution
    });
    signedIn(acc);
  }

  /* ---------------- top bar ---------------- */
  function navFor(role) {
    return role === 'patient'
      ? [['p-list', 'My devices'], ['p-safety', 'How you are protected']]
      : role === 'clinician'
        ? [['d-list', 'Patients'], ['d-devices', 'Device register'], ['d-security', 'Security review'], ['d-audit', 'Audit trail']]
        : HW_ONLY ? [['o-live', 'Live pipeline'], ['o-ledger', 'Audit chain']]      // live attacks come from the separate attacker site
          : [['o-live', 'Live pipeline'], ['o-attacks', 'Attack drills'], ['o-ledger', 'Audit chain']];
  }
  const NAV_OWNER = { 'p-device': 'p-list', 'd-patient': 'd-list', 'd-device': 'd-list' };

  function topbar(role) {
    const acc = state.account || {};
    const roleLabel = role === 'patient' ? 'Patient' : role === 'clinician' ? (acc.spec || 'Clinician') : (acc.institution || 'Hospital security');
    const cur = NAV_OWNER[state.view] || state.view;
    return `<header class="topbar">
      <div class="brand">${ICON.mark}<b>CardioChain</b></div>
      <nav aria-label="Sections">${navFor(role).map(([v, l]) => `<button data-nav="${v}" aria-current="${cur === v ? 'true' : 'false'}">${l}</button>`).join('')}</nav>
      <div class="right">
        ${role === 'patient' ? '' : '<div class="ecgctl" id="ecgctl"></div>'}
        <div class="who"><b>${esc(acc.name || '')}</b>${esc(roleLabel)}</div>
        <button class="btn small" id="sign-out">Sign out</button>
      </div></header>
      ${HW_ONLY && gw.bench ? '<div class="sim-banner">WRIST BENCH TEST ON · heartbeat shape not checked · turn off on Live pipeline</div>' : ''}
      <div id="alert-strip" class="alert-strip" aria-live="polite"><div><div class="in"></div></div></div>`;
  }

  function ecgCtl() {
    const el = $('ecgctl'); if (!el) return;
    const ss = state.serial;
    if (!ss.connected) {
      const usb = Serial.supported();
      el.innerHTML = `<span class="state"><i></i>${HW_ONLY ? 'No sensor' : 'Simulated'}</span>
        ${usb ? '<button class="btn small primary" id="ecg-connect">Connect ECG board</button>' : ''}
        ${Serial.bridgeOk ? `<button class="btn small ${usb ? '' : 'primary'}" id="ecg-bridge">${usb ? 'Use bridge' : 'Connect via bridge'}</button>` : ''}
        ${!usb && !Serial.bridgeOk ? '<span class="meta">open in Chrome for Web Serial</span>' : ''}`;
      return;
    }
    const d = devices.get(state.liveDeviceId);
    const off = d && d.physio.leadsOff;
    const bpm = d ? d.hr() : 0;
    el.innerHTML = `<span class="state ${off ? 'off' : 'on'}"><i></i>${off ? 'Leads off' : bpm ? bpm + ' bpm' : 'Acquiring'}</span>
      <span class="meta">${ss.via === 'bridge' ? 'bridge' : 'USB'} · ${ss.rate}/s</span>
      <button class="btn small" id="ecg-disconnect">Disconnect</button>`;
  }

  /* ---- patient ---- */
  function viewPatientList() {
    const p = patientOf(state.patientId);
    const list = devicesOf(p.id);
    const first = p.name.split(' ')[0];
    if (!list.length) return `<div class="sheet">
      <div class="pagehead"><div><h1>Hello, ${esc(first)}</h1><p>No device is registered to you yet.</p></div></div>
      <div class="region"><p class="note">Your clinician adds devices during a clinic visit.</p></div></div>`;
    return `<div class="sheet">
      <div class="pagehead"><div><h1>Hello, ${esc(first)}</h1>
        <p>Your devices, live. Tap one for details.</p></div></div>
      <div class="rows" id="live-devrows">${patientRows()}</div></div>`;
  }
  function patientRows() {
    return devicesOf(state.patientId).map(d => {
      const u = ui(d), attn = u.rejects.length > 0, pl = u.plain || d.payload();
      const line = d.type === 'pacemaker' ? `Pacing normally · ${pl.hr || '—'} bpm`
        : d.type === 'pump' ? `Glucose ${pl.glucose} mg/dL · ${pl.iob} U on board`
          : `Monitoring your heart · ${d.hr() || '—'} bpm`;
      return `<button class="rowlink" data-device="${d.id}">
        <div><h3>${esc(TYPE_NAME[d.type])}</h3><p>${esc(line)} · in place since ${d.implanted}</p></div>
        <div>${attn ? stamp(`${u.rejects.length} blocked`, 'warn') : passMark('working normally')}</div></button>`;
    }).join('');
  }

  function viewPatientDevice() {
    const d = devices.get(state.device);
    return `<div class="sheet">
      <div class="crumbs"><button data-nav="p-list">My devices</button> › ${esc(TYPE_NAME[d.type])}</div>
      <div id="ph">${printHead(d, { plain: true })}</div>
      ${stripBlock(d)}
      ${d.type === 'pump' ? `<div class="region"><header><h2>Continuous glucose · last 4 minutes</h2><p>Target band 70–180 mg/dL shaded</p></header><div class="strip"><canvas id="cgm" data-dev="${d.id}" style="height:120px"></canvas></div></div>` : ''}
      <div id="live-banner" class="region"></div>
      <div class="cols">
        <div class="region"><header><h2>Right now</h2></header><div id="live-readouts"></div></div>
        <div>
          <div class="region"><header><h2>Your device is verified</h2></header><div id="live-patient-trust"></div></div>
          <div class="region"><header><h2>Blocked messages</h2></header><div id="live-patient-rejects"></div></div>
        </div></div></div>`;
  }

  function viewPatientSafety() {
    return `<div class="sheet"><div class="pagehead"><div><h1>How you are protected</h1>
      <p>Four checks on every reading. A blocked reading never changes your treatment.</p></div></div>
      <div class="region flush">
      <table><tbody>
        <tr><td style="width:30%"><b>Is this really my device?</b></td><td>Only your device holds the code that signs its messages.</td></tr>
        <tr><td><b>Is this reading from right now?</b></td><td>Old recordings played back are refused.</td></tr>
        <tr><td><b>Has anyone read or changed it?</b></td><td>Readings are encrypted; any change gets them thrown away.</td></tr>
        <tr><td><b>Can the record be edited later?</b></td><td>Every entry is sealed to the one before, so edits show up.</td></tr>
      </tbody></table></div></div>`;
  }

  /* ---- clinician ---- */
  function viewDoctorList() {
    const doc = state.account;
    return `<div class="sheet"><div class="pagehead"><div><h1>Patients</h1>
      <p>${esc(doc.name)} · ${esc(doc.spec || 'clinician')} · ${esc(doc.institution || 'device clinic')}</p></div>
      <div>${passMark('gateway healthy')}</div></div>
      <div class="tablewrap"><table><thead><tr><th>Patient</th><th>Indication</th><th>Devices</th><th>Clinical</th><th>Link integrity</th></tr></thead>
        <tbody id="live-doctor-rows">${doctorRows()}</tbody></table></div></div>`;
  }
  function doctorRows() {
    return PATIENTS.map(p => {
      const ds = devicesOf(p.id);
      const rej = ds.reduce((a, d) => a + ui(d).rejected, 0);
      const alarms = ds.some(d => (ui(d).plain || {}).alarms && ui(d).plain.alarms.length);
      return `<tr class="clickable" data-patient="${p.id}" tabindex="0">
        <td><b>${esc(p.name)}</b><div class="note">${esc(p.mrn)} · ${p.age}${p.sex}</div></td>
        <td>${esc(p.dx)}</td>
        <td>${ds.length ? ds.map(d => `${TYPE_NAME[d.type]} <span class="num dim">${d.id}</span>`).join('<br>') : '<span class="dim">none registered</span>'}</td>
        <td>${alarms ? stamp('clinical alarm', 'warn') : '<span class="ok-ink">within range</span>'}</td>
        <td>${rej ? stamp(rej + ' refused') : '<span class="ok-ink">clean link</span>'}</td></tr>`;
    }).join('');
  }

  function viewDoctorPatient() {
    const p = patientOf(state.patient);
    return `<div class="sheet">
      <div class="crumbs"><button data-nav="d-list">Patients</button> › ${esc(p.name)}</div>
      <div class="pagehead"><div><h1>${esc(p.name)}</h1><p>${esc(p.mrn)} · ${p.age}${p.sex} · ${esc(p.dx)} · under follow-up since ${p.since}</p></div></div>
      <div class="rows" id="live-devrows">${doctorDeviceRows()}</div></div>`;
  }
  function doctorDeviceRows() {
    const list = devicesOf(state.patient);
    if (!list.length) return `<p class="note" style="padding:12px 0">No device registered. Add one in Device register.</p>`;
    return list.map(d => {
      const u = ui(d), pl = u.plain || d.payload();
      const line = d.type === 'pacemaker' ? `${pl.hr || '—'} bpm · ${pl.mode} · V-pacing ${pl.pacedV}%`
        : d.type === 'pump' ? `${pl.glucose} mg/dL · IOB ${pl.iob} U · basal ${pl.basal} U/hr`
          : `${d.hr() || '—'} bpm · ${pl.rhythm}${HW_ONLY ? '' : ' · AF burden ' + pl.afBurden + '%'}`;
      return `<button class="rowlink" data-device="${d.id}">
        <div><h3>${esc(TYPE_NAME[d.type])} · <span class="num">${d.id}</span></h3><p>${esc(line)}</p></div>
        <div>${u.rejected ? stamp(u.rejected + ' refused') : passMark('verified')}</div></button>`;
    }).join('');
  }

  function viewDoctorDevice() {
    const d = devices.get(state.device), p = patientOf(d.patient);
    const cmd = d.type === 'pacemaker'
      ? `<div class="inline-form"><label for="cmd-val">Base rate</label>
         <input type="number" id="cmd-val" value="${d.state.baseRate}" min="20" max="220" step="1"> <span class="dim">bpm</span>
         <button class="btn primary" data-cmd="baseRate">Apply to device</button></div>
         <p class="note" style="margin-top:8px">Safe range 40–90 bpm. Anything else is refused.</p>`
      : d.type === 'pump'
        ? `<div class="inline-form"><label for="cmd-val">Basal rate</label>
         <input type="number" id="cmd-val" value="${d.state.basal}" min="0" max="10" step="0.05"> <span class="dim">U/hr</span>
         <button class="btn primary" data-cmd="basal">Apply to device</button></div>
         <p class="note" style="margin-top:8px">Safe range 0–2.0 U/hr. Anything above is refused.</p>`
        : `<p class="note">Monitors are read-only.</p>`;
    return `<div class="sheet">
      <div class="crumbs"><button data-nav="d-list">Patients</button> › <button data-patient-crumb="${p.id}">${esc(p.name)}</button> › ${d.id}</div>
      <div id="ph">${printHead(d)}</div>
      ${stripBlock(d)}
      <div id="gates">${gateRow(verdictOf(d), d)}</div>
      ${d.type === 'pump' ? `<div class="region"><header><h2>Continuous glucose · last 4 minutes</h2><p>Target band 70–180 mg/dL shaded</p></header><div class="strip"><canvas id="cgm" data-dev="${d.id}" style="height:120px"></canvas></div></div>` : ''}
      <div class="cols">
        <div>
          <div class="region"><header><h2>Device function</h2></header><div id="live-readouts"></div></div>
          <div class="region"><header><h2>Remote programming</h2></header>${cmd}<div id="cmd-result"></div></div>
        </div>
        <div>
          <div class="region"><header><h2>Session and identity</h2></header><div id="live-session"></div></div>
          <div class="region"><header><h2>Refused traffic</h2></header><div id="live-rejects"></div></div>
        </div></div></div>`;
  }

  function viewDeviceRegister() {
    const rows = DEVICE_LIST.map(cfg => {
      const d = devices.get(cfg.id);
      const live = !!d;
      const confirming = state.confirmRemove === cfg.id;
      return `<tr>
        <td class="num">${cfg.id}</td>
        <td>${esc(TYPE_NAME[cfg.type])}<div class="note">${esc(cfg.model)}</div></td>
        <td>${esc((patientOf(cfg.patient) || {}).name || '—')}</td>
        <td class="num">${live ? d.fingerprint.slice(0, 8).toUpperCase() : '—'}</td>
        <td>${live ? passMark('enrolled') : stamp('revoked')}</td>
        <td style="text-align:right">${live ? (confirming
          ? `<div class="actions" style="justify-content:flex-end"><button class="btn small danger" data-remove-confirm="${cfg.id}">Confirm removal</button><button class="btn small" data-remove-cancel="1">Keep it</button></div>`
          : `<button class="btn small" data-remove-device="${cfg.id}">Remove</button>`) : ''}</td></tr>`;
    }).join('');
    return `<div class="sheet"><div class="pagehead"><div><h1>Device register</h1>
      <p>Add or remove a patient's device.</p></div></div>
      <div class="region flush"><header><h2>Register a device</h2></header>
        ${state.addError ? `<div class="formerr">${esc(state.addError)}</div>` : ''}
        <div class="inline-form">
          <select id="add-patient" aria-label="Patient">${PATIENTS.map(p => `<option value="${p.id}">${esc(p.name)} · ${esc(p.mrn)}</option>`).join('')}</select>
          <select id="add-type" aria-label="Device type">${Object.keys(TYPE_NAME).map(t => `<option value="${t}">${esc(TYPE_NAME[t])}</option>`).join('')}</select>
          <button class="btn primary" id="add-device">Register device</button>
        </div></div>
      <div class="region"><header><h2>Registered devices</h2></header>
        <div class="tablewrap"><table><thead><tr><th>Identifier</th><th>Type</th><th>Patient</th><th>Credential</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="note" style="margin-top:12px">A removed device is refused from then on.</p></div></div>`;
  }

  async function addDevice() {
    const pid = $('add-patient').value, type = $('add-type').value;
    state.addError = '';
    const cfg = {
      id: `${PREFIX[type]}-${String(1000 + Math.floor(Math.random() * 8999))}`,
      type, model: MODEL[type], patient: pid, hr0: 62 + Math.floor(Math.random() * 18),
      implanted: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
      fw: type === 'pump' ? '2.0.1' : type === 'monitor' ? '1.2.9' : '1.4.2'
    };
    const dev = new Device(cfg, gw);
    dev.model = cfg.model; dev.patient = cfg.patient; dev.implanted = cfg.implanted; dev.fwVer = cfg.fw;
    await dev.enroll();
    devices.set(dev.id, dev);
    DEVICE_LIST.push(cfg);
    for (let i = 0; i < 40; i++) dev.tick(0.25);
    await dev.openSession();
    toast('ok', 'Device registered', `${cfg.id} enrolled to ${patientOf(pid).name}${HW_ONLY ? ' · no sensor, so it sends no telemetry' : ''}`);
    render();
  }

  async function removeDevice(id) {
    await gw.revoke(id, 'decommissioned by ' + state.account.name);
    if (state.liveDeviceId === id) await Serial.disconnect();
    devices.delete(id);
    state.confirmRemove = null;
    if (state.device === id) { const f = allDevices()[0]; state.device = f ? f.id : null; }
    toast('warn', 'Device removed', `${id} revoked; later traffic from it is refused at G1`);
    render();
  }

  function viewDoctorSecurity() {
    const rows = [];
    for (const d of devices.values()) ui(d).rejects.slice(0, 8).forEach(r => rows.push({ d, r }));
    rows.sort((a, b) => b.r.t - a.r.t);
    const body = rows.length ? rows.slice(0, 30).map(({ d, r }) => `<tr>
      <td class="num">${fmtTime(r.t)}</td><td>${esc(patientOf(d.patient).name)}</td><td class="num">${d.id}</td>
      <td>${stamp(CODE(r.code))}</td><td>${esc(r.msg.replace(/^REJECT \S+ \S+ \S+ — /, '').replace(/^REJECT \S+ \S+ — /, ''))}</td></tr>`).join('')
      : `<tr><td colspan="5" class="note">No refused traffic yet.</td></tr>`;
    return `<div class="sheet"><div class="pagehead"><div><h1>Security review</h1>
      <p>Every refused reading across your patients, and why.</p></div></div>
      <div class="tablewrap"><table><thead><tr><th>Time</th><th>Patient</th><th>Device</th><th>Code</th><th>What the gateway found</th></tr></thead><tbody>${body}</tbody></table></div>
      <div class="region"><header><h2>Codes</h2></header>
      <table><tbody>
        <tr><td style="width:80px">${stamp('E01')}</td><td>Unknown device</td></tr>
        <tr><td>${stamp('E02')}</td><td>Connection not signed by the device</td></tr>
        <tr><td>${stamp('E03')}</td><td>Command without a session</td></tr>
        <tr><td>${stamp('E04')}</td><td>Old reading sent again</td></tr>
        <tr><td>${stamp('E05')}</td><td>Bad nonce</td></tr>
        <tr><td>${stamp('E06')}</td><td>No live heartbeat (or a lead came off)</td></tr>
        <tr><td>${stamp('E07')}</td><td>Altered in transit</td></tr>
        <tr><td>${stamp('E08')}</td><td>Impossible value</td></tr>
        <tr><td>${stamp('E09')}</td><td>Setting outside the safe range</td></tr>
      </tbody></table></div></div>`;
  }

  function ledgerRows(n) {
    return gw.ledger.rows.slice(-n).reverse().map(r => `<tr>
      <td class="num">${r.seq}</td><td class="num">${r.ts}</td><td class="num">${r.deviceId}</td>
      <td>${r.type === 'SECURITY_REJECT' || r.type === 'COMMAND_DENY' ? stamp(r.type, '') : r.type === 'DEVICE_REVOKED' ? stamp(r.type, 'warn') : esc(r.type)}</td>
      <td class="num wrap">${esc(canon(r.payload).slice(0, 72))}</td>
      <td class="num" title="${r.hash}">${r.hash.slice(0, 12)}…</td></tr>`).join('');
  }

  function viewDoctorAudit() {
    return `<div class="sheet"><div class="pagehead"><div><h1>Audit trail</h1>
      <p>Every event in order, each row sealed to the one before. Telemetry is logged ten packets per row.</p></div>
      <div class="num">root ${gw.ledger.root.slice(0, 16)}…</div></div>
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Time</th><th>Device</th><th>Event</th><th>Detail</th><th>Hash</th></tr></thead><tbody>${ledgerRows(40)}</tbody></table></div></div>`;
  }

  /* ---- security desk ---- */
  function devSelect() {
    if (devices.size < 2) return '';
    return `<select id="dev-select" aria-label="Device">${[...devices.values()].map(d => `<option value="${d.id}" ${d.id === state.device ? 'selected' : ''}>${d.id} · ${TYPE_NAME[d.type]} · ${esc(patientOf(d.patient).name)}${d.physio.source === 'live' ? ' · LIVE' : ''}</option>`).join('')}</select>`;
  }

  function viewOpsLive() {
    const d = devices.get(state.device);
    if (!d) return `<div class="sheet"><p class="note">No device is enrolled.</p></div>`;
    const ss = state.serial;
    const bind = ss.connected && !HW_ONLY
      ? `<div class="inline-form"><label for="live-select">Live sensor drives</label><select id="live-select">${allDevices().map(x => `<option value="${x.id}" ${x.id === state.liveDeviceId ? 'selected' : ''}>${x.id} · ${TYPE_NAME[x.type]}</option>`).join('')}</select></div>` : '';
    return `<div class="sheet">
      <div class="pagehead"><div><h1>Live pipeline</h1>
        <p>One packet per second, checked at gates G1–G9.</p>${HW_ONLY ? '<p id="atk-link"></p>' : ''}</div>
        <div class="actions">${devSelect()}${bind}${HW_ONLY ? `<button class="btn ${gw.bench ? 'pen' : ''}" id="bench-toggle" aria-pressed="${gw.bench}" title="Accept live wrist readings without a clean heartbeat. Replayed or stale readings are still refused.">Wrist bench test: ${gw.bench ? 'on' : 'off'}</button>` : ''}</div></div>
      ${ss.err ? `<div class="formerr">${esc(ss.err)}</div>` : ''}
      <div id="ph">${printHead(d)}</div>
      ${stripBlock(d, 'tall')}
      <div id="gates">${gateRow(verdictOf(d), d)}</div>
      <div class="cols wide-left">
        <div>
          <div class="region"><header><h2>Live heartbeat score (G6)</h2></header><div id="formula"></div></div>
          <div class="region"><header><h2>Packet on the wire</h2></header><div id="live-packet"></div></div>
        </div>
        <div>
          <div class="region"><header><h2>Electrode check</h2><p><a href="wiring.html" target="_blank" rel="noopener">Full wiring test</a></p></header><div id="contact"></div></div>
          <div class="region"><header><h2>Session</h2></header><div id="live-session"></div></div>
          <div class="region"><header><h2>Gateway log</h2></header><div class="log" id="live-log"></div></div>
        </div></div></div>`;
  }

  /* =====================================================================
     Bridge to the external attacker console (attacker.html).
     The attacker window never gets a key or a device object: it can watch the
     channel and ask for a mutation, exactly like a real radio adversary.
     ===================================================================== */
  const Bridge = {
    win: null, bc: null, es: null, attackPort: null,
    relay: HW_ONLY,        // live console: the attacker is its own site, reached only through the server relay
    init() {
      if (this.relay) {
        if (typeof EventSource !== 'undefined') {
          this.es = new EventSource('/relay/stream?role=gateway&channel=live');
          this.es.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } if (m && m.src === 'cc-attacker') handleAttacker(m); };
          this.es.onopen = () => Bridge.send({ type: 'gateway-up' });
        }
        fetch('/relay/status?channel=live', { cache: 'no-store' }).then(r => r.json()).then(j => { Bridge.attackPort = j.attackPort || null; }).catch(() => {});
        window.addEventListener('beforeunload', () => Bridge.send({ type: 'gateway-down' }));
        return;
      }
      try {
        this.bc = new BroadcastChannel('cardiochain-link');
        this.bc.onmessage = e => { if (e.data && e.data.src === 'cc-attacker') handleAttacker(e.data); };
      } catch (e) { /* file:// without BroadcastChannel; the popup path still works */ }
      window.addEventListener('message', e => {
        if (!e.data || e.data.src !== 'cc-attacker') return;
        if (e.source) Bridge.win = e.source;
        handleAttacker(e.data);
      });
      window.addEventListener('beforeunload', () => Bridge.send({ type: 'gateway-down' }));
    },
    send(msg) {
      msg.src = 'cc-gateway';
      if (this.relay) {
        const body = JSON.stringify({ channel: 'live', to: 'attacker', msg });
        if (msg.type === 'gateway-down' && navigator.sendBeacon) navigator.sendBeacon('/relay/send', body);
        else fetch('/relay/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
        return;
      }
      try { if (this.win && !this.win.closed) this.win.postMessage(msg, '*'); } catch (e) { }
      try { if (this.bc) this.bc.postMessage(msg); } catch (e) { }
    },
    open() {
      const w = window.open('attacker.html', 'cc-attacker', 'width=1180,height=880');
      if (w) { this.win = w; setTimeout(() => Bridge.send({ type: 'targets', targets: targetList() }), 900); }
      return w;
    }
  };

  /* =====================================================================
     Link to the ESP32 ECG front-end. Two transports, one parser:
       usb    — Web Serial in Chrome/Edge (the paper's path)
       bridge — tools/serve.py relays the same lines over Server-Sent Events,
                for browsers without Web Serial or when the picker is awkward
     Lines: a number per sample at 250 Hz ("-1" = leads off), "#S ..." once a
     second from v2 firmware (per-lead contact share and ADC range), banner text.
     ===================================================================== */
  const Serial = {
    port: null, reader: null, keep: false, buf: '', es: null, via: null,
    bridgeOk: false,
    supported() { return typeof navigator !== 'undefined' && 'serial' in navigator; },
    async probeBridge() {
      try { const r = await fetch('/bridge/status', { cache: 'no-store' }); const j = await r.json(); this.bridgeOk = !!j.available; this.bridgePort = j.port; }
      catch (e) { this.bridgeOk = false; }
      return this.bridgeOk;
    },
    bind(deviceId) {
      const prev = state.liveDeviceId && devices.get(state.liveDeviceId);
      if (prev && prev.id !== deviceId) prev.physio.setLive(false);
      state.liveDeviceId = deviceId;
      const d = devices.get(deviceId);
      if (d) d.physio.setLive(true);
    },
    line(line) {
      if (!line) return;
      const dev = devices.get(state.liveDeviceId);
      if (line.charCodeAt(0) === 35) {            // '#'
        const m = /^#S lop=(\d+) lon=(\d+) min=(\d+) max=(\d+) mean=(\d+)(?: pwr=(\w+))?/.exec(line);
        if (m && dev) dev.physio.status = { lop: +m[1], lon: +m[2], min: +m[3], max: +m[4], mean: +m[5], pwr: m[6] || null, at: Date.now() };
        if (/^#BRIDGE error=/.test(line)) state.serial.err = 'Bridge: ' + line.slice(14).replace(/_/g, ' ') + '. Close Chrome’s USB connection, the Arduino monitor or the self-test, then retry.';
        return;
      }
      if (/^CARDIOCHAIN-/.test(line)) { state.serial.banner = line; return; }
      const v = Number(line);
      if (!Number.isFinite(v)) return;            // boot ROM text, stray bytes
      if (dev) { dev.physio.pushSample(v | 0); state.serial.count++; }
    },
    /* Hardware mode: reopen a board this site was already granted (no click needed),
       and follow USB plug / unplug events so a reseated cable recovers by itself. */
    async watch(deviceId) {
      this.probeBridge().then(() => ecgCtl());
      if (!this.supported()) return;
      navigator.serial.addEventListener('connect', e => { if (!state.serial.connected) this.connect(deviceId, e.target); });
      navigator.serial.addEventListener('disconnect', () => { if (state.serial.connected && this.via === 'usb') this.disconnect(); });
      try { const ps = await navigator.serial.getPorts(); if (ps.length && !state.serial.connected) await this.connect(deviceId, ps[0]); } catch (e) {}
    },
    async connect(deviceId, granted) {
      if (!this.supported()) {
        if (await this.probeBridge()) return this.connectBridge(deviceId);
        state.serial.err = 'This browser has no Web Serial. Open the console in Chrome or Edge, or start it with tools/serve.py to use the bridge.'; render(); return;
      }
      try {
        this.port = granted || await navigator.serial.requestPort();
        await this.port.open({ baudRate: 115200 });
      } catch (e) {
        if (granted) return;                      // silent auto-reconnect attempt
        state.serial.err = /No port selected/i.test(e.message || '') ? 'No port was selected. Pick “CP2102 USB to UART” (or usbserial) in the list.'
          : 'The port is busy. Close the Arduino Serial Monitor, the self-test, the bridge, or another tab holding it.';
        render(); return;
      }
      this.started(deviceId, 'usb');
      this.loop();
    },
    connectBridge(deviceId) {
      if (typeof EventSource === 'undefined') { state.serial.err = 'This browser cannot open the bridge stream.'; render(); return; }
      this.es = new EventSource('/bridge/stream');
      this.es.onmessage = ev => { if (ev.data) ev.data.split('|').forEach(l => this.line(l.trim())); };
      this.es.onerror = () => { if (this.via === 'bridge' && this.es && this.es.readyState === 2) { state.serial.err = 'Bridge stream closed.'; this.disconnect(); } };
      this.started(deviceId, 'bridge');
    },
    started(deviceId, via) {
      this.via = via;
      this.bind(deviceId || state.device || (allDevices()[0] || {}).id);
      Object.assign(state.serial, { connected: true, via, err: '', count: 0, banner: '' });
      this.keep = true; this.buf = '';
      toast('ok', 'ECG board connected', `${via === 'usb' ? 'Web Serial' : 'Local bridge'} → ${state.liveDeviceId}`);
      render();
    },
    async loop() {
      const dec = new TextDecoder();
      try {
        this.reader = this.port.readable.getReader();
        while (this.keep) {
          const { value, done } = await this.reader.read();
          if (done) break;
          this.buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = this.buf.indexOf('\n')) >= 0) {
            this.line(this.buf.slice(0, nl).trim());
            this.buf = this.buf.slice(nl + 1);
          }
        }
      } catch (e) { state.serial.err = 'Serial read stopped: ' + (e.message || e); }
      finally { try { this.reader && this.reader.releaseLock(); } catch (e) {} }
    },
    async disconnect() {
      this.keep = false;
      if (this.es) { try { this.es.close(); } catch (e) {} this.es = null; }
      try { this.reader && await this.reader.cancel(); } catch (e) {}
      try { this.port && await this.port.close(); } catch (e) {}
      const d = state.liveDeviceId && devices.get(state.liveDeviceId);
      if (d) d.physio.setLive(false);
      state.liveDeviceId = null; state.serial.connected = false; state.serial.via = null;
      this.port = null; this.reader = null; this.via = null;
      toast('warn', 'ECG board disconnected', HW_ONLY ? 'No live signal; telemetry paused' : 'That device is back on the simulator');
      render();
    }
  };
  setInterval(() => { state.serial.rate = state.serial.count; state.serial.count = 0; }, 1000);

  const targetList = () => allDevices().map(d => ({
    id: d.id, type: d.type, model: d.model, patient: (patientOf(d.patient) || {}).name || '—', live: d.physio.source === 'live'
  }));

  async function handleAttacker(msg) {
    if (msg.type === 'hello') {
      state.attackerOnline = true;
      Bridge.send({ type: 'targets', targets: targetList() });
      toast('warn', 'Attacker console connected', 'A drill console is on the channel. It holds no keys.');
      if (state.view === 'o-attacks') render();
      return;
    }
    if (msg.type === 'bye') { state.attackerOnline = false; if (state.view === 'o-attacks') render(); return; }
    if (msg.type === 'attack') {
      const d = devices.get(msg.deviceId) || allDevices()[0];
      if (!d) return Bridge.send({ type: 'verdict', id: msg.id, ok: false, code: 'NO TARGET', detail: 'That device is not enrolled.' });
      await runAttack(msg.id, d.id, true);
    }
  }

  /* What the attack would have done to the patient if it had landed. */
  const HARM = {
    replay: 'A stale but normal-looking reading would have hidden a rhythm change that is happening now.',
    bitflip: 'An altered value in the record can push a clinician towards the wrong dose or the wrong decision.',
    ad: 'Faked liveness would let a recording be charted as a live patient.',
    rogue: 'Another person’s telemetry, or invented telemetry, would be written into this patient’s chart.',
    forge: 'An unauthenticated programmer that completes a session can then attempt therapy commands.',
    rollback: 'Reusing a nonce under the same key leaks plaintext relationships and opens the door to forged packets.',
    nonce: 'Breaking nonce uniqueness undermines every guarantee the encryption provides.',
    stale: 'A disconnected lead or a looped recording would be charted as a healthy live rhythm while the patient deteriorates.',
    evreplay: 'Recorded physiology would keep a silent device looking alive.',
    downgrade: 'Injected plaintext could report normal vitals, or claim therapy is off, with nothing to contradict it.',
    schema: 'An impossible reading can trigger an unnecessary emergency response, or mask a real one.',
    cmd: 'Pacing at 210 bpm can induce ventricular tachycardia; 9 U/hr of basal insulin can cause severe hypoglycaemia.',
    unauth: 'Any console on the network could change therapy settings without ever proving who it is.'
  };

  let alertTimer = null;
  function raiseAlert(a, res, d) {
    state.lastIntrusion = { name: a.name, code: res.code, stage: res.stage, at: Date.now(), device: d.id };
    const strip = $('alert-strip');
    if (!strip) return;
    const blocked = !res.ok;
    const role = state.role;
    const head = blocked ? `Drill blocked · ${CODE(res.code)} at ${res.stage}` : 'Drill got through · review';
    const body = role === 'patient'
      ? 'A fake reading was refused. Your treatment did not change.'
      : role === 'clinician'
        ? `${a.name} against ${d.id}. No value from that packet entered the record; therapy is unchanged.`
        : `${a.name} → ${d.id}. ${res.detail || ''}`;
    strip.className = 'alert-strip show' + (blocked ? '' : ' hot');
    strip.querySelector('.in').innerHTML = `<b>${esc(head)}</b><span>${esc(body)}</span>`;
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => { strip.className = 'alert-strip'; }, 9000);
  }

  const noTraffic = d => ({ ok: false, stage: '—', code: 'NO TRAFFIC', deviceId: d.id, detail: 'Nothing captured yet. Connect the ECG board so there is real accepted telemetry to attack.' });
  const ATTACKS = [
    {
      id: 'replay', name: 'Replay a recorded packet', expect: 'E04',
      desc: 'Re-send a real packet captured earlier.',
      run: async d => { const u = ui(d); const p = u.captured || u.lastPkt; if (!p) return noTraffic(d); return serial(() => Link.deliver(gw, p, 'replay')); }
    },
    {
      id: 'bitflip', name: 'Flip one ciphertext bit', expect: 'E07',
      desc: 'Change one bit of the encrypted data.',
      run: async d => tx(d, null, 'bit flip', Link.flipBit)
    },
    {
      id: 'ad', name: 'Edit the visible heartbeat evidence', expect: 'E07',
      desc: 'Edit the readable heartbeat summary.',
      run: async d => tx(d, null, 'AD edit', Link.editEvidence)
    },
    {
      id: 'rogue', name: 'Unenrolled device sends telemetry', expect: 'E01',
      desc: 'A cloned device the clinic never enrolled.',
      run: async d => {
        const rogue = new Device({ id: 'CC-PM-9999', type: 'pacemaker', hr0: 80 }, gw);
        rogue.priv = d.priv; rogue.session = d.session;
        for (let i = 0; i < 40; i++) rogue.tick(0.25);
        return serial(async () => Link.deliver(gw, await rogue.makePacket(), 'rogue node'));
      }
    },
    {
      id: 'forge', name: 'Unsigned key exchange', expect: 'E02',
      desc: 'Open a session without the device signature.',
      run: async d => d.openSession({ forgeSignature: true })
    },
    {
      id: 'rollback', name: 'Counter rollback after reset', expect: 'E04',
      desc: 'Restart the packet counter below its last value.',
      run: async d => tx(d, { rollback: true }, 'rollback')
    },
    {
      id: 'nonce', name: 'Nonce that does not match the counter', expect: 'E05',
      desc: 'Send a nonce that does not match the counter.',
      run: async d => tx(d, null, 'nonce mismatch', Link.swapNonce)
    },
    {
      id: 'stale', name: 'Freeze the sensor and keep transmitting', expect: 'E06',
      desc: 'Keep sending with no new heartbeats.',
      run: async d => {
        const stale = Object.assign({}, d.physio.evidence(), { age: 9, beats: 1 });
        return tx(d, { evidence: stale }, 'frozen signal');
      }
    },
    {
      id: 'evreplay', name: 'Re-use accepted heartbeat evidence', expect: 'E06',
      desc: 'Re-use a heartbeat summary already accepted.',
      run: async d => {
        const u = ui(d);
        const ev = (u.captured && u.captured.evidence) || u.evidence;
        if (!ev) return noTraffic(d);
        return tx(d, { evidence: ev }, 'evidence replay');
      }
    },
    {
      id: 'downgrade', name: 'Strip encryption and inject plaintext', expect: 'E07',
      desc: 'Send unencrypted, readable data.',
      run: async d => tx(d, null, 'downgrade', Link.stripCrypto)
    },
    {
      id: 'schema', name: 'Impossible value inside a valid session', expect: 'E08',
      desc: 'Report 900 bpm in a valid session.',
      run: async d => tx(d, { payload: { hr: 900 } }, 'bad schema')
    },
    {
      id: 'cmd', name: 'Programming command outside the envelope', expect: 'E09',
      desc: 'Ask for 210 bpm pacing or 9 U/hr insulin.',
      run: async d => d.type === 'pump' ? gw.command(d.id, 'basal', 9, { label: 'unsafe command' })
        : gw.command(d.id, 'baseRate', 210, { label: 'unsafe command' })
    },
    {
      id: 'unauth', name: 'Command from an unauthenticated console', expect: 'E03',
      desc: 'Send a command without a session.',
      run: async d => gw.command(d.id, d.type === 'pump' ? 'basal' : 'baseRate', d.type === 'pump' ? 1 : 70, { unauthenticated: true, label: 'no session' })
    }
  ];

  function viewOpsAttacks() {
    const d = devices.get(state.device);
    const r = state.drill, m = state.matrix;
    const drillResult = r ? `<div class="region" id="atk-result"><header><h2>${esc(r.a.name)}</h2>
        <div>${r.match ? passMark('detected as expected') : stamp('unexpected outcome', 'warn')}</div></header>
        <div class="cols"><dl class="kv">
          <dt>Target</dt><dd>${r.d} · ${esc(r.type)}</dd>
          <dt>Expected</dt><dd>${stamp(r.a.expect, '')}</dd>
          <dt>Gateway verdict</dt><dd>${r.res.ok ? stamp('accepted', 'warn') : stamp(CODE(r.res.code))} ${esc(r.res.ok ? '' : r.res.code)}</dd>
          <dt>Stopped at</dt><dd>${r.res.stage && r.res.stage !== '—' ? r.res.stage + ' · ' + esc((STAGES.find(s => s[0] === r.res.stage) || [])[1] || '') : 'passed every gate'}</dd>
          <dt>Source</dt><dd>${r.remote ? 'attacker console' : 'drill bench'}</dd>
        </dl><dl class="kv">
          <dt>Reason given</dt><dd>${esc(r.res.detail || '—')}</dd>
          <dt>Harm avoided</dt><dd>${esc(HARM[r.a.id] || '')}</dd>
        </dl></div>${r.res.stage && r.res.stage !== '—' ? gateRow(r.res) : ''}</div>`
      : `<div id="atk-result"></div>`;
    const matrix = m ? `<div class="region"><header><h2>Negative test matrix</h2>
        <div>${m.pass === m.rows.length ? passMark(`${m.pass} of ${m.rows.length} blocked at the expected gate`) : stamp(`${m.pass} of ${m.rows.length} at the expected gate`, 'warn')}</div></header>
        <div class="tablewrap"><table><thead><tr><th>Drill</th><th>Expected</th><th>Actual</th><th>Gate</th><th>Result</th></tr></thead><tbody>
        ${m.rows.map(x => `<tr><td>${esc(x.a.name)}</td><td>${stamp(x.a.expect, 'quiet')}</td>
          <td>${x.res.ok ? stamp('accepted', 'warn') : stamp(CODE(x.res.code))}</td><td class="num">${x.res.stage || '—'}</td>
          <td>${x.match ? '<span class="ok-ink">blocked</span>' : '<span class="bad-ink">review</span>'}</td></tr>`).join('')}
        </tbody></table></div></div>` : '';
    const results = new Map(); if (m) m.rows.forEach(x => results.set(x.a.id, x));
    return `<div class="sheet"><div class="pagehead"><div><h1>Attack drills</h1>
      <p>Attack the live traffic and see which gate refuses it.</p></div>
      <div class="actions">${devSelect()}<button class="btn pen" id="open-attacker">Open attacker console</button><button class="btn primary" id="run-all">Run every drill</button></div></div>
      ${HW_ONLY && d && d.physio.source !== 'live' ? `<div class="formerr">Connect the ECG board first: drills attack the live packets.</div>` : ''}
      ${state.attackerOnline ? `<p class="note">${stamp('attacker console connected')}</p>` : ''}
      ${drillResult}
      <div class="region"><header><h2>Drills</h2><p>Click one to run it.</p></header></div>
      <div class="drills">${ATTACKS.map(a => {
        const x = results.get(a.id);
        return `<button class="drill" data-atk="${a.id}"><b>${esc(a.name)}</b><span class="d">${esc(a.desc)}</span>
          <span class="foot">${stamp('expect ' + a.expect, 'quiet')}${x ? (x.match ? stamp(CODE(x.res.code) + ' at ' + x.res.stage) : stamp(x.res.ok ? 'accepted' : CODE(x.res.code), 'warn')) : ''}</span></button>`;
      }).join('')}</div>
      ${matrix}</div>`;
  }

  function viewOpsLedger() {
    const cr = state.chainResult;
    return `<div class="sheet"><div class="pagehead"><div><h1>Audit chain</h1>
      <p>Each row is sealed to the one before, so any edit shows up when you verify.</p></div>
      <div class="actions"><button class="btn primary" id="verify-chain">Verify chain</button>
        <button class="btn danger" id="tamper-chain">Edit an accepted row</button></div></div>
      <div id="chain-result">${cr ? (cr.ok
        ? `<div class="said"><h3>Chain intact</h3><p>${cr.rows} rows verified in order. Root <span class="num">${cr.root.slice(0, 32)}…</span></p></div>`
        : `<div class="said attn"><h3>Tampering detected at row ${cr.badSeq}</h3><p>This row was changed after it was written; rows from here on can't be trusted.</p></div>`) : ''}</div>
      <div class="region"><header><h2>${gw.ledger.rows.length} rows · root <span class="num">${gw.ledger.root.slice(0, 16)}…</span></h2>${state.ledgerTampered ? stamp('a row was edited in storage', 'warn') : ''}</header>
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Time</th><th>Device</th><th>Event</th><th>Payload</th><th>Hash</th></tr></thead><tbody>${ledgerRows(60)}</tbody></table></div></div></div>`;
  }

  /* ---------------- live region updates ---------------- */
  function liveUpdate() {
    if (!state.booted) return;
    ecgCtl();
    const put = (id, html) => { const e = $(id); if (e) e.innerHTML = html; };
    if (!state.account) {
      put('boot-meas', `<span><span class="lbl">Devices enrolled</span><b>${devices.size}</b></span>
        <span><span class="lbl">Packets verified</span><b>${gw.metrics.accepted}</b></span>
        <span><span class="lbl">Refused</span><b>${gw.metrics.rejected}</b></span>
        <span><span class="lbl">Audit rows</span><b>${gw.ledger.rows.length}</b></span>`);
      return;
    }
    const d = state.device && devices.get(state.device);
    if (d) {
      const u = ui(d);
      put('ph', printHead(d, { plain: state.role === 'patient' }));
      put('gates', gateRow(verdictOf(d), d));
      put('formula', formulaBlock(d));
      put('contact', contactBlock(d));
      put('live-packet', packetBlock(d));
      put('live-session', sessionBlock(d));
      put('live-readouts', vitalsBlock(d));
      put('live-rejects', rejectTable(u));
      put('live-patient-trust', patientTrust(d, u));
      put('live-patient-rejects', patientRejects(u));
      put('live-banner', patientBanner(u));
    }
    put('live-log', logBlock());
    if (Bridge.relay) {
      const site = Bridge.attackPort ? `<a href="http://localhost:${Bridge.attackPort}/" target="_blank" rel="noopener">localhost:${Bridge.attackPort}</a>` : 'not served';
      put('atk-link', state.attackerOnline ? `${stamp('attacker site connected')} ${site}` : `Attacker site: ${site} · not connected`);
    }
    if (state.view === 'p-list') put('live-devrows', patientRows());
    if (state.view === 'd-patient') put('live-devrows', doctorDeviceRows());
    if (state.view === 'd-list') put('live-doctor-rows', doctorRows());
  }

  function patientTrust(d, u) {
    return `<ul class="tight">
      <li>Device identity confirmed: code <span class="num">${d.fingerprint.slice(0, 4).toUpperCase()}-${d.fingerprint.slice(4, 8).toUpperCase()}</span></li>
      <li>Readings encrypted end to end</li>
      <li>${HW_ONLY && gw.bench ? 'Electrode contact confirmed live (wrist bench test: the heartbeat itself is not checked)' : `Heartbeat confirmed live ${u.evidence ? u.evidence.age + ' seconds ago' : '(waiting for the first reading)'}`}</li>
      <li>${u.accepted} readings accepted today</li></ul>`;
  }
  function patientRejects(u) {
    if (!u.rejects.length) return `<p class="note">Nothing has been blocked.</p>`;
    return `<ul class="tight">${u.rejects.slice(0, 5).map(r => `<li>${fmtTime(r.t)}: ${esc(plainWhy(r.code))}</li>`).join('')}</ul>`;
  }
  const PLAIN = {
    'E01 UNKNOWN_DEVICE': 'a message pretending to be your device was refused',
    'E02 BAD_HANDSHAKE_SIG': 'someone tried to connect without your device’s code',
    'E03 SESSION_INVALID': 'a connection that was never set up properly was refused',
    'E04 REPLAY_OR_ROLLBACK': 'an old reading was sent again and was discarded',
    'E05 NONCE_MISMATCH': 'a reading arrived with the wrong protective marker',
    'E06 STALE_PHYSIOLOGY': 'a reading did not contain a live heartbeat, so it was not stored',
    'E07 TAG_FAIL': 'a reading had been altered on the way and was thrown away',
    'E08 SCHEMA_RANGE': 'a reading contained an impossible value and was held back',
    'E09 POLICY_DENY': 'a settings change outside the safe range was refused'
  };
  const plainWhy = code => PLAIN[code] || 'a reading failed a safety check and was refused';

  function patientBanner(u) {
    if (!u.rejects.length) return `<div class="said"><h3>Everything is normal</h3>
      <p>Your device is connected and verified. No action needed.</p></div>`;
    const r = u.rejects[0];
    return `<div class="said attn"><h3>We blocked something unusual</h3>
      <p>At ${fmtTime(r.t)}, ${esc(plainWhy(r.code))}. Your treatment did not change.</p></div>`;
  }

  /* ---------------- render + events ---------------- */
  function render() {
    const app = $('app');
    if (!state.account) { app.innerHTML = viewAuth(); liveUpdate(); return; }
    const V = {
      'p-list': viewPatientList, 'p-device': viewPatientDevice, 'p-safety': viewPatientSafety,
      'd-list': viewDoctorList, 'd-patient': viewDoctorPatient, 'd-device': viewDoctorDevice, 'd-devices': viewDeviceRegister,
      'd-security': viewDoctorSecurity, 'd-audit': viewDoctorAudit,
      'o-live': viewOpsLive, 'o-attacks': viewOpsAttacks, 'o-ledger': viewOpsLedger
    };
    const view = V[state.view] || (state.role === 'ops' ? viewOpsLive : state.role === 'clinician' ? viewDoctorList : viewPatientList);
    const y = window.scrollY;
    app.innerHTML = topbar(state.role) + `<main>${view()}</main>`;
    if (render.keepScroll) window.scrollTo(0, y);
    render.keepScroll = false;
    liveUpdate();
  }
  const rerender = () => { render.keepScroll = true; render(); };

  function toast(kind, title, msg) {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
    t.innerHTML = `<b>${esc(title)}</b><span>${esc(msg)}</span>`;
    $('toasts').appendChild(t);
    setTimeout(() => t.remove(), 6000);
  }

  function go(view) {
    state.view = view;
    state.confirmRemove = null;
    state.sel = null;
    render();
    window.scrollTo(0, 0);
  }
  function signOut() {
    state.account = null; state.role = null; state.view = 'auth'; state.sel = null;
    state.auth = { tab: 'signin', role: 'patient', step: 1, draft: {}, code: null, error: '', notice: '' };
    render();
  }

  /* Click a caliper bracket on the strip to read that packet's gates. */
  document.addEventListener('click', ev => {
    const c = ev.target.closest && ev.target.closest('#strip');
    if (!c || !c._geom) return;
    const g = c._geom, r = c.getBoundingClientRect();
    const t = g.tStart + ((ev.clientX - r.left) - g.x0) / (25 * g.mm);
    const u = ui(devices.get(g.dev));
    const hit = u.history.filter(e => !e.drill).find(e => t >= e.ts - 1 && t <= e.ts)
      || u.history.filter(e => e.drill).find(e => Math.abs(e.ts - t) < 0.25);
    if (!hit) { state.sel = null; return liveUpdate(); }
    state.sel = { deviceId: g.dev, at: hit.at };
    liveUpdate();
  });

  document.addEventListener('click', async ev => {
    const sel = '[data-nav],[data-device],[data-patient],[data-patient-crumb],[data-atk],[data-cmd],[data-unsel],'
      + '[data-authtab],[data-signrole],[data-remove-device],[data-remove-confirm],[data-remove-cancel],'
      + '#run-all,#verify-chain,#tamper-chain,#sign-out,#do-signin,#do-signup-patient,'
      + '#do-doc-step1,#do-doc-verify,#do-doc-back,#add-device,#open-attacker,#ecg-connect,#ecg-bridge,#ecg-disconnect,#bench-toggle';
    const t = ev.target.closest(sel);
    if (!t) return;
    const id = t.id, ds = t.dataset;

    if (ds.authtab) { state.auth.tab = ds.authtab; state.auth.step = 1; state.auth.error = ''; state.auth.notice = ''; return render(); }
    if (ds.signrole) { state.auth.role = ds.signrole; state.auth.step = 1; state.auth.error = ''; state.auth.notice = ''; return render(); }
    if (id === 'do-signin') return doSignIn();
    if (id === 'do-signup-patient') return doSignUpPatient();
    if (id === 'do-doc-step1') return doDoctorStep1();
    if (id === 'do-doc-verify') return doDoctorVerify();
    if (id === 'do-doc-back') { state.auth.step = 1; state.auth.error = ''; return render(); }
    if (id === 'sign-out') return signOut();
    if (ds.unsel) { state.sel = null; return liveUpdate(); }

    if (ds.nav) return go(ds.nav);
    if (ds.device) {
      state.device = ds.device;
      const d = devices.get(state.device); state.patient = d.patient;
      return go(state.role === 'patient' ? 'p-device' : 'd-device');
    }
    if (ds.patient) { state.patient = ds.patient; return go('d-patient'); }
    if (ds.patientCrumb) { state.patient = ds.patientCrumb; return go('d-patient'); }
    if (ds.atk) return runAttack(ds.atk);
    if (id === 'run-all') return runAll();
    if (ds.cmd) return runCommand(ds.cmd);
    if (id === 'verify-chain') return verifyChain();
    if (id === 'tamper-chain') return tamperChain();
    if (id === 'add-device') { if (!can('device.add')) return toast('bad', 'Not permitted', 'Only a clinician can register a device'); return addDevice(); }
    if (ds.removeDevice) { state.confirmRemove = ds.removeDevice; return rerender(); }
    if (ds.removeCancel) { state.confirmRemove = null; return rerender(); }
    if (ds.removeConfirm) { if (!can('device.remove')) return toast('bad', 'Not permitted', 'Only a clinician can remove a device'); return removeDevice(ds.removeConfirm); }
    if (id === 'bench-toggle') {
      gw.bench = !gw.bench;
      try { localStorage.setItem('cc-bench', gw.bench ? '1' : '0'); } catch (e) {}
      toast(gw.bench ? 'warn' : 'ok', gw.bench ? 'Wrist bench test on' : 'Wrist bench test off',
        gw.bench ? 'G6 accepts live electrode contact without a clean heartbeat' : 'G6 needs a clean heartbeat again');
      return rerender();
    }
    if (id === 'ecg-connect') return Serial.connect(HW_ONLY ? LIVE_ID : state.device);
    if (id === 'ecg-bridge') return Serial.connectBridge(HW_ONLY ? LIVE_ID : state.device);
    if (id === 'ecg-disconnect') return Serial.disconnect();
    if (id === 'open-attacker') {
      const w = Bridge.open();
      if (!w) toast('warn', 'Popup blocked', 'Allow popups, or open attacker.html yourself in a second window');
      else toast('warn', 'Attacker console opened', 'A separate window with no access to any key');
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.sel) { state.sel = null; return liveUpdate(); }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('tr.clickable')) { e.target.click(); return; }
    if (e.key !== 'Enter' || state.account) return;
    const card = e.target.closest && e.target.closest('.form');
    if (!card) return;
    const btn = card.querySelector('.btn.primary');
    if (btn) { e.preventDefault(); btn.click(); }
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'dev-select') { state.device = e.target.value; state.sel = null; rerender(); }
    if (e.target.id === 'live-select') { Serial.bind(e.target.value); state.device = e.target.value; rerender(); }
  });

  /* ---- actions ---- */
  async function runAttack(id, deviceId, remote) {
    const a = ATTACKS.find(x => x.id === id);
    const d = devices.get(deviceId || state.device);
    if (!a || !d) return;
    if (HW_ONLY && d.physio.source !== 'live') {
      toast('warn', 'No live telemetry', 'Connect the ECG board, then run the drill');
      Bridge.send({ type: 'verdict', id: a.id, deviceId: d.id, ok: false, code: 'NO TRAFFIC', stage: '—', detail: 'The gateway has no live telemetry yet: connect the ECG board.', harm: '' });
      return;
    }
    const res = await a.run(d);
    const match = !res.ok && (res.code || '').startsWith(a.expect);
    raiseAlert(a, res, d);
    Bridge.send({
      type: 'verdict', id: a.id, deviceId: d.id, ok: !!res.ok,
      code: res.code || 'ACCEPTED', stage: res.stage || '—', detail: res.detail || '', harm: HARM[a.id] || ''
    });
    ui(d).lastVerdict = res.ok ? res : Object.assign({ ok: false }, res);
    if (res.trail) ui(d).lastTrail = res.trail;
    record(d, { ts: d.physio.clock(), ok: !!res.ok, stage: res.stage, code: res.code, detail: res.detail, trail: res.trail, pkt: res.pkt, drill: a.id, label: a.name });
    state.drill = { a, res, match, d: d.id, type: TYPE_NAME[d.type], remote };
    if (state.view === 'o-attacks') rerender();
    toast(match ? 'warn' : 'bad', match ? 'Attack refused' : 'Check this result', `${a.name} → ${res.ok ? 'accepted' : res.code}`);
  }

  async function runAll() {
    const d = devices.get(state.device);
    if (HW_ONLY && d && d.physio.source !== 'live') { toast('warn', 'No live telemetry', 'Connect the ECG board, then run the campaign'); return; }
    const btn = $('run-all');
    const rows = [];
    for (const a of ATTACKS) {
      if (btn) { btn.classList.add('busy'); btn.textContent = `Drill ${rows.length + 1} of ${ATTACKS.length}…`; }
      const res = await a.run(d);
      raiseAlert(a, res, d);
      record(d, { ts: d.physio.clock(), ok: !!res.ok, stage: res.stage, code: res.code, detail: res.detail, trail: res.trail, pkt: res.pkt, drill: a.id, label: a.name });
      Bridge.send({ type: 'verdict', id: a.id, deviceId: d.id, ok: !!res.ok, code: res.code || 'ACCEPTED', stage: res.stage || '—', detail: res.detail || '', harm: HARM[a.id] || '' });
      rows.push({ a, res, match: !res.ok && (res.code || '').startsWith(a.expect) });
      await new Promise(r => setTimeout(r, 300));
    }
    const pass = rows.filter(r => r.match).length;
    state.matrix = { rows, pass };
    state.drill = null;
    if (state.view === 'o-attacks') rerender();
    toast('warn', 'Drill suite finished', `${pass}/${rows.length} refused at the expected gate`);
  }

  async function runCommand(field) {
    const d = devices.get(state.device);
    const val = parseFloat($('cmd-val').value);
    const res = await gw.command(d.id, field, val, { by: state.account.name });
    const box = $('cmd-result');
    if (res.ok) {
      if (field === 'baseRate') { d.state.baseRate = val; d.physio.hrTarget = Math.max(d.physio.hrTarget, val); }
      if (field === 'basal') d.state.basal = val;
      box.innerHTML = `<div class="said" style="margin-top:14px"><h3>Applied</h3>
        <p>${esc(field)} set to ${val}. Written to the audit chain as row ${res.seq}.</p></div>`;
      toast('ok', 'Command applied', `${field} → ${val}`);
    } else {
      box.innerHTML = `<div class="said attn" style="margin-top:14px"><h3>Refused at ${esc(res.stage)} · ${esc(res.code)}</h3>
        <p>${esc(res.detail)} The device never received the request; the attempt is in the audit chain.</p></div>`;
      toast('bad', 'Command refused', res.detail);
    }
  }

  async function verifyChain() {
    const r = await gw.ledger.verify();
    state.chainResult = r;
    rerender();
    toast(r.ok ? 'ok' : 'bad', r.ok ? 'Chain verified' : 'Chain broken', r.ok ? `${r.rows} rows` : `first bad row ${r.badSeq}`);
  }
  async function tamperChain() {
    const rows = gw.ledger.rows;
    const i = rows.findIndex(r => r.type === 'TELEMETRY_BATCH' || r.type === 'SECURITY_REJECT');
    if (i < 0) return toast('warn', 'Nothing to edit yet', 'Wait for telemetry batches or a refusal to appear.');
    rows[i].payload = Object.assign({}, rows[i].payload, { packets: 999, edited: true });
    state.ledgerTampered = true; state.chainResult = null;
    toast('bad', 'Row edited directly in storage', `Row ${rows[i].seq} rewritten. Now verify the chain.`);
    rerender();
  }

  boot();
})();
