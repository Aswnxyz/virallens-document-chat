[CmdletBinding()]
param([ValidateRange(1024,65535)][int]$Port=8098)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$temporaryRoot=[IO.Path]::GetFullPath((Join-Path $root 'tmp'))
$staging=[IO.Path]::GetFullPath((Join-Path $temporaryRoot ('g3-clean-' + [guid]::NewGuid().ToString('N').Substring(0,12))))
if ((Split-Path -Parent $staging) -ne $temporaryRoot) { throw 'Invalid checkout location.' }
$clone=Join-Path $staging 'checkout'
$bundle=Join-Path $staging 'candidate.bundle'
New-Item -ItemType Directory -Path $clone -Force | Out-Null
try {
  & git -C $root bundle create $bundle HEAD
  if($LASTEXITCODE -ne 0) { throw 'Could not bundle the committed checkout.' }
  & git -C $clone init --quiet
  if($LASTEXITCODE -ne 0) { throw 'Could not initialize the isolated checkout.' }
  & git -C $clone fetch --quiet --no-tags $bundle HEAD
  if($LASTEXITCODE -ne 0) { throw 'Could not fetch the bundled commit.' }
  & git -C $clone checkout --quiet --detach FETCH_HEAD
  if($LASTEXITCODE -ne 0) { throw 'Could not check out the bundled commit.' }
  $model='.models/Xenova/all-MiniLM-L6-v2'
  foreach($asset in @('config.json','tokenizer.json','tokenizer_config.json','special_tokens_map.json','vocab.txt','onnx/model_quantized.onnx')) {
    $relative=Join-Path $model $asset
    $destination=Join-Path $clone $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $root $relative) -Destination $destination
  }
  & (Join-Path $clone 'scripts/g3-verify.ps1') -Mode Checkout -Port $Port
} finally {
  if(Test-Path -LiteralPath $staging) {
    $resolved=(Resolve-Path -LiteralPath $staging).Path
    if($resolved -ne $staging -or (Split-Path -Parent $resolved) -ne $temporaryRoot) { throw 'Refusing to remove a path outside the verified checkout directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
