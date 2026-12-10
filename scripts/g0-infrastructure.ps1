$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = "virallens-g0-$([Guid]::NewGuid().ToString('N').Substring(0, 12))"
$composeFile = Join-Path $root 'infra/g0/compose.yaml'
$composeArgs = @('-f', $composeFile, '-p', $project)
$artifacts = Join-Path $root 'artifacts/g0'
$log = Join-Path $artifacts "$project.log"
$environmentNames = @(
    'COMPOSE_DISABLE_ENV_FILE',
    'VIRALLENS_G0_MIGRATOR_PASSWORD',
    'VIRALLENS_G0_API_PASSWORD',
    'VIRALLENS_G0_WORKER_PASSWORD',
    'EMBEDDING_MODEL_DIR'
)
$savedEnvironment = @{}
foreach ($name in $environmentNames) {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

function Invoke-G0Compose {
    & docker compose @composeArgs @args
    if ($LASTEXITCODE -ne 0) {
        throw "Compose failed with exit $LASTEXITCODE while running $($args -join ' ')."
    }
}

function Write-DatabaseMemory {
    param([string]$ContainerId)
    & docker stats --no-stream --format '{{.Name}} memory={{.MemUsage}} cpu={{.CPUPerc}}' $ContainerId
    if ($LASTEXITCODE -ne 0) { throw 'Docker stats failed.' }
    Invoke-G0Compose exec -T db sh -ec "printf 'database_cgroup_peak_bytes='; cat /sys/fs/cgroup/memory.peak"
}

New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
Push-Location -LiteralPath $root
$started = $false
try {
    Start-Transcript -LiteralPath $log | Out-Null
    $env:COMPOSE_DISABLE_ENV_FILE = 'true'
    foreach ($name in $environmentNames | Where-Object { $_ -like '*_PASSWORD' }) {
        $password = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
        [Environment]::SetEnvironmentVariable($name, $password, 'Process')
    }
    $env:EMBEDDING_MODEL_DIR = Join-Path $root '.models'
    Write-Host "G0 project $project"
    & docker info --format '{{.OSType}} {{.ServerVersion}}'
    if ($LASTEXITCODE -ne 0) { throw 'Docker daemon connectivity failed.' }
    & docker compose version
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose CLI check failed.' }

    $model = Join-Path $env:EMBEDDING_MODEL_DIR 'Xenova/all-MiniLM-L6-v2'
    $modelFiles = @('config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'vocab.txt', 'onnx/model_quantized.onnx')
    if ($modelFiles | Where-Object { -not (Test-Path -LiteralPath (Join-Path $model $_) -PathType Leaf) }) {
        & pnpm.cmd run g0:model
        if ($LASTEXITCODE -ne 0) { throw 'Pinned MiniLM asset preparation failed.' }
    }

    Invoke-G0Compose config --quiet
    Invoke-G0Compose build migrate
    $started = $true
    Invoke-G0Compose up -d --no-deps --wait --wait-timeout 120 db
    Invoke-G0Compose exec -T db pg_isready -h 127.0.0.1 -U g0_migrator -d virallens_g0
    Invoke-G0Compose run --rm --no-deps migrate
    $before = (Invoke-G0Compose ps --quiet db | Select-Object -First 1).Trim()
    if (-not $before) { throw 'Cannot identify the original database container.' }

    Invoke-G0Compose run --rm --no-deps verifier
    # This service has no network and verifies that PDF.js and MiniLM load in Node 24/Linux.
    Invoke-G0Compose run --rm --no-deps media
    Write-DatabaseMemory -ContainerId $before
    & (Join-Path $PSScriptRoot 'g0-host-memory.ps1')

    # Force replacement of only this isolated test project's database container.
    Invoke-G0Compose up -d --force-recreate --no-deps --wait --wait-timeout 120 db
    $after = (Invoke-G0Compose ps --quiet db | Select-Object -First 1).Trim()
    if (-not $after -or $before -eq $after) { throw 'Database container replacement not demonstrated.' }
    Invoke-G0Compose run --rm --no-deps verifier node packages/server/src/g0-database.ts persistence
    Write-Host "PASS G0 infrastructure checklist. Log: $log"
} finally {
    try {
        if ($started) {
            # Preserve the unique named volume and the transcript as evidence.
            Invoke-G0Compose down
        }
    } finally {
        foreach ($name in $environmentNames) {
            [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
        }
        Pop-Location
        Stop-Transcript -ErrorAction SilentlyContinue | Out-Null
    }
}
