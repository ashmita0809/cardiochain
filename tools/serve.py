#!/usr/bin/env python3
"""CardioChain local server (macOS / Linux / Windows).

Serves web/ on three loopback ports:
  http://localhost:8000/  LIVE HARDWARE  (ECG from the AD8232 only)
  http://localhost:8001/  SIMULATION     (bannered synthetic fleet)
  http://localhost:8002/  ATTACKER       (the adversary console, on its own address)

The attacker console and the live gateway console never share a page or an origin:
:8002 serves only attacker.html, its fonts and the relay; :8000 never serves attacker.html.
They meet only on the relay, the way an adversary meets a real link:
  POST /relay/send           {"channel": "live"|"sim", "to": "gateway"|"attacker", "msg": {...}}
  GET  /relay/stream?role=gateway|attacker&channel=live|sim   -> text/event-stream, one JSON message per event
  GET  /relay/status?channel=live|sim                         -> who is listening, and the attacker port

It also offers an optional serial bridge for browsers without Web Serial:
  GET /bridge/status  -> {"available": true|false, "port": "/dev/cu.usbserial-0001"}
  GET /bridge/stream  -> text/event-stream; each event is a batch of raw lines
                         from the ESP32, joined by "|"
The bridge opens the port only while a page is listening and releases it as
soon as the last listener goes away, so Web Serial in Chrome can still claim
the board whenever the bridge is idle. Only one program can hold the port.

Usage:  python3 tools/serve.py [--port 8000] [--sim-port 8001] [--attack-port 8002] [--serial /dev/cu.xxx]
Needs:  pyserial for the bridge (pip3 install --user pyserial); serving works without it.
"""
import argparse
import glob
import json
import os
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

try:
    import serial  # pyserial
except ImportError:
    serial = None

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web')
PATTERNS = ['/dev/cu.usbserial-*', '/dev/cu.SLAB_USBtoUART*', '/dev/cu.wchusbserial*',
            '/dev/cu.usbmodem*', '/dev/ttyUSB*', '/dev/ttyACM*']


def find_port(forced):
    if forced:
        return forced if (os.path.exists(forced) or forced.upper().startswith('COM')) else None
    for p in PATTERNS:
        hits = sorted(glob.glob(p))
        if hits:
            return hits[0]
    return None


class Hub:
    """One reader thread per open port, fanned out to every listening page."""

    def __init__(self, forced):
        self.forced = forced
        self.lock = threading.Lock()
        self.listeners = []
        self.thread = None
        self.port_name = None
        self.error = ''

    def subscribe(self):
        q = {'buf': [], 'cv': threading.Condition()}
        with self.lock:
            self.listeners.append(q)
            if not self.thread or not self.thread.is_alive():
                self.thread = threading.Thread(target=self._run, daemon=True)
                self.thread.start()
        return q

    def unsubscribe(self, q):
        with self.lock:
            if q in self.listeners:
                self.listeners.remove(q)

    def _publish(self, lines):
        with self.lock:
            targets = list(self.listeners)
        for q in targets:
            with q['cv']:
                q['buf'].extend(lines)
                if len(q['buf']) > 5000:
                    del q['buf'][:-5000]
                q['cv'].notify()

    def _run(self):
        name = find_port(self.forced)
        self.port_name = name
        if serial is None or not name:
            self.error = 'pyserial missing' if serial is None else 'no ESP32 serial port found'
            self._publish(['#BRIDGE error=' + self.error.replace(' ', '_')])
            return
        try:
            sp = serial.Serial(name, 115200, timeout=0.05)
        except Exception as e:  # port busy (Chrome holds it) or unplugged
            self.error = str(e)
            self._publish(['#BRIDGE error=port_busy_or_unavailable'])
            return
        self.error = ''
        self._publish(['#BRIDGE open=' + name])
        pending = b''
        idle_since = None
        try:
            while True:
                with self.lock:
                    n = len(self.listeners)
                if n == 0:
                    idle_since = idle_since or time.time()
                    if time.time() - idle_since > 1.5:
                        break
                else:
                    idle_since = None
                chunk = sp.read(4096)
                if not chunk:
                    continue
                pending += chunk
                *done, pending = pending.split(b'\n')
                if done:
                    self._publish([d.decode('ascii', 'replace').strip() for d in done if d.strip()])
        except Exception as e:
            self.error = str(e)
            self._publish(['#BRIDGE error=read_stopped'])
        finally:
            try:
                sp.close()
            except Exception:
                pass


