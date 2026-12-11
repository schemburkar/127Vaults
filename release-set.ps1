# Build Windows/Linux packages and import verified Intel Mac packages into one release.
[CmdletBinding()]
param(
    [Parameter(Position=0)][ValidateSet('build','package','accept','deploy','verify-deployment','publish','verify')][string]$Action = 'build',
    [string]$Config,
    [string]$Label,
    [string]$Ref = 'HEAD',
    [ValidateSet('extension','desktop','cli','server','installer','seal')][string]$PackagePart,
    [switch]$Plan,
    [switch]$UseCloudflareCliAuth,
    [switch]$Help
)
$ErrorActionPreference = 'Stop'
if (-not $Config) { $Config = Join-Path $PSScriptRoot '.cloudflare-deploy/release-set.json' }
$request = @{ action=$Action; config=$Config; label=$Label; ref=$Ref; packagePart=$PackagePart; plan=[bool]$Plan; help=[bool]$Help }
$previousEncoding = $OutputEncoding
try {
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $entry = if ($UseCloudflareCliAuth) { 'scripts/release/cloudflare-cli-auth.mjs' } else { 'scripts/release/set.mjs' }
    $request | ConvertTo-Json -Compress | & node (Join-Path $PSScriptRoot $entry) --request
    $releaseExit = $LASTEXITCODE
} finally { $OutputEncoding = $previousEncoding }
exit $releaseExit
