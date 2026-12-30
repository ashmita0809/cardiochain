@echo off
rem CardioChain - LIVE HARDWARE console (ECG from the AD8232 only) on :8000,
rem simulation copy on :8001, attacker website on :8002. Open Chrome or Edge at http://localhost:8000/
echo Starting CardioChain on http://localhost:8000/ (live) and :8001 (simulation)  (Ctrl+C to stop)
python "%~dp0tools\serve.py"
