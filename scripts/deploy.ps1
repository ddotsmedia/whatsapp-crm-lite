# Build the image on this PC, ship it compressed to the VPS, start it, and leave only one image version there.
# Usage (PowerShell, from the repo folder):  .\scripts\deploy.ps1 -Server root@SERVER_IP
# Shared VPS with an existing nginx:  .\scripts\deploy.ps1 -Server root@SERVER_IP -Dir /opt/ddotscrm -Compose docker-compose.vps.yml
# Needs: Docker Desktop on this PC, OpenSSH client (built into Windows), and SSH key login to the VPS.
param([Parameter(Mandatory)][string]$Server, [string]$Dir = "/opt/whatsapp-crm", [string]$Compose = "docker-compose.yml")
$ErrorActionPreference = "Stop"
$img = "whatsapp-crm-lite:latest"; $tar = Join-Path $env:TEMP "whatsapp-crm-lite.tar.gz"

docker build -t $img .
if ($LASTEXITCODE) { throw "docker build failed" }
$size = docker image inspect $img --format "{{.Size}}"
Write-Host ("Image size: {0:N0} MB" -f ($size / 1MB))

# docker save | gzip (works without gzip.exe)
docker save $img -o "$tar.raw"
$in = [IO.File]::OpenRead("$tar.raw"); $out = [IO.File]::Create($tar)
$gz = New-Object IO.Compression.GZipStream($out, [IO.Compression.CompressionLevel]::Optimal)
$in.CopyTo($gz); $gz.Dispose(); $out.Dispose(); $in.Dispose(); Remove-Item "$tar.raw"
Write-Host ("Compressed upload: {0:N0} MB" -f ((Get-Item $tar).Length / 1MB))

ssh $Server "mkdir -p $Dir/deploy $Dir/backups"
scp $tar "${Server}:/tmp/whatsapp-crm-lite.tar.gz"
scp $Compose "${Server}:$Dir/docker-compose.yml"
if ($Compose -eq "docker-compose.yml") { scp deploy/Caddyfile "${Server}:$Dir/deploy/Caddyfile" }
if (Test-Path .env.production) { scp .env.production "${Server}:$Dir/.env" }

# Load, restart, then remove the upload, old image layers and build cache so only one version stays.
ssh $Server "cd $Dir && test -f .env || { echo 'Missing $Dir/.env (copy deploy/.env.production.example there)'; exit 1; } && gunzip -c /tmp/whatsapp-crm-lite.tar.gz | docker load && rm -f /tmp/whatsapp-crm-lite.tar.gz && docker compose up -d && docker image prune -f && docker system df"
Remove-Item $tar
docker image prune -f | Out-Null
Write-Host "Deployed. Check: ssh $Server 'cd $Dir && docker compose ps'"