class Relay:
    """Carries messages between the gateway console and the attacker console.
    Each page talks only to its own port; the ports share this process, so a
    message posted on :8002 reaches listeners on :8000. Nothing is stored."""

    ROLES = ('gateway', 'attacker')
    CHANNELS = ('live', 'sim')

    def __init__(self):
        self.lock = threading.Lock()
        self.listeners = {}

    def subscribe(self, channel, role):
        q = {'buf': [], 'cv': threading.Condition()}
        with self.lock:
            self.listeners.setdefault((channel, role), []).append(q)
        return q

    def unsubscribe(self, channel, role, q):
        with self.lock:
            group = self.listeners.get((channel, role), [])
            if q in group:
                group.remove(q)

    def count(self, channel, role):
        with self.lock:
            return len(self.listeners.get((channel, role), []))

    def publish(self, channel, role, text):
        with self.lock:
            targets = list(self.listeners.get((channel, role), []))
        for q in targets:
            with q['cv']:
                q['buf'].append(text)
                if len(q['buf']) > 500:
                    del q['buf'][:-500]
                q['cv'].notify()
        return len(targets)


# What each port may serve and say on the relay. The attacker site gets only
# its own page, fonts and the relay; the live console never serves attacker.html.
SITES = {
    'live':   {'channel': 'live', 'role': 'gateway',  'to': 'attacker'},
    'sim':    {'channel': 'sim',  'role': None,       'to': None},
    'attack': {'channel': 'live', 'role': 'attacker', 'to': 'gateway'},
}
ATTACK_FILES = ('/', '/attacker.html')


