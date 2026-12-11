[CmdletBinding()]
param(
  [ValidateSet('Mock','Live','Benchmark','Checkout')][string]$Mode = 'Mock',
  [ValidateRange(1024,65535)][int]$Port = 8095,
  [switch]$FullScopeConcurrentOnly
)
$ErrorActionPreference = 'Stop'
if ($FullScopeConcurrentOnly -and $Mode -ne 'Benchmark') { throw 'The scope switch applies to benchmarking only.' }
$root = Split-Path -Parent $PSScriptRoot
$project = 'virallens-g3-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$work = Join-Path $root 'tmp'
$artifacts = Join-Path $root 'artifacts/g3'
$override = Join-Path $work "$project.compose.yaml"
$envFile = Join-Path $work "$project.env"
$live = $Mode -eq 'Live'
if ($live -and ($env:GROQ_FREE_TIER_CONFIRMED -cne 'true' -or [string]::IsNullOrWhiteSpace($env:GROQ_API_KEY) -or $env:GROQ_API_KEY.StartsWith('<'))) {
  throw 'Live verification requires operator-confirmed Free-plan configuration.'
}
$model = Join-Path $root '.models/Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx'
if (-not (Test-Path -LiteralPath $model -PathType Leaf)) { throw 'Prepare the pinned local model with pnpm run g0:model.' }
$fields = @('POSTGRES_DB','POSTGRES_USER','POSTGRES_PASSWORD','MIGRATION_DATABASE_URL','API_DATABASE_URL','WORKER_DATABASE_URL',
  'APP_PORT','APP_ORIGIN','COOKIE_SECURE','LLM_PROVIDER','GROQ_API_KEY','GROQ_FREE_TIER_CONFIRMED','G3_BASE_URL')
