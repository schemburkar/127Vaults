$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$candidates = @()
$bundle = Get-Item -LiteralPath $PSScriptRoot
if ($bundle.Parent.Name -eq 'app' -and $bundle.Parent.Parent.Name -match '^server-[0-9a-f-]{36}$') {
    $candidates += Join-Path $bundle.Parent.Parent.Parent.FullName 'runtime/node.exe'
}
if ($env:VAULTS_NODE) {
    if ($env:VAULTS_NODE -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)' -or [IO.Path]::GetFileName($env:VAULTS_NODE) -ne 'node.exe') {
        throw 'VAULTS_NODE must point to an absolute node.exe path.'
    }
    $candidates = @($env:VAULTS_NODE)
} else {
    $systemNode = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($systemNode) { $candidates += $systemNode.Source }
}
$versionCheck = "process.exit(process.versions.node.startsWith('24.') ? 0 : 1)"
foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        & $candidate -e $versionCheck
        if ($LASTEXITCODE -eq 0) {
            & $candidate (Join-Path $PSScriptRoot 'install.mjs') @args
            exit $LASTEXITCODE
        }
    }
}
throw 'Node.js 24 is unavailable. Use the runtime installed by 127Vaults, set VAULTS_NODE to its full path, or install Node.js 24 for a manual bundle.'
