$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName Microsoft.VisualBasic
$memory = New-Object Microsoft.VisualBasic.Devices.ComputerInfo
if ($memory.TotalPhysicalMemory -le 0) {
    throw 'Windows reported no physical memory.'
}
Write-Host ([pscustomobject]@{
    hostTotalBytes = $memory.TotalPhysicalMemory
    hostFreeBytes = $memory.AvailablePhysicalMemory
} | ConvertTo-Json -Compress)
