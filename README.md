# CardioChain: implantable-device trust console (capstone)

An ESP32 + AD8232 single-lead ECG streams a real heart signal over USB. The browser reads it
(Web Serial, or the local bridge), runs the paper's Algorithm 1 R-peak detector and revised
freshness score s′, seals each one-second telemetry packet with real WebCrypto
(ECDSA P-256 identity, ECDHE-P256 → HKDF-SHA256 → AES-GCM-128), and a nine-gate gateway (G1–G9)
verifies it before anything is charted. A separate attacker website (its own port, no keys) fires 13
drills through the server relay; every one is refused at the gate that owns it.

## Folder layout

| Path | What it is |
|---|---|
| `web/index.html` | The CardioChain console (shell). `cc.css` styles, `cc-app.js` views, `cc-engine.js` crypto/gateway/ledger/Algorithm 1 |
| `web/wiring.html` | **Wiring test** (no sign-in): every wire, the AD8232 and the three pads, live once a second. `wiring.js` judges the stream |
| `web/attacker.html` | Attacker website. Served alone on :8002 and reaches the live console only through the server relay; the simulation console still opens it as a popup |
| `web/fonts/` | Self-hosted Archivo + JetBrains Mono, so the console works offline at the venue |
| `firmware/cardiochain_ecg/` | **Production firmware v3.** 250 Hz samples, `-1` = leads off, a `#S` electrode status line once a second, protected sensor supply on GPIO25 |
| `firmware/test_01_blink/` | Test 1: toolchain and upload work (no sensor needed) |
| `firmware/test_02_adc_leadsoff/` | Test 2: human-readable AD8232 wiring diagnostics |
| `firmware/wiring_diag/` | Machine-readable per-pin diagnostic |
| `tools/serve.py` | Local server: live console on :8000, simulation on :8001, attacker website on :8002, the relay between them, optional serial bridge |
| `tools/cc_selftest.py` | Mac/Linux/Windows self-test: reads the board and reports wire by wire |
| `tools/cc_selftest.ps1` | Older Windows self-test (flashes via arduino-cli) |
| `start_mac.command` | **macOS**: double-click to start the server and open Chrome |
| `start_live.bat`, `start_simulation.bat` | Windows equivalents |

## Two modes (same files, chosen by port)

- **:8000 LIVE HARDWARE.** One device (CC-ICM-2210) fed **only** by the AD8232. Nothing is
  synthesised: with no sensor the strip is flat and no packets are sent. Rate, R-R regularity
  and SDNN come from the measured beats; no rhythm diagnosis is made.
- **:8001 SIMULATION.** Four modelled implants with synthetic signals under an amber
  **SIMULATION MODE** banner. Rehearsal or a clearly labelled fallback; never present it as measured data.

## Wiring (ESP32-WROOM DevKit ↔ AD8232). Match by the printed LABEL, not by position

| AD8232 | ESP32 | |
|---|---|---|
| GND | GND | ground return. Without it nothing reads (every sample shows leads-off) |
| 3.3V | **GPIO25** (or 3V3; never 5V / VIN) | supply. GPIO25 is a protected supply, see below |
| OUTPUT | GPIO34 | the ECG (ADC1 channel 6) |
| LO− | GPIO33 | − input (RA) lead-off flag |
| LO+ | GPIO32 | + input (LA) lead-off flag |
| SDN | leave unconnected | |

**Why GPIO25 for 3.3V.** The AD8232 draws about 0.17 mA, which a GPIO supplies easily, but a GPIO
can only push a few mA. Firmware v3 drives GPIO25 high, reads it back, and switches it off within
~12 ms if it sags. A shorted module, or swapped 3.3V/GND wires, then shows as `pwr=overload` in the
self-test and **Sensor power overload** in the console, and the ESP32 stays on. On 3V3 the same fault
pulls the whole board down and its red LED goes out.

**Which ESP32 hole is GND.** On the 38-pin board (V5 at the top of one header, 3V3 at the bottom), GND
on that side is the **6th pin from V5, between G13 and G12**. The pin beside 3V3 is **EN**, the reset pin:
a wire from GND to EN holds the ESP32 in reset, which looks like the board switched off while its red
LED stays lit. (On the smaller 30-pin board, GND does sit beside 3V3, which is where the mix-up comes from.)
The other header has GND at its far corner and between G19 and G21.

**Unplug USB before changing any wire.** If the ESP32's red power LED goes out the moment a wire goes in,
3V3 is touching GND somewhere:
- On a breadboard each numbered 5-hole row is one wire. **Every AD8232 pin must sit in its own row.**
  If the header runs along one strip, every pin is shorted together. Female-to-female jumpers
  straight onto the pins avoid the breadboard entirely.
- The pin order on most boards is GND · 3.3V · OUTPUT · LO− · LO+ · SDN. A wire one pin off puts
  3.3V on GND. Read the silkscreen.
- Bring-up order: no sensor wires → GND only → add 3.3V → OUTPUT → LO− → LO+, plugging in after each.
  If it dies on 3.3V, the module's 3.3V and GND are bridged.
- With a multimeter (power off): AD8232 GND to 3.3V must **not** beep.

## Electrodes (the part that usually fails)

