#!/usr/bin/env python3
"""CardioChain hardware self-test (macOS / Linux / Windows).

Reads the running cardiochain_ecg firmware for a few seconds and reports, wire
by wire, what the stream proves. Nothing is flashed. Close the browser's ECG
connection first: only one program can hold the serial port.

  python3 tools/cc_selftest.py                 # auto-detect the port, 6 s
  python3 tools/cc_selftest.py --seconds 10 --port /dev/cu.usbserial-0001

v2 firmware prints a '#S' status line every second with the share of samples
where LO+ / LO- was high and the raw ADC min/max/mean, which is what lets this
test name the wire or electrode at fault. v1 firmware only gives samples/-1.
"""
import argparse
import glob
import re
import statistics
import sys
import time

try:
    import serial
except ImportError:
    sys.exit('pyserial is missing:  pip3 install --user pyserial')

PATTERNS = ['/dev/cu.usbserial-*', '/dev/cu.SLAB_USBtoUART*', '/dev/cu.wchusbserial*',
            '/dev/cu.usbmodem*', '/dev/ttyUSB*', '/dev/ttyACM*']
STATUS = re.compile(r'^#S lop=(\d+) lon=(\d+) min=(\d+) max=(\d+) mean=(\d+)(?: pwr=(\w+))?')


