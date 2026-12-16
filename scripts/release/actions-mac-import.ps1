[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Revision,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[1-9][0-9]{0,19}$')][string]$RunId,
    [Parameter(Mandatory)][ValidateSet('macos-x64','macos-arm64')][string]$Platform,
    [Parameter(Mandatory)][string]$EncryptedBundle
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
. (Join-Path $PSScriptRoot 'actions-paths.ps1')
$paths = Get-ReleaseRunnerPaths $repo
Set-Location -LiteralPath $repo
Assert-RunnerCheckout $Revision $paths.Isolated
$root = Join-Path $paths.Output "actions/actions-release-$RunId"
if (-not (Test-Path -LiteralPath (Join-Path $root 'request.json') -PathType Leaf)) { throw 'Prepare the protected release run with the source stage first.' }
$destination = Join-Path $root ('mac-packages-' + $Platform)
$verifier = Join-Path $PSScriptRoot 'experimental-mac.mjs'
$transfer = Join-Path $env:LOCALAPPDATA '127Vaults-ReleaseTransfer'
$identity = Join-Path $transfer 'mac-identity.txt'
$age = Join-Path $transfer 'age/age.exe'
if (Test-Path -LiteralPath $destination -PathType Container) {
    & node $verifier verify $destination $Version $Revision $Platform
    if ($LASTEXITCODE) { throw 'Existing Mac import failed verification.' }
    return
}
foreach ($path in @($EncryptedBundle, $identity, $age)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Required encrypted Mac handoff input is missing: $path" }
}
if ((Get-Item -LiteralPath $EncryptedBundle).Length -gt 1GB) { throw 'Encrypted Mac handoff exceeds the 1 GiB limit.' }
$staging = Join-Path $root ('mac-import-' + [guid]::NewGuid().ToString('N'))
$archive = Join-Path $staging 'mac-packages.tar'
$packages = Join-Path $staging 'packages'
New-Item -ItemType Directory -Path $packages -Force | Out-Null
try {
    & $age --decrypt -i $identity -o $archive $EncryptedBundle
    if ($LASTEXITCODE) { throw 'Encrypted Mac handoff did not decrypt and authenticate.' }
    $entries = @( & tar.exe -tf $archive )
    if ($LASTEXITCODE -or -not $entries.Count -or $entries.Count -gt 40) { throw 'Unexpected Mac handoff archive listing.' }
    $types = @( & tar.exe -tvf $archive )
    if ($LASTEXITCODE -or $types.Count -ne $entries.Count -or ($types | Where-Object { $_ -notmatch '^[-d]' })) {
        throw 'Mac handoff must contain only regular files and directories.'
    }
    $releaseFolder = '^(desktop|installer)/' + [regex]::Escape($Version) + '/' + $Platform + '/'
    foreach ($entry in $entries) {
        if ($entry -notmatch ('^(desktop|installer)/(' + [regex]::Escape($Version) + '/(' + $Platform + '/)?)?$') -and
            $entry -notmatch ($releaseFolder + '[A-Za-z0-9][A-Za-z0-9_.-]*$')) {
            throw 'Unexpected Mac handoff path.'
        }
    }
    if (($entries | Sort-Object -Unique).Count -ne $entries.Count) { throw 'Duplicate Mac handoff path.' }
    & tar.exe -xf $archive -C $packages
    if ($LASTEXITCODE) { throw 'Mac handoff unpacking failed.' }
    & node $verifier verify $packages $Version $Revision $Platform
    if ($LASTEXITCODE) { throw 'Mac import version, source or checksum verification failed.' }
    Move-Item -LiteralPath $packages -Destination $destination
} finally {
    $checked = (Resolve-Path -LiteralPath $staging).Path
    if ((Split-Path $checked) -ne $root -or (Split-Path $checked -Leaf) -notmatch '^mac-import-[a-f0-9]{32}$') {
        throw 'Unexpected Mac import scratch path.'
    }
    Remove-Item -LiteralPath $checked -Recurse -Force
}
