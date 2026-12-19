# Dharti OS — One-command Windows PowerShell dev launcher (NO Docker, NO Redis)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

Write-Host "Starting Dharti OS from $Root ..." -ForegroundColor Green

# 1. Start local Hardhat chain node (optional if node_modules present)
if (Test-Path "$Root\chain\node_modules") {
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\chain'; npx.cmd hardhat node"
  Start-Sleep -Seconds 3
  Write-Host "Deploying JobAnchor & PassportRegistry to local Hardhat node..." -ForegroundColor Cyan
  Push-Location "$Root\chain"
  npx.cmd hardhat run scripts/deploy.js --network localhost
  Pop-Location
}

# 2. Start Python FastAPI ML service if Python venv exists (Node falls back cleanly if absent)
if (Test-Path "$Root\ml\.venv\Scripts\uvicorn.exe") {
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\ml'; .\.venv\Scripts\uvicorn.exe app:app --port 8001"
} else {
  Write-Host "Note: ml\.venv not found. API will use built-in 2x fleet-average fallback." -ForegroundColor Yellow
}

# 3. Start Node Express API + Postgres outbox worker
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\server'; npm.cmd run dev"

# 4. Start React + Vite PWA client
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\client'; npm.cmd run dev"

Write-Host "All services launched!" -ForegroundColor Green
Write-Host "  Client PWA : http://localhost:5173"
Write-Host "  API Health : http://localhost:4000/health"
Write-Host "  ML Service : http://127.0.0.1:8001/health (if enabled)"
Write-Host "  Hardhat RPC: http://127.0.0.1:8545"