def find_port():
    for p in PATTERNS:
        hits = sorted(glob.glob(p))
        if hits:
            return hits[0]
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', default=None)
    ap.add_argument('--seconds', type=float, default=6.0)
    ap.add_argument('--reset', action='store_true', help='pulse reset first to catch the banner')
    a = ap.parse_args()

    port = a.port or find_port()
    rows = []

    def rec(name, ok, detail):
        rows.append(('PASS' if ok is True else 'FAIL' if ok is False else 'INFO', name, detail))

    rec('Board present on a serial port', bool(port), port or 'no /dev/cu.usbserial-* device')
    if not port:
        return report(rows)
    try:
        sp = serial.Serial(port, 115200, timeout=0.3)
    except Exception as e:
        rec('Open serial port', False, 'busy or unavailable (close Chrome/Arduino monitor): %s' % e)
        return report(rows)
    if a.reset:
        sp.dtr = False; sp.rts = True; time.sleep(0.15); sp.rts = False
    else:
        time.sleep(0.1); sp.reset_input_buffer()

    lines, t0 = [], time.time()
    while time.time() - t0 < a.seconds:
        raw = sp.readline()
        if raw:
            lines.append((time.time() - t0, raw.decode('ascii', 'replace').strip()))
    sp.close()

    banner = next((l for _, l in lines if l.startswith('CARDIOCHAIN')), None)
    rec('Firmware banner', None if banner is None else True, banner or 'not seen (use --reset to catch it)')
    nums = [(t, int(l)) for t, l in lines if re.fullmatch(r'-?\d+', l)]
    off = sum(1 for _, v in nums if v < 0)
    data = [v for _, v in nums if v >= 0]
    span = (nums[-1][0] - nums[0][0]) if len(nums) > 2 else 0
    rate = round(len(nums) / span) if span else 0
    rec('Sample stream at ~250 Hz', 200 <= rate <= 300, '%d lines/s, %d samples, %d leads-off' % (rate, len(data), off))
    share = off / max(1, len(nums))
    rec('Electrodes in contact', share < 0.1,
        '%d%% of samples flagged leads-off%s' % (round(share * 100),
        '' if share < 0.1 else ' -> GND and LO+ wired? fresh pads on? 3.5 mm plug fully in?'))

    ms = [m for m in (STATUS.match(l) for _, l in lines) if m]
    st = [tuple(map(int, m.groups()[:5])) for m in ms]
    pwr = [m.group(6) for m in ms if m.group(6)]
    if st:
        lop = statistics.mean(s[0] for s in st); lon = statistics.mean(s[1] for s in st)
        mn = min(s[2] for s in st); mx = max(s[3] for s in st); mean = int(statistics.mean(s[4] for s in st))
        rec('Status lines', True, '%d status lines%s' % (len(st), ' (v3: sensor power on GPIO25)' if pwr else ''))
        overload = 'overload' in pwr
        if pwr:
            rec('Sensor power (AD8232 3.3V -> GPIO25)', not overload,
                'GPIO25 sagged and was switched off: the module\'s 3.3V and GND are shorted, or its 3.3V and GND wires '
                'are swapped. Swap them at the module (safe on GPIO25); if it still says overload, the module is damaged'
                if overload else 'GPIO25 holds 3.3 V (or the 3.3V wire is on 3V3 and GPIO25 is empty)')
        pinned_hi = mean > 3900
        no_gnd = pinned_hi and lop >= 95 and lon >= 95
        # An unpowered module leaves its outputs floating: LO+/LO- flicker and OUTPUT swings rail to rail with hum.
        floating = not overload and 20 <= lop <= 80 and 20 <= lon <= 80 and (mx - mn) > 1500
        rec('3V3 + GND power the AD8232', not (mx < 50 or pinned_hi or floating or overload),
            'ADC %d..%d, mean %d%s' % (mn, mx, mean,
            ' -> OUTPUT is stuck at the 3.3 V rail: the module has supply but no working ground' if pinned_hi
            else ' -> LO+/LO- flicker and OUTPUT swings rail to rail: the module has no power. '
                 'Connect AD8232 3.3V to GPIO25' if floating
            else ' -> no power while GPIO25 is switched off' if overload
            else ' (all ~0 = no power; stuck near 4095 = no ground)'))
        # Without power or ground every AD8232 pin floats, so these three rows say nothing about their own wires.
        blind = no_gnd or floating or overload
        why = 'GND is connected' if no_gnd else 'the sensor has power'
        rec('OUTPUT -> GPIO34 moves', None if blind else (mx - mn) > 30,
            'cannot judge until %s' % why if blind else
            'swing %d counts in a second (a flat value means OUTPUT is not on GPIO34)' % (mx - mn))
        rec('LO+ -> GPIO32 (RA/LA electrode contact)', None if blind else lop < 10,
            'LO+ high %d%% of the time%s' % (lop, ' (cannot judge until %s)' % why if blind else
            '' if lop < 10 else ' -> check the LO+ wire, then the electrode on the + input'))
        rec('LO- -> GPIO33 (RA/LA electrode contact)', None if blind else lon < 10,
            'LO- high %d%% of the time%s' % (lon, ' (cannot judge until %s)' % why if blind else
            '' if lon < 10 else ' -> check the LO- wire, then the electrode on the - input'))
        if lop >= 95 and lon < 10:
            rec('Diagnosis', None, 'LO+ is stuck high while LO- is fine: LO+ wire missing/floating, or one pad has no contact')
        if no_gnd:
            rec('Diagnosis', None, 'Every AD8232 output sits at 3.3 V: no working ground. With USB unplugged, wire AD8232 GND to a pin '
                'printed GND (38-pin board: 6th pin from V5, between G13 and G12; the pin beside 3V3 is EN, the reset pin). '
                'If the red power LED goes out when you plug USB back in, the module\'s 3.3V and GND are joined '
                '(solder bridge, shared breadboard row, or the 3.3V wire on the GND pin); put its 3.3V wire on GPIO25 '
                'instead of 3V3 and this test names the fault without the board switching off')
        elif lop >= 95 and lon >= 95:
            rec('Diagnosis', None, 'Both leads report off: pads not on skin, cable not fully in the 3.5 mm jack, or no GND wire')
    else:
        rec('Status lines', None, 'none (v1 firmware): only samples/-1 are available; flash firmware/cardiochain_ecg for per-wire detail')

    if len(data) > 250:
        sd = statistics.pstdev(data)
        rec('Live ECG variation', sd > 8, 'samples %d, sd %.1f counts, range %d..%d' % (len(data), sd, min(data), max(data)))
    else:
        rec('Live ECG variation', None, 'not enough on-contact samples; attach all three electrodes and sit still')
    report(rows)


def report(rows):
    w = max(len(r[1]) for r in rows)
    print('\n================ CardioChain self-test ================')
    for res, name, detail in rows:
        print('%-4s  %-*s  %s' % (res, w, name, detail))
    p = sum(r[0] == 'PASS' for r in rows); f = sum(r[0] == 'FAIL' for r in rows)
    print('\n%d PASS  %d FAIL  ->  %s' % (p, f, 'OVERALL PASS' if f == 0 else 'see FAIL rows'))


if __name__ == '__main__':
    main()