- **Fresh gel pads.** Ag/AgCl pads dry out within a day once the pack is open; reused pads are
  the most common cause of "leads off" or a noisy trace.
- **Clean, dry skin.** Wipe with alcohol, let it dry, no lotion; avoid hair.
- **Placement, Lead I:** RA (red) inside right wrist or just below the right collarbone; LA
  (yellow) the same on the left; RL (green) right ankle or lower right ribs. Chest placement gives
  a 2–3× larger QRS than wrists and much less arm-muscle noise; use it if the wrists are weak.
- Push the 3.5 mm plug **fully** into the AD8232 jack, and click every snap onto its pad.
- Sit still, arms relaxed and supported; unplug the laptop charger (safety and mains hum).
- Quick hardware check: with the pads off, touch all three snaps together. The leads-off flags clear.
- If RA and LA are swapped the QRS is upside down; the console detects this and corrects it,
  and the Electrode check says so.

The **Electrode check** panel on the Live pipeline names the fault: which lead (LO+ or LO−) reports
off, ADC range and clipping, QRS amplitude against the 0.1 mV floor, noise, polarity and contact
quality q. Per-lead detail needs firmware v2.

## Run it (macOS)

1. Plug in the ESP32. macOS has the CP2102 driver built in; the board appears as `/dev/cu.usbserial-*`.
2. Double-click **`start_mac.command`** (installs pyserial on first run, starts the server, opens Chrome).
   Or in a terminal: `python3 tools/serve.py`
3. In **Chrome** at `http://localhost:8000/`, sign in `secops@hospital.in` / `demo1234`.
4. **Connect ECG board** → pick *CP2102 USB to UART* (usbserial). Or **Use bridge**, which needs no
   picker and works in any browser.
5. Only one program can hold the port: close the Arduino Serial Monitor, the self-test, or the other
   connection method first.

**Wrist bench test.** With electrodes on the wrists the ECG is usually too weak or noisy for G6's heartbeat
check, so every packet is refused and nothing reaches the patient or clinician screens. On **Live pipeline**,
press **Wrist bench test: off** to switch it on. G6 then accepts a packet when the electrodes report live contact
(contact quality q over 0.5), without a clean heartbeat. Every screen carries a banner, G6 shows *bench pass*,
the audit chain counts bench-accepted packets, and no heart rate is reported unless a clean beat exists. Stale,
frozen and replayed signals are still refused (the E06 drills still pass). Switch it off for the real demo.

Wiring test in the browser, no sign-in and no terminal: open `http://localhost:8000/wiring.html` while the
server runs. It connects through the bridge by itself, draws the ESP32 → AD8232 wiring and the three pads,
turns each wire green once the stream proves it, keeps a 60-second flicker history, and shows the raw
trace (or the trace with mains hum removed).

Self-test (no flashing; close the browser connection first):

```bash
python3 tools/cc_selftest.py --reset
```

## Flashing the firmware (macOS)

`arduino-cli` is installed at `~/.local/bin/arduino-cli` with the `esp32:esp32` core.

```bash
~/.local/bin/arduino-cli compile --fqbn esp32:esp32:esp32 --build-property "tools.ctags.pattern=/usr/bin/true" firmware/cardiochain_ecg
```

```bash
~/.local/bin/arduino-cli upload -p /dev/cu.usbserial-0001 --fqbn esp32:esp32:esp32 firmware/cardiochain_ecg
```

The `tools.ctags.pattern` override is needed on Apple Silicon without Rosetta: Arduino's bundled
`ctags` is Intel-only, and it only generates function prototypes, which these sketches don't need.

If upload stalls at *Connecting…*, hold **BOOT** on the ESP32 until it starts writing.

## Demo script

1. **Live pipeline**: the printout header shows the measured rate; the Lead I strip prints in real units
   (25 mm/s, 10 mm/mV) with Algorithm 1's R-peak ticks; under each second a bracket shows that packet's
   verdict. The **Freshness record** panel shows s′ = g_k · g_rr · g_a · g_q′ · g_w computed on the signal.
2. Peel one electrode: the strip prints **LEADS OFF** and G6 refuses with **E06**. Press it back and it recovers.
3. Open the **attacker website** at http://localhost:8002 beside the console, then **Run the full campaign**: 13 attacks, 0 accepted,
   each landing as a red stamp on the strip at the gate that stopped it. Click any bracket or stamp to read its G1–G9 trail.
4. **Audit chain**: edit a row, verify, and the chain names the broken row.

## Troubleshooting

| Symptom | Fix |
|---|---|
| No `/dev/cu.usbserial-*` | Data-capable USB cable (many are charge-only); try another port |
| Upload "No serial data received" | Hold **BOOT** while it says *Connecting…* |
| ESP32 dies when a wire is attached | 3V3↔GND short; see Wiring above |
| Always "leads off" with pads on | Missing GND or LO+ wire; dry pads; plug not fully in. The Electrode check names the lead |
| Beats missed / rate jumps | Weak signal (move to chest), muscle noise (relax arms), charger plugged in |
| Port picker empty / "port is busy" | The bridge, the self-test, the Arduino monitor or another tab holds the port |
| "no Web Serial support" | Use Chrome/Edge on `http://localhost`, or **Use bridge** |

*Benchtop research prototype, not a medical device. Use only on yourself.*
