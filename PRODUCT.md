# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: a faculty / evaluation panel watching a live capstone demonstration of CardioChain on a projector or large screen, from across a room. The presenter (one of the authors) drives the console while wearing the ECG electrodes. Secondary: the author team at the bench, debugging the ESP32 + AD8232 hardware and the gateway.

Inside the product there are three role-scoped audiences, all kept: patient (sees only their own devices, plain language), clinician (caseload, device register, remote programming, security review, audit), and security desk (live pipeline, attack drills, audit chain, key recovery).

## Product Purpose

CardioChain is a benchtop research prototype for a BMS College of Engineering IEEE paper: "CardioChain: A Layered Trust Architecture for Authenticated, Tamper-Evident Telemetry and Adversarial Validation in Connected Cardiac Implants". It shows, live, that a clinical gateway can answer four separate questions about every telemetry frame (who sent it, is the heart signal current, was it read or changed, can the audit trail be trusted), each with its own control. Success in the demo: the panel sees a real heartbeat from the presenter, sees every packet clear G1 to G9, sees every attack refused at the gate that owns it, and sees the audit chain expose an edit.

## Positioning

A real ECG from a real person drives real WebCrypto (ECDSA P-256 identity, ECDHE-P256, HKDF-SHA256, AES-GCM-128) through a cheapest-first nine-gate pipeline. Physiology is liveness evidence bound into the associated data, never a key. "Chain" means a SHA-256 hash chain, not blockchain.

## Operating Context

- Hardware: ESP32-WROOM DevKit + AD8232 single-lead front end, streaming 250 Hz samples over USB serial (CP2102, `/dev/cu.usbserial-*` on macOS). `-1` = leads off. Lead I electrodes (RA/LA wrists or chest, RL reference).
- Browser: Chrome or Edge on `http://localhost` (Web Serial + Web Crypto), or any browser through the local bridge. Live hardware on port 8000; bannered simulation fleet on port 8001. The presenter's machine is now a Mac (`start_mac.command`); Windows `.bat` launchers remain.
- A separate attacker window (`attacker.html`) holds no keys and talks to the gateway over BroadcastChannel; it fires 13 drills.
- Run on a laptop on battery during the demo (safety and mains hum).

## Capabilities and Constraints

- Gates G1–G9 with refusal codes E01–E09 (enrolled device, handshake signature, session, counter, nonce, freshness, AEAD tag, schema/range, command policy).
- Freshness record e = (k beats, mean RR µ, SD σ, newest-peak age a, quality q) over the last 8 s; revised score s′ = g_k·g_rr·g_a·g_q′·g_w, accept at τ = 0.6, a ≤ 4 s, record unseen.
- Ledger: SHA-256 hash chain, telemetry batched per 10 packets, refusals and commands per row.
- Recovery: 256-bit key, Shamir (2,3) over GF(2⁸) with hash commitment.
- Accounts: PBKDF2-SHA-256; clinician sign-up checks hospital domain, council register and a one-time code.
- Static HTML/CSS/JS with no build step: `web/index.html` + `cc.css` + `cc-engine.js` + `cc-app.js`, `attacker.html`, self-hosted fonts in `web/fonts/`. Served by `tools/serve.py` (live :8000, simulation :8001, optional SSE serial bridge); runs offline.
- Firmware v3 sends one sample per line at 250 Hz (`-1` = leads off) plus a `#S lop= lon= min= max= mean= pwr=` status line once a second, and powers the AD8232 from GPIO25, which switches itself off on a short; the console’s Electrode check and `tools/cc_selftest.py` read it.

## Brand Commitments

- Name: CardioChain. Keep the seeded demo data unchanged: patients Ananya Rao / Rahul Menon / Fatima Sheikh, Dr. Meera Iyer, KMC/NMC register numbers, MRNs, and demo accounts (`secops@hospital.in`, `m.iyer@hospital.in`, `ananya@example.com`, password `demo1234`).
- Keep the separate attacker window and the simulation mode on :8001.
- Honest labelling: live data is never synthesised in hardware mode; simulation is always bannered. "Not a medical device."

## Evidence on Hand

- IEEE paper (5 pp): `~/Downloads/CardioChain-IEEE-paper-final-v3.pdf` — headline figures: 2,564 attacks / 0 accepted, 2.5% FRR, baselines 35–58% accepted, 21 MIT-BIH records, 95.4% live admission, 14.0 µs per packet, 89-byte packed frame / 361-byte JSON.
- Live signal from the presenter's AD8232 at demo time. No other real patient data exists; all patient identities are synthetic and must stay labelled as demonstration data.

## Product Principles

1. Every number on screen is either measured live or quoted from the paper with its source; nothing decorative pretends to be data.
2. A refusal names the gate that owned it. The panel should be able to point at G1–G9 and say which one stopped what.
3. Therapy never depends on the channel; no screen implies the network can change therapy.
4. Readable from the back of the room: the heartbeat, the verdict and the refusal count must survive a projector.

## Accessibility & Inclusion

Projector legibility is the binding constraint: large type for live readouts, high contrast, state never carried by colour alone (G-codes and words accompany every pass/refuse).
