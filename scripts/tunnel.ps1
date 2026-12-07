<#
.SYNOPSIS
  Expose an ASTRA TCP listener (server mode) through an ngrok TCP tunnel.

.DESCRIPTION
  Ξεκινά `ngrok tcp <port>` και τυπώνει το δημόσιο endpoint (host:port) ώστε να το
  δηλώσεις στον αναλυτή. Ελέγχει ότι η θύρα ακούει τοπικά πριν ανοίξει το tunnel.

.PARAMETER Port
  Τοπική TCP θύρα του listener (default 5310).

.PARAMETER NgrokPath
  Διαδρομή του ngrok.exe (default: .tools\ngrok\ngrok.exe ή από PATH).

.PARAMETER ApiPort
  Τοπικό ngrok API (default 4040) — χρησιμοποιείται για ανάγνωση του public URL.

.PARAMETER Status
  Δεν ξεκινά tunnel· τυπώνει μόνο τα ενεργά tunnels από το local API.

.PARAMETER AllowCidr
  Προαιρετική λίστα CIDR που επιτρέπεται να συνδεθεί στο δημόσιο endpoint
  (ngrok `--cidr-allow`). π.χ. -AllowCidr "203.0.113.10/32,198.51.100.0/24"

.EXAMPLE
  npm run tunnel
  npm run tunnel -- -Port 5320
  npm run tunnel -- -Status
  npm run tunnel -- -AllowCidr "203.0.113.10/32"
#>
param(
  [int]$Port = 5310,
  [string]$NgrokPath,
  [int]$ApiPort = 4040,
  [string[]]$AllowCidr,
  [switch]$Status
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Resolve-Ngrok {
  if ($NgrokPath) {
    if (-not (Test-Path $NgrokPath)) { throw "Το ngrok δεν βρέθηκε στο $NgrokPath" }
    return $NgrokPath
  }
  $workspace = Split-Path -Parent (Split-Path -Parent $root)
  $candidates = @(
    (Join-Path $workspace '.tools\ngrok\ngrok.exe'),
    (Join-Path $root '.tools\ngrok\ngrok.exe')
  )
  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) { return $candidate }
  }
  $cmd = Get-Command ngrok -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw 'Δεν βρέθηκε ngrok. Κατέβασέ το από https://ngrok.com/download ή δώσε -NgrokPath.'
}

function Get-Tunnels {
  try {
    return Invoke-RestMethod -Uri "http://127.0.0.1:$ApiPort/api/tunnels" -TimeoutSec 3
  } catch {
    return $null
  }
}

if ($Status) {
  $data = Get-Tunnels
  if (-not $data -or -not $data.tunnels) {
    Write-Host 'Δεν τρέχει ngrok (κανένα ενεργό tunnel στο local API).' -ForegroundColor Yellow
    exit 0
  }
  $data.tunnels | ForEach-Object {
    Write-Host ("{0}  ->  {1}" -f $_.proto, $_.public_url) -ForegroundColor Green
    $_.config.addr | ForEach-Object { Write-Host ("   local: {0}" -f $_) -ForegroundColor DarkGray }
  }
  exit 0
}

$ngrok = Resolve-Ngrok

$listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
  throw "Η θύρα $Port δεν ακούει. Ξεκίνα πρώτα το astra με ενεργό αναλυτή σε server mode."
}

Write-Host "→ Άνοιγμα ngrok TCP tunnel για localhost:$Port…" -ForegroundColor Cyan
$existing = Get-Tunnels
$existingTcp = $null
if ($existing -and $existing.tunnels) {
  $existingTcp = $existing.tunnels | Where-Object { $_.proto -eq 'tcp' } | Select-Object -First 1
}

if ($existingTcp) {
  $endpoint = ($existingTcp.public_url -replace '^tcp://', '')
  Write-Host 'Υπάρχει ήδη ενεργό ngrok tunnel (free plan: 1 τη φορά).' -ForegroundColor Yellow
  Write-Host ("   endpoint: {0}  →  {1}" -f $endpoint, $existingTcp.config.addr) -ForegroundColor White
  $parts = $endpoint.Split(':')
  Write-Host ''
  Write-Host 'Ρύθμισε τον αναλυτή:' -ForegroundColor Cyan
  Write-Host ("   Host: {0}" -f $parts[0])
  Write-Host ("   Port: {0}" -f $parts[1])
  Write-Host ''
  Write-Host 'Για νέο tunnel σε άλλη θύρα, σταμάτησε πρώτα το υπάρχον: Get-Process ngrok | Stop-Process' -ForegroundColor DarkGray
  exit 0
}

$log = Join-Path $root 'logs\ngrok.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

$ngrokArgs = @('tcp', "$Port", '--log', $log, '--log-format', 'json')
if ($AllowCidr) {
  $ngrokArgs += @('--cidr-allow', ($AllowCidr -join ','))
  Write-Host ("→ Περιορισμός σε CIDR: {0}" -f ($AllowCidr -join ', ')) -ForegroundColor DarkGray
}

$process = Start-Process -FilePath $ngrok -ArgumentList $ngrokArgs -PassThru -WindowStyle Hidden
$publicUrl = $null
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if ($process.HasExited) { break }
  $data = Get-Tunnels
  $tunnel = $null
  if ($data -and $data.tunnels) {
    $tunnel = $data.tunnels | Where-Object { $_.proto -eq 'tcp' } | Select-Object -First 1
  }
  if ($tunnel) { $publicUrl = $tunnel.public_url; break }
}

if (-not $publicUrl) {
  $message = 'Το tunnel δεν ξεκίνησε.'
  if (Test-Path $log) {
    $tail = (Get-Content $log -Tail 5) -join ' '
    if ($tail) { $message = "$message $tail" }
  }
  if ($tail -match 'ERR_NGROK_8013' -or $tail -match 'credit or debit card') {
    $message = @'
Το ngrok απαιτεί κάρτα για TCP endpoints (δεν χρεώνεται):
  https://dashboard.ngrok.com/settings#id-verification
Μετά την προσθήκη, ξανατρέξε: npm run tunnel
'@
  }
  throw $message
}

$endpoint = $publicUrl -replace '^tcp://', ''
$parts = $endpoint.Split(':')
$hostName = $parts[0]
$publicPort = $parts[1]

Write-Host ''
Write-Host '✓ Το TCP listener είναι διαθέσιμο δημόσια' -ForegroundColor Green
Write-Host ("   endpoint: {0}" -f $endpoint) -ForegroundColor White
Write-Host ''
Write-Host 'Ρύθμισε τον αναλυτή:' -ForegroundColor Cyan
Write-Host ("   Host: {0}" -f $hostName)
Write-Host ("   Port: {0}" -f $publicPort)
Write-Host '   Protocol/checksum: όπως στο astra (π.χ. ASTM, checksum on)'
Write-Host ''
Write-Host 'Έλεγχος από έξω:' -ForegroundColor Cyan
Write-Host ("   Test-NetConnection {0} -Port {1}" -f $hostName, $publicPort)
Write-Host ''
Write-Host "Logs: $log" -ForegroundColor DarkGray
Write-Host 'Το tunnel τρέχει στο background. Δες ενεργά tunnels με: npm run tunnel -- -Status' -ForegroundColor DarkGray
Write-Host 'Για τερματισμό: Get-Process ngrok | Stop-Process' -ForegroundColor DarkGray
