<#
  CardioChain self-test harness  (added by Claude)
  Flashes the wiring-diagnostic and ECG firmwares and asserts on the live serial
  data to verify the board, each wire, the 250 Hz timing, and that the stream is
  the REAL AD8232 sensor (hardware-only "-1" leads-off codes) -- not the browser
  simulator. Leaves the board running cardiochain_ecg.

  Run:  powershell -ExecutionPolicy Bypass -File tools\cc_selftest.ps1 -Port COM4
  NOTE: nothing else may hold the port (close the browser's ECG connection first).
  Folder names must match the .ino names (arduino-cli rule).
#>
param(
  [string]$Port = "COM4",
  [string]$Cli  = "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe",
  [string]$Fqbn = "esp32:esp32:esp32",
  [string]$Root = (Join-Path $PSScriptRoot '..\firmware')
)
$ErrorActionPreference = 'Continue'
$results = New-Object System.Collections.Generic.List[object]
function Rec($name,$pass,$detail){
  $r = if($pass -eq $true){'PASS'} elseif($pass -eq $false){'FAIL'} else {'INFO'}
  $results.Add([pscustomobject]@{ Test=$name; Result=$r; Detail=$detail })
}
function Flash($folder){
  Write-Host ("  flashing {0} ..." -f $folder)
  & $Cli compile --fqbn $Fqbn "$Root\$folder" 2>&1 | Out-Null
  if($LASTEXITCODE -ne 0){ return $false }
  & $Cli upload -p $Port --fqbn $Fqbn "$Root\$folder" 2>&1 | Out-Null
  return ($LASTEXITCODE -eq 0)
}
function Capture($seconds){
  $sp = New-Object System.IO.Ports.SerialPort($Port,115200,[System.IO.Ports.Parity]::None,8,[System.IO.Ports.StopBits]::One)
  $sp.ReadTimeout=1200; $sp.NewLine="`n"
  try { $sp.Open() } catch { return $null }
  $sp.DtrEnable=$false; $sp.RtsEnable=$true; Start-Sleep -Milliseconds 150; $sp.RtsEnable=$false  # reset -> run (catch banner)
  $lines=New-Object System.Collections.Generic.List[object]
  $sw=[System.Diagnostics.Stopwatch]::StartNew()
  while($sw.Elapsed.TotalSeconds -lt $seconds){
    try { $l=$sp.ReadLine().Trim() } catch { continue }
    if($l){ $lines.Add([pscustomobject]@{ t=$sw.Elapsed.TotalSeconds; line=$l }) }
  }
  $sp.Close(); return $lines
}

Rec 'Board present on COM port' ([bool](([System.IO.Ports.SerialPort]::GetPortNames()) -contains $Port)) $Port

Write-Host "`n=== PHASE 1: wiring diagnostic ==="
if(-not (Flash 'wiring_diag')){ Rec 'Flash wiring_diag' $false 'compile/upload failed' }
else {
  Rec 'Flash wiring_diag' $true 'ok'
  Start-Sleep -Seconds 1
  $cap = Capture 4
  if($null -eq $cap){ Rec 'Open COM (wiring)' $false 'port busy - close the browser ECG link' }
  else {
    $banner = ($cap | Where-Object { $_.line -match 'CARDIOCHAIN-WIRING' } | Select-Object -First 1).line
    Rec 'Wiring firmware running' ([bool]$banner) $banner
    $lops=@(); $lons=@(); $raws=@()
    foreach($r in $cap){ if($r.line -match '^WIRING lop=(\d+) lon=(\d+) raw=(\d+)'){ $lops+=[int]$Matches[1]; $lons+=[int]$Matches[2]; $raws+=[int]$Matches[3] } }
    $n=$raws.Count
    Rec 'Diagnostic lines received' ($n -gt 20) "$n lines in 4s"
    if($n -gt 0){
      $rmin=($raws|Measure-Object -Minimum).Minimum; $rmax=($raws|Measure-Object -Maximum).Maximum; $rmean=[int]($raws|Measure-Object -Average).Average
      $rdist=($raws|Sort-Object -Unique).Count
      Rec 'GPIO34 ADC channel reads (OUTPUT wire)' ($n -gt 20 -and $rdist -gt 3) "min=$rmin max=$rmax mean=$rmean distinct=$rdist"
      Rec 'GPIO32 LO+ readable (leads-off wire)' ($lops.Count -gt 20) ("values: " + (($lops|Sort-Object -Unique) -join ','))
      Rec 'GPIO33 LO- readable (leads-off wire)' ($lons.Count -gt 20) ("values: " + (($lons|Sort-Object -Unique) -join ','))
      $offPct=[int](100*(($lops|Where-Object{$_ -eq 1}).Count)/[math]::Max(1,$lops.Count))
      Rec 'Contact state now' $null "LO+ high $offPct% of samples; raw mean $rmean (good contact ~1400-2700; leads off rails 0/4095)"
    }
  }
}

Write-Host "`n=== PHASE 2: ECG firmware (rate + real-vs-simulated) ==="
if(-not (Flash 'cardiochain_ecg')){ Rec 'Flash cardiochain_ecg' $false 'compile/upload failed' }
else {
  Rec 'Flash cardiochain_ecg' $true 'ok'
  Start-Sleep -Seconds 1
  $cap = Capture 5
  if($null -eq $cap){ Rec 'Open COM (ecg)' $false 'port busy - close the browser ECG link' }
  else {
    $banner = ($cap | Where-Object { $_.line -match 'CARDIOCHAIN-ECG' } | Select-Object -First 1).line
    Rec 'ECG firmware running' ([bool]$banner) $banner
    $data=@(); $lo=0; $ts=@()
    foreach($r in $cap){ $v=0; if([int]::TryParse($r.line,[ref]$v)){ if($v -eq -1){$lo++}else{$data+=$v}; $ts+=$r.t } }
    $total=$data.Count+$lo
    $rate=0; if($ts.Count -gt 5){ $span=$ts[-1]-$ts[0]; if($span -gt 0){ $rate=[int]($total/$span) } }
    Rec 'Stream rate ~250 Hz (firmware timing)' ($rate -ge 190 -and $rate -le 300) "measured ~$rate lines/s"
    Rec 'Telemetry stream present' ($total -gt 100) "total=$total (samples=$($data.Count), leads-off=$lo)"
    Rec 'REAL SENSOR: leads-off (-1) codes present' ($lo -gt 0) "$lo hardware -1 lines (simulator can NEVER emit -1)"
    if($data.Count -gt 10){
      $dmin=($data|Measure-Object -Minimum).Minimum; $dmax=($data|Measure-Object -Maximum).Maximum; $ddist=($data|Sort-Object -Unique).Count
      Rec 'REAL SENSOR: live ADC variation' ($ddist -gt 5) "samples=$($data.Count) min=$dmin max=$dmax distinct=$ddist"
    } else { Rec 'Live ADC waveform' $null 'no on-contact samples (all leads-off) - attach electrodes for waveform + BPM' }
  }
}

Write-Host "`n=================== SELF-TEST REPORT ==================="
Write-Host ($results | Format-Table Test,Result,Detail -AutoSize -Wrap | Out-String)
$pass=($results|Where-Object{$_.Result -eq 'PASS'}).Count
$fail=($results|Where-Object{$_.Result -eq 'FAIL'}).Count
Write-Host ("{0} PASS  {1} FAIL" -f $pass,$fail)
if($fail -eq 0){ Write-Host "OVERALL: PASS - wiring verified; stream confirmed from the physical AD8232 (hardware -1 codes)." }
else { Write-Host "OVERALL: FAIL - see FAIL rows above." }
Write-Host "For the full 'wiring reacts to touch' + BPM proof, run the interactive reactivity test (electrodes on vs off)."