$saved = @{}
foreach($field in $fields) { $saved[$field] = [Environment]::GetEnvironmentVariable($field,'Process') }
function New-FixturePassword { [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N') }
function Invoke-Compose {
  & docker compose --project-name $project --parallel 1 -f compose.yaml -f $override --env-file $envFile @args
  if ($LASTEXITCODE -ne 0) { throw "Isolated Compose command exited with $LASTEXITCODE." }
}
$failedChecks=[System.Collections.Generic.List[string]]::new()
function Invoke-Check([string]$Name,[scriptblock]$Check) {
  try { & $Check; Write-Output "PASS G3 phase $Name" }
  catch { $failedChecks.Add($Name); Write-Output "FAIL G3 phase $Name" }
}
function Wait-Ready([string]$Provider) {
  $limit=(Get-Date).AddSeconds(110)
  do {
    try {
      $response=Invoke-RestMethod -Uri "$env:APP_ORIGIN/health/ready" -TimeoutSec 3
      if($response.status -eq 'ready' -and $response.provider -eq $Provider) { return }
    } catch {}
    Start-Sleep -Milliseconds 650
  } while((Get-Date) -lt $limit)
  throw 'Isolated readiness timed out.'
}

$started=$false
$sampler=$null
Push-Location -LiteralPath $root
try {
  New-Item -ItemType Directory -Path $work,$artifacts -Force | Out-Null
  New-Item -ItemType File -Path $envFile | Out-Null
  @"
services:
  api:
    image: ${project}-backend:node24
  worker:
    image: ${project}-backend:node24
  migrate:
    image: ${project}-backend:node24
  smoke:
    image: ${project}-backend:node24
"@ | Set-Content -LiteralPath $override -Encoding ascii
  $env:POSTGRES_DB='virallens'
  $env:POSTGRES_USER='lens_migrator'
  $env:POSTGRES_PASSWORD=New-FixturePassword
  $env:MIGRATION_DATABASE_URL="postgresql://lens_migrator:$($env:POSTGRES_PASSWORD)@db:5432/virallens"
  $env:API_DATABASE_URL="postgresql://lens_api:$(New-FixturePassword)@db:5432/virallens"
  $env:WORKER_DATABASE_URL="postgresql://lens_worker:$(New-FixturePassword)@db:5432/virallens"
  $env:APP_PORT="$Port"
  $env:APP_ORIGIN="http://127.0.0.1:$Port"
  $env:G3_BASE_URL=$env:APP_ORIGIN
  $env:COOKIE_SECURE='false'
  $env:LLM_PROVIDER=if ($live -or $Mode -eq 'Checkout') { 'groq' } else { 'mock' }
  if (-not $live) {
    [Environment]::SetEnvironmentVariable('GROQ_API_KEY','','Process')
    $env:GROQ_FREE_TIER_CONFIRMED='false'
  }
  Write-Output "G3 $Mode project $project"
  Invoke-Compose config --quiet
  $started=$true
  $watch=[System.Diagnostics.Stopwatch]::StartNew()
  if($Mode -eq 'Checkout') {
    $dirty=@(git status --porcelain)
    if($LASTEXITCODE -ne 0 -or $dirty.Count) { throw 'Checkout verification requires a clean Git checkout.' }
    $head=git rev-parse --short HEAD
    Invoke-Compose up --build -d
  } else {
    Invoke-Compose build api web
    Invoke-Compose up --no-build -d
  }
  $startedSeconds=[Math]::Round($watch.Elapsed.TotalSeconds,2)
  $expectProvider=if($Mode -eq 'Checkout') {'disabled'} else {$env:LLM_PROVIDER}
  Wait-Ready $expectProvider
  Write-Output "G3 readiness provider=$expectProvider composeSeconds=$startedSeconds readySeconds=$([Math]::Round($watch.Elapsed.TotalSeconds,2))"
  if($Mode -eq 'Checkout') {
    $webResponse=Invoke-WebRequest -Uri $env:APP_ORIGIN -UseBasicParsing -TimeoutSec 10
    if($webResponse.StatusCode -ne 200 -or $webResponse.Content -notmatch 'ViralLens') {throw 'Clean checkout web smoke failed.'}
    Write-Output "PASS G3 clean checkout $head with isolated project $project and no Groq key"
  } elseif($live) {
    Invoke-Compose exec -T -e "G3_ISOLATED_PROJECT=$project" -e 'SMOKE_URL=http://proxy:8080' api node tests/g3/evaluation.ts --live
  } elseif($Mode -eq 'Benchmark') {
    $statsFile=Join-Path $artifacts "$project-stats.jsonl"
    $sampler=Start-Job -ArgumentList $project,$statsFile -ScriptBlock {
      param($prefix,$output)
      do {
        $names=@(docker ps --filter "label=com.docker.compose.project=$prefix" --format '{{.Names}}')
        if($names.Count) {
          $samples=@(docker stats --no-stream --format '{{json .}}' $names | ForEach-Object {$_ | ConvertFrom-Json})
          $hostMemory=Get-CimInstance Win32_OperatingSystem | Select-Object FreePhysicalMemory,TotalVisibleMemorySize
          [pscustomobject]@{utc=[DateTime]::UtcNow.ToString('o'); host=$hostMemory; containers=$samples} |
            ConvertTo-Json -Compress -Depth 5 | Add-Content -LiteralPath $output -Encoding utf8
        }
        Start-Sleep -Milliseconds 600
      } while($true)
    }
    $benchmarkArgs=@()
    if ($FullScopeConcurrentOnly) { $benchmarkArgs+='--full-scope-concurrent-only' }
    Invoke-Compose --profile checks run --rm --no-deps -e "G3_ISOLATED_PROJECT=$project" -e API_DATABASE_URL -e MIGRATION_DATABASE_URL smoke node tests/g3/benchmark.ts @benchmarkArgs
    Write-Output "Docker samples $statsFile"
  } else {
    Invoke-Check 'browser' {
      & pnpm exec playwright test
      if ($LASTEXITCODE -ne 0) { throw 'Playwright release checks failed.' }
    }
    Invoke-Check 'mock-retrieval' {
      Invoke-Compose --profile checks run --rm --no-deps -e "G3_ISOLATED_PROJECT=$project" -e API_DATABASE_URL smoke node tests/g3/evaluation.ts
    }
    Invoke-Check 'g1-http' { Invoke-Compose --profile checks run --rm --no-deps smoke }
    Invoke-Check 'g2-http' { Invoke-Compose --profile checks run --rm --no-deps smoke node tests/g2/lifecycle.ts }
    Invoke-Check 'g2-transaction' {
      Invoke-Compose stop worker
      Invoke-Compose --profile checks run --rm --no-deps -e API_DATABASE_URL -e WORKER_DATABASE_URL -e MIGRATION_DATABASE_URL -e "G2_ISOLATED_PROJECT=$($project.Replace('g3','g2'))" smoke node tests/g2/transactions.ts
    }
    if($failedChecks.Count) { throw ('G3 verification failures: ' + ($failedChecks -join ', ')) }
  }
} finally {
  if($sampler) { Stop-Job -Job $sampler; Remove-Job -Job $sampler }
  try {
    if($started) { Invoke-Compose down --volumes }
  } finally {
    foreach($file in @($override,$envFile)) { if(Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file } }
    foreach($field in $fields) { [Environment]::SetEnvironmentVariable($field,$saved[$field],'Process') }
    Pop-Location
  }
}
