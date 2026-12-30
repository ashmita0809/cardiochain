#!/bin/bash
# CardioChain — double-click on macOS. Serves the console and opens Chrome.
#   live hardware : http://localhost:8000/   (ECG from the AD8232 only)
#   simulation    : http://localhost:8001/   (bannered synthetic fleet)
#   attacker      : http://localhost:8002/   (separate attacker website)
cd "$(dirname "$0")"
python3 -c "import serial" 2>/dev/null || python3 -m pip install --user --quiet pyserial
python3 tools/serve.py &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 1
open -a "Google Chrome" "http://localhost:8000/" "http://localhost:8002/" 2>/dev/null || open "http://localhost:8000/" "http://localhost:8002/"
echo "Close this window (or press Ctrl+C) to stop the server."
wait $SERVER
