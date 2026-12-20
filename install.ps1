[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$CopilotHome = $(if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $HOME '.copilot' })
)
$ErrorActionPreference = 'Stop'
$extensions = Join-Path $CopilotHome 'extensions'
$focus = Join-Path $extensions 'focus-arcade'
$provider = Join-Path $extensions 'next-prompt-suggestions'
$speech = Join-Path $focus 'extensions\read-aloud'
$runtimeFiles = Get-ChildItem -LiteralPath $PSScriptRoot -File |
    Where-Object { $_.Extension -in '.mjs', '.js', '.html', '.css' -and $_.Name -notlike '*.test.mjs' }
$providerFiles = Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'provider') -File |
    Where-Object { $_.Name -notlike '*.test.mjs' -and ($_.Extension -in '.mjs', '.js', '.html', '.css' -or $_.Name -eq 'LICENSE') }
if ($PSCmdlet.ShouldProcess($extensions, 'Install/update Focus and its shared next-prompt provider; preserve runtime data')) {
    New-Item -ItemType Directory -Path $focus, $provider, (Join-Path $focus 'provider'), $speech -Force | Out-Null
    foreach ($file in $runtimeFiles) { Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $focus $file.Name) -Force }
    foreach ($file in $providerFiles) { Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $provider $file.Name) -Force }
    foreach ($file in $providerFiles) { Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $focus "provider\$($file.Name)") -Force }
    foreach ($file in 'answer.mjs', 'local-speech.mjs', 'preferences.mjs', 'windows-speech.ps1') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot "extensions\read-aloud\$file") -Destination $speech -Force
    }
    Write-Output 'Installed Focus and the shared next-prompt provider. Reload extensions in loaded sessions, or restart Copilot.'
}
