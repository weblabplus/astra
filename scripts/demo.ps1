<#
.SYNOPSIS
  End-to-end demo του ASTRA: API + ASTM/HL7 εισερχόμενα + αποστολή παραγγελίας.

.DESCRIPTION
  Ξεκινά το API, δημιουργεί demo όργανα/παραγγελίες, στέλνει αποτελέσματα μέσω του
  simulator και ελέγχει την αποστολή παραγγελίας σε client mode.
  Χρησιμοποιεί δικές του δωρεάν TCP ports και καθαρίζει παλιά demo όργανα (DEMO-*).

.PARAMETER NoBuild
  Δεν τρέχει `npm run build` πριν τη δοκιμή.

.PARAMETER ResetData
  Καθαρίζει ΟΛΑ τα δεδομένα του astra schema πριν τη δοκιμή.

.PARAMETER Cleanup
  Καθαρίζει τα δεδομένα του astra schema στο τέλος.

.EXAMPLE
  npm run demo
  npm run demo -- -ResetData
#>
param(
  [switch]$NoBuild,
  [switch]$ResetData,
  [switch]$Cleanup
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$base = 'http://127.0.0.1:3310'
$suffix = Get-Date -Format 'HHmmss'
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$apiProcess = $null
$simProcess = $null

# Ο simulator ζει πλέον σε ξεχωριστή εφαρμογή: medilab/astra-sim
$simRoot = Join-Path (Split-Path -Parent $root) 'astra-sim'
$simEntry = Join-Path $simRoot 'dist\index.js'
if (-not (Test-Path $simEntry)) {
  throw "Λείπει το build του astra-sim ($simEntry). Τρέξε: cd ..\astra-sim; npm install; npm run build"
}

function Get-FreePort([int]$start = 5300, [int]$end = 5399) {
  for ($p = $start; $p -le $end; $p++) {
    $conn = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    if (-not $conn) { return $p }
  }
  throw "Δεν βρέθηκε ελεύθερη TCP port στο $start-$end"
}

function Wait-Health([int]$seconds = 25) {
  for ($i = 0; $i -lt $seconds; $i++) {
    try {
      $h = Invoke-RestMethod -Uri "$base/api/health" -TimeoutSec 2
      if ($h.ok) { return }
    } catch { Start-Sleep -Seconds 1 }
  }
  throw "Το API δεν απάντησε σε $seconds δευτερόλεπτα."
}

function New-Instrument([hashtable]$body) {
  $json = $body | ConvertTo-Json -Depth 6
  return Invoke-RestMethod -Uri "$base/api/instruments" -Method Post -ContentType 'application/json' -Body $json
}

function New-Order([string]$instrumentId, [string]$orderCode, [string]$sampleId, [string]$name, [array]$tests) {
  $body = @{
    instrumentId = $instrumentId
    orderCode    = $orderCode
    sampleId     = $sampleId
    patient      = @{ id = "P-$suffix"; name = $name }
    tests        = $tests
  } | ConvertTo-Json -Depth 6
  return Invoke-RestMethod -Uri "$base/api/orders" -Method Post -ContentType 'application/json' -Body $body
}

function Wait-Connected([string]$instrumentId, [int]$seconds = 10) {
  for ($i = 0; $i -lt $seconds; $i++) {
    $status = Invoke-RestMethod "$base/api/status"
    $entry = $status | Where-Object { $_.instrumentId -eq $instrumentId }
    if ($entry -and $entry.state -eq 'connected') { return }
    Start-Sleep -Seconds 1
  }
  throw 'Το client-mode όργανο δεν συνδέθηκε εγκαίρως.'
}

try {
  Write-Host "`n=== ASTRA DEMO ($suffix) ===" -ForegroundColor Cyan

  if (-not $NoBuild) {
    Write-Host '→ Build…' -ForegroundColor DarkGray
    npm run build | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
  }

  if ($ResetData) {
    Write-Host '→ Reset δεδομένων astra…' -ForegroundColor DarkGray
    npm run reset | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Reset failed' }
  }

  $occupied = Get-NetTCPConnection -LocalPort 3310 -State Listen -ErrorAction SilentlyContinue
  if ($occupied) { throw 'Η port 3310 είναι ήδη σε χρήση. Σταμάτησε το άλλο API.' }

  Write-Host '→ Εκκίνηση API (port 3310)…' -ForegroundColor DarkGray
  $apiProcess = Start-Process -FilePath 'node' -ArgumentList 'dist/index.js' -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logDir 'astra-demo.out.log') `
    -RedirectStandardError (Join-Path $logDir 'astra-demo.err.log')
  Wait-Health
  Write-Host '  API ready ✓' -ForegroundColor Green

  # Παλιά demo όργανα θα κρατούσαν δεσμευμένες ports — καθαρίζονται.
  $existing = Invoke-RestMethod "$base/api/instruments"
  $stale = @($existing | Where-Object { $_.code -like 'DEMO-*' })
  foreach ($inst in $stale) {
    Invoke-RestMethod -Uri "$base/api/instruments/$($inst.id)" -Method Delete | Out-Null
  }
  if ($stale.Count -gt 0) { Write-Host "  Καθαρίστηκαν $($stale.Count) παλιά demo όργανα" -ForegroundColor DarkGray }

  $astmPort = Get-FreePort
  $hl7Port = Get-FreePort ($astmPort + 1)
  $clientPort = Get-FreePort ($hl7Port + 1)

  Write-Host '→ Δημιουργία demo οργάνων…' -ForegroundColor DarkGray
  $astm = New-Instrument @{
    code = "DEMO-ASTM-$suffix"; name = 'Alinity c1 demo'; model = 'Alinity c'
    protocol = 'ASTM'; mode = 'server'; host = '0.0.0.0'; port = $astmPort
    profile = 'abbott-alinity'; enabled = $true
  }
  $hl7 = New-Instrument @{
    code = "DEMO-HL7-$suffix"; name = 'Alinity ci demo'; model = 'Alinity ci'
    protocol = 'HL7'; mode = 'server'; host = '0.0.0.0'; port = $hl7Port
    profile = 'abbott-alinity'; enabled = $true
  }
  Write-Host "  ASTM: $($astm.id) (port $astmPort)" -ForegroundColor DarkGray
  Write-Host "  HL7 : $($hl7.id) (port $hl7Port)" -ForegroundColor DarkGray

  $orderA = New-Order $astm.id "DEMO-A-$suffix" "S-A-$suffix" 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ' @(
    @{ code = 'GLU'; name = 'Glucose' }, @{ code = 'HGB'; name = 'Hemoglobin' }
  )
  $orderH = New-Order $hl7.id "DEMO-H-$suffix" "S-H-$suffix" 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ' @(
    @{ code = 'GLU'; name = 'Glucose' }
  )

  Write-Host '→ Αποστολή αποτελεσμάτων από simulator (ASTM & HL7)…' -ForegroundColor DarkGray
  & node $simEntry --protocol astm --mode client --host 127.0.0.1 --port $astmPort `
    --sample "S-A-$suffix" --patient "P-$suffix" --name 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ' `
    --test 'GLU=95:mg/dL:70,110' --test 'HGB=17.2:g/dL:12,16:H' --repeat 1
  if ($LASTEXITCODE -ne 0) { throw 'ASTM simulator failed' }
  & node $simEntry --protocol hl7 --mode client --host 127.0.0.1 --port $hl7Port `
    --sample "S-H-$suffix" --patient "P-$suffix" --name 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ' `
    --test 'GLU=101:mg/dL:70,110:H' --repeat 1
  if ($LASTEXITCODE -ne 0) { throw 'HL7 simulator failed' }

  Write-Host '→ Δοκιμή αποστολής παραγγελίας (astra → αναλυτής, ASTM client mode)…' -ForegroundColor DarkGray
  $simProcess = Start-Process -FilePath 'node' -ArgumentList @(
    $simEntry, '--protocol', 'astm', '--mode', 'server',
    '--port', "$clientPort", '--sample', "S-SIM-$suffix", '--test', 'GLU=88:mg/dL:70,110'
  ) -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logDir 'astra-sim.out.log') `
    -RedirectStandardError (Join-Path $logDir 'astra-sim.err.log')
  Start-Sleep -Seconds 2

  $client = New-Instrument @{
    code = "DEMO-CLIENT-$suffix"; name = 'Alinity client demo'
    protocol = 'ASTM'; mode = 'client'; host = '127.0.0.1'; port = $clientPort
    profile = 'abbott-alinity'; enabled = $true
  }
  Wait-Connected $client.id

  $orderOut = New-Order $client.id "DEMO-OUT-$suffix" "S-OUT-$suffix" 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ' @(
    @{ code = 'GLU'; name = 'Glucose' }
  )
  $sent = Invoke-RestMethod -Uri "$base/api/orders/$($orderOut.id)/send" -Method Post
  if ($sent.status -ne 'sent') { throw "Η αποστολή απέτυχε: $($sent.error)" }
  Write-Host "  Παραγγελία στάλθηκε ✓ (controlId: $($sent.controlId))" -ForegroundColor Green

  # ── Έλεγχοι ────────────────────────────────────────────────
  $checks = @(
    @{ name = 'ASTM order completed'; id = $orderA.id; expected = 'completed' }
    @{ name = 'HL7 order completed';  id = $orderH.id; expected = 'completed' }
    @{ name = 'Outbound order sent';  id = $orderOut.id; expected = 'sent' }
  )
  foreach ($check in $checks) {
    $current = Invoke-RestMethod "$base/api/orders/$($check.id)"
    if ($current.status -ne $check.expected) {
      throw "$($check.name): expected $($check.expected), got $($current.status) ($($current.error))"
    }
  }

  foreach ($sample in @("S-A-$suffix", "S-H-$suffix", "S-SIM-$suffix")) {
    $found = @(Invoke-RestMethod "$base/api/results?sampleId=$sample")
    if ($found.Count -eq 0) { throw "Δεν βρέθηκαν αποτελέσματα για $sample" }
  }

  Write-Host "`n=== ΑΠΟΤΕΛΕΣΜΑΤΑ ===" -ForegroundColor Cyan
  $allResults = Invoke-RestMethod "$base/api/results?limit=100"
  $results = @($allResults | Where-Object { $_.sampleId -like "*-$suffix" })
  $results | Select-Object sampleId, testCode, value, unit, refLow, refHigh, abnormalFlag, status |
    Format-Table -AutoSize | Out-Host

  Write-Host '=== ΠΑΡΑΓΓΕΛΙΕΣ ===' -ForegroundColor Cyan
  $allOrders = Invoke-RestMethod "$base/api/orders?limit=100"
  $orders = @($allOrders | Where-Object { $_.orderCode -like "*-$suffix" })
  $orders | Select-Object orderCode, sampleId, status, controlId | Format-Table -AutoSize | Out-Host

  Write-Host '=== RUNTIME ===' -ForegroundColor Cyan
  $statuses = Invoke-RestMethod "$base/api/status"
  $statuses | Select-Object code, mode, protocol, state, peer | Format-Table -AutoSize | Out-Host

  Write-Host "`n✓ Demo OK — όλοι οι έλεγχοι πέρασαν. Logs: $logDir" -ForegroundColor Green
} finally {
  if ($simProcess -and -not $simProcess.HasExited) { Stop-Process -Id $simProcess.Id -Force }
  if ($apiProcess -and -not $apiProcess.HasExited) { Stop-Process -Id $apiProcess.Id -Force }

  if ($Cleanup) {
    Write-Host '→ Καθαρισμός δεδομένων astra…' -ForegroundColor DarkGray
    npm run reset | Out-Host
  }
}
