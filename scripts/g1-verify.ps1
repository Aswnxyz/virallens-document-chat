[CmdletBinding()]
param(
  [ValidateRange(1024, 65535)][int]$Port = 8089,
  [switch]$Live,
  [switch]$Lifecycle,
  [switch]$Adversarial
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($Live -and $Lifecycle) { throw 'Lifecycle verification uses the deterministic mock.' }
if ($Adversarial -and -not $Live) { throw 'The adversarial smoke requires the verified live Groq Free plan.' }
$prefix = if ($Lifecycle -or $Adversarial) { 'virallens-g2-' } else { 'virallens-g1-' }
$project = $prefix + [guid]::NewGuid().ToString('N').Substring(0, 12)
$model = Join-Path $root '.models/Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx'
if (-not (Test-Path -LiteralPath $model -PathType Leaf)) {
  throw 'Run pnpm run g0:model from the repository to prepare the pinned model required for the build.'
}
if ($Live -and ($env:GROQ_FREE_TIER_CONFIRMED -cne 'true' -or [string]::IsNullOrWhiteSpace($env:GROQ_API_KEY) -or $env:GROQ_API_KEY.StartsWith('<'))) {
  throw 'Live verification requires operator-confirmed Free plan, model permissions and limits, plus a process-local GROQ_API_KEY.'
}

function Invoke-Compose {
  & docker compose --project-name $project --parallel 1 @args
  if ($LASTEXITCODE -ne 0) { throw "Docker Compose exited with $LASTEXITCODE." }
}
function New-FixturePassword { [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N') }

$keys = @('APP_PORT','APP_ORIGIN','COOKIE_SECURE','POSTGRES_DB','POSTGRES_USER','POSTGRES_PASSWORD',
  'MIGRATION_DATABASE_URL','API_DATABASE_URL','WORKER_DATABASE_URL','LLM_PROVIDER','GROQ_API_KEY','GROQ_FREE_TIER_CONFIRMED')
$saved = @{}
foreach ($key in $keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }

Push-Location -LiteralPath $root
$started = $false
try {
  $env:APP_PORT = "$Port"
  $env:APP_ORIGIN = "http://127.0.0.1:$Port"
  $env:COOKIE_SECURE = 'false'
  $env:POSTGRES_DB = 'virallens'
  $env:POSTGRES_USER = 'lens_migrator'
  $env:POSTGRES_PASSWORD = New-FixturePassword
  $env:MIGRATION_DATABASE_URL = "postgresql://lens_migrator:$($env:POSTGRES_PASSWORD)@db:5432/virallens"
  $env:API_DATABASE_URL = "postgresql://lens_api:$(New-FixturePassword)@db:5432/virallens"
  $env:WORKER_DATABASE_URL = "postgresql://lens_worker:$(New-FixturePassword)@db:5432/virallens"
  if ($Live) { $env:LLM_PROVIDER = 'groq' }
  else {
    $env:LLM_PROVIDER = 'mock'
    [Environment]::SetEnvironmentVariable('GROQ_API_KEY', '', 'Process')
    $env:GROQ_FREE_TIER_CONFIRMED = 'false'
  }

  # Skip the local .env file so the verification project uses its generated fixture configuration.
  $emptyConfig = Join-Path $root 'tmp'
  New-Item -ItemType Directory -Force -Path $emptyConfig | Out-Null
  $fixtureEnv = Join-Path $emptyConfig "$project.env"
  New-Item -ItemType File -Path $fixtureEnv -ErrorAction Stop | Out-Null
  Write-Output "Verifying isolated project $project in $env:LLM_PROVIDER mode at $env:APP_ORIGIN"
  Invoke-Compose --env-file $fixtureEnv --profile checks config --quiet
  $started = $true
  Invoke-Compose --env-file $fixtureEnv up --build -d proxy worker
  if ($Adversarial) {
    Invoke-Compose --env-file $fixtureEnv --profile checks run --rm --no-deps smoke node tests/g2/adversarial.ts
  } else {
    Invoke-Compose --env-file $fixtureEnv --profile checks run --rm --no-deps smoke
  }
  if ($Lifecycle) {
    Invoke-Compose --env-file $fixtureEnv --profile checks run --rm --no-deps smoke node tests/g2/lifecycle.ts
    Invoke-Compose --env-file $fixtureEnv stop worker
    Invoke-Compose --env-file $fixtureEnv --profile checks run --rm --no-deps `
      -e API_DATABASE_URL -e WORKER_DATABASE_URL -e MIGRATION_DATABASE_URL -e "G2_ISOLATED_PROJECT=$project" `
      smoke node tests/g2/transactions.ts
  }
} catch {
  if ($started -and ($Lifecycle -or $Adversarial)) {
    & docker compose --project-name $project --env-file $fixtureEnv logs --tail 25 api worker migrate
  }
  throw
} finally {
  try {
    if ($started) {
      Invoke-Compose --env-file $fixtureEnv down --volumes
    }
  } finally {
    if ($fixtureEnv -and (Test-Path -LiteralPath $fixtureEnv)) { Remove-Item -LiteralPath $fixtureEnv }
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
    Pop-Location
  }
}
