[CmdletBinding()]
param([ValidateRange(1024,65535)][int]$Port=8098)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$temporaryRoot=[IO.Path]::GetFullPath((Join-Path $root 'tmp'))
$clone=[IO.Path]::GetFullPath((Join-Path $temporaryRoot ('g3-clean-' + [guid]::NewGuid().ToString('N').Substring(0,12))))
if ((Split-Path -Parent $clone) -ne $temporaryRoot) { throw 'Invalid checkout location.' }
New-Item -ItemType Directory -Path $temporaryRoot -Force | Out-Null
try {
  & git clone --local --no-hardlinks -- $root $clone
  if($LASTEXITCODE -ne 0) { throw 'Local clone failed.' }
  $model='.models/Xenova/all-MiniLM-L6-v2'
  foreach($asset in @('config.json','tokenizer.json','tokenizer_config.json','special_tokens_map.json','vocab.txt','onnx/model_quantized.onnx')) {
    $relative=Join-Path $model $asset
    $destination=Join-Path $clone $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $root $relative) -Destination $destination
  }
  & (Join-Path $clone 'scripts/g3-verify.ps1') -Mode Checkout -Port $Port
} finally {
  if(Test-Path -LiteralPath $clone) {
    $resolved=(Resolve-Path -LiteralPath $clone).Path
    if($resolved -ne $clone -or (Split-Path -Parent $resolved) -ne $temporaryRoot) { throw 'Refusing to remove a path outside the verified checkout directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
