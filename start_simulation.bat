@echo off
rem CardioChain - SIMULATION console (synthetic data, bannered "SIMULATION MODE").
rem The same server also serves the live console on :8000.
echo Starting CardioChain; open http://localhost:8001/ for the simulation  (Ctrl+C to stop)
python "%~dp0tools\serve.py"
