param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^virallens-g0-[a-f0-9]{12}$')]
    [string]$Project
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$volume = "${Project}_g0-data"
$dbImage = 'pgvector/pgvector:0.8.7-pg17-bookworm'
$mediaImage = 'virallens-g0-checks:node24'
$log = Join-Path $root "artifacts/g0/$Project-persistence.log"

function Invoke-G0Docker {
    & docker @args
    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed with exit $LASTEXITCODE while running $($args -join ' ')."
    }
}

function Read-ExistingFixture {
    param([string]$Name, [string]$Phase)

    $container = Invoke-G0Docker run --detach --rm --pull never --name $Name --network none --memory 768m --shm-size 128m --mount "type=volume,source=$volume,target=/var/lib/postgresql/data" $dbImage postgres -c shared_buffers=128MB -c max_connections=30
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            & docker exec --user postgres $Name pg_isready -q -h /var/run/postgresql -U g0_migrator -d virallens_g0
            if ($LASTEXITCODE -eq 0) { break }
            if ([DateTime]::UtcNow -ge $deadline) { throw "Existing G0 database did not become ready for $Phase." }
            Start-Sleep -Seconds 2
        } while ($true)

        $sql = @'
BEGIN READ ONLY;
DO $$
DECLARE ranked text[];
BEGIN
    SELECT array_agg(label ORDER BY embedding <=> ('[1,' || repeat('0,', 382) || '0]')::vector(384))
      INTO ranked
      FROM g0_fixture.vectors
     WHERE vector_dims(embedding) = 384;
    IF ranked IS DISTINCT FROM ARRAY['nearest', 'orthogonal']::text[]
       OR (SELECT count(*) FROM g0_fixture.vectors) <> 2 THEN
        RAISE EXCEPTION 'Expected the two original 384-dimensional G0 vectors';
    END IF;
END;
$$;
SELECT label, vector_dims(embedding) AS dimensions
FROM g0_fixture.vectors
ORDER BY embedding <=> ('[1,' || repeat('0,', 382) || '0]')::vector(384);
SELECT state, retry_count FROM pgboss.job WHERE name = 'g0_index_fixture';
COMMIT;
'@
        $sql | & docker exec -i --user postgres $Name psql -X -v ON_ERROR_STOP=1 -h /var/run/postgresql -U g0_migrator -d virallens_g0 | ForEach-Object { Write-Host $_ }
        if ($LASTEXITCODE -ne 0) { throw "Existing fixture validation failed for $Phase." }
        Write-Host "$Phase container=$container volume=$volume"
        Invoke-G0Docker stats --no-stream --format '{{.Name}} memory={{.MemUsage}} cpu={{.CPUPerc}}' $Name | ForEach-Object { Write-Host $_ }
        Invoke-G0Docker exec $Name sh -ec "printf 'database_cgroup_peak_bytes='; cat /sys/fs/cgroup/memory.peak" | ForEach-Object { Write-Host $_ }
        & (Join-Path $PSScriptRoot 'g0-host-memory.ps1')
        return $container
    } finally {
        Invoke-G0Docker stop $Name | Out-Null
    }
}

New-Item -ItemType Directory -Path (Split-Path -Parent $log) -Force | Out-Null
Start-Transcript -LiteralPath $log -Append | Out-Null
try {
    Invoke-G0Docker info --format '{{.OSType}} {{.ServerVersion}}' | ForEach-Object { Write-Host $_ }
    $labels = Invoke-G0Docker volume inspect --format '{{json .Labels}}' $volume | ConvertFrom-Json
    if ($labels.'com.docker.compose.project' -ne $Project -or $labels.'com.docker.compose.volume' -ne 'g0-data') {
        throw "The volume $volume is not the named fixture for $Project."
    }
    $consumers = @(Invoke-G0Docker ps --filter "volume=$volume" --format '{{.Names}}')
    if ($consumers.Count -gt 0) {
        throw "The fixture volume is in use by: $($consumers -join ', '). Stop the original G0 database before retrying."
    }

    & (Join-Path $PSScriptRoot 'g0-host-memory.ps1')
    $nonce = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $before = Read-ExistingFixture -Name "$Project-baseline-$nonce" -Phase baseline
    $after = Read-ExistingFixture -Name "$Project-recreated-$nonce" -Phase recreated
    if ($before -eq $after) { throw 'Database replacement was not demonstrated.' }
    Write-Host 'PASS persistence: both original vectors were retrieved from the same existing volume in two distinct database containers.'

    # Sample the cached embedding workload for the missing container-level peak.
    Invoke-G0Docker run --rm --pull never --network none --memory 1280m $mediaImage sh -ec 'node --test tests/g0/embedding.test.ts; printf "embedding_cgroup_peak_bytes="; cat /sys/fs/cgroup/memory.peak' | ForEach-Object { Write-Host $_ }
    & (Join-Path $PSScriptRoot 'g0-host-memory.ps1')
    Write-Host "PASS targeted persistence and resource sampling. Log: $log"
} finally {
    Stop-Transcript | Out-Null
}