def make_handler(hub, relay, attack_port, site):
    rules = SITES[site]
    index = 'attacker.html' if site == 'attack' else None

    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, fmt, *args):
            line = str(args[0]) if args else ''
            if '/bridge/' not in line and '/relay/' not in line:
                sys.stderr.write('  %s\n' % (fmt % args))

        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            super().end_headers()

        def send_json(self, obj, code=200):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            if not self.path.startswith('/relay/send'):
                return self.send_json({'error': 'not found'}, 404)
            try:
                n = int(self.headers.get('Content-Length') or 0)
                if n > 65536:
                    return self.send_json({'error': 'too large'}, 413)
                req = json.loads(self.rfile.read(n) or b'{}')
                channel, to, msg = req.get('channel'), req.get('to'), req.get('msg')
                if channel not in Relay.CHANNELS or to not in Relay.ROLES or not isinstance(msg, dict):
                    return self.send_json({'error': 'bad message'}, 400)
                if channel != rules['channel'] or (rules['to'] and to != rules['to']):
                    return self.send_json({'error': 'not allowed from this site'}, 403)
            except (ValueError, json.JSONDecodeError):
                return self.send_json({'error': 'bad json'}, 400)
            self.send_json({'delivered': relay.publish(channel, to, json.dumps(msg))})

        def relay_stream(self):
            q = parse_qs(urlparse(self.path).query)
            role, channel = (q.get('role') or [''])[0], (q.get('channel') or ['live'])[0]
            if role not in Relay.ROLES or channel not in Relay.CHANNELS:
                return self.send_json({'error': 'bad role or channel'}, 400)
            if channel != rules['channel'] or (rules['role'] and role != rules['role']):
                return self.send_json({'error': 'not allowed from this site'}, 403)
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Connection', 'keep-alive')
            self.end_headers()
            sub = relay.subscribe(channel, role)
            try:
                self.wfile.write(b': open\n\n')
                self.wfile.flush()
                while True:
                    with sub['cv']:
                        if not sub['buf']:
                            sub['cv'].wait(timeout=1.0)
                        batch, sub['buf'] = sub['buf'], []
                    out = ''.join('data: %s\n\n' % m for m in batch) if batch else ': ping\n\n'
                    self.wfile.write(out.encode())
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                relay.unsubscribe(channel, role, sub)

        def do_GET(self):
            path = urlparse(self.path).path
            if site == 'attack' and not (path in ATTACK_FILES or path.startswith('/fonts/') or path.startswith('/relay/')):
                return self.send_json({'error': 'not found'}, 404)
            if site == 'live' and path == '/attacker.html':
                return self.send_json({'error': 'the attacker runs on its own site'}, 404)
            if self.path.startswith('/relay/stream'):
                return self.relay_stream()
            if self.path.startswith('/relay/status'):
                channel = (parse_qs(urlparse(self.path).query).get('channel') or ['live'])[0]
                return self.send_json({'gateway': relay.count(channel, 'gateway'),
                                       'attacker': relay.count(channel, 'attacker'),
                                       'attackPort': attack_port})
            if index and urlparse(self.path).path == '/':   # the attacker port opens on attacker.html
                self.path = '/' + index + (('?' + urlparse(self.path).query) if urlparse(self.path).query else '')
            if self.path.startswith('/bridge/status'):
                body = json.dumps({'available': serial is not None and find_port(hub.forced) is not None,
                                   'port': find_port(hub.forced), 'pyserial': serial is not None}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path.startswith('/bridge/stream'):
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Connection', 'keep-alive')
                self.end_headers()
                q = hub.subscribe()
                try:
                    while True:
                        with q['cv']:
                            if not q['buf']:
                                q['cv'].wait(timeout=1.0)
                            batch, q['buf'] = q['buf'], []
                        payload = '|'.join(batch) if batch else ''
                        self.wfile.write(('data: %s\n\n' % payload).encode() if payload else b': ping\n\n')
                        self.wfile.flush()
                        time.sleep(0.03)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                finally:
                    hub.unsubscribe(q)
                return
            return super().do_GET()

    return Handler


def main():
    ap = argparse.ArgumentParser(description='CardioChain local server')
    ap.add_argument('--port', type=int, default=8000, help='live hardware console port')
    ap.add_argument('--sim-port', type=int, default=8001, help='simulation console port (0 = off)')
    ap.add_argument('--attack-port', type=int, default=8002, help='attacker console port (0 = off)')
    ap.add_argument('--serial', default=None, help='serial device (default: auto-detect)')
    a = ap.parse_args()

    hub, relay = Hub(a.serial), Relay()
    site = lambda name: partial(make_handler(hub, relay, a.attack_port, name), directory=os.path.abspath(WEB))
    servers = [ThreadingHTTPServer(('127.0.0.1', a.port), site('live'))]
    if a.sim_port:
        servers.append(ThreadingHTTPServer(('127.0.0.1', a.sim_port), site('sim')))
    if a.attack_port:
        servers.append(ThreadingHTTPServer(('127.0.0.1', a.attack_port), site('attack')))
    for s in servers[1:]:
        threading.Thread(target=s.serve_forever, daemon=True).start()

    port = find_port(a.serial)
    print('CardioChain console')
    print('  live hardware : http://localhost:%d/' % a.port)
    if a.sim_port:
        print('  simulation    : http://localhost:%d/' % a.sim_port)
    if a.attack_port:
        print('  attacker      : http://localhost:%d/' % a.attack_port)
    print('  ESP32 port    : %s%s' % (port or 'not found',
                                     '' if serial else '  (pyserial missing: bridge off, Web Serial still works)'))
    print('Ctrl+C to stop.')
    try:
        servers[0].serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
