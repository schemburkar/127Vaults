# GitHub Actions adapter for the local staged workstation script.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference = 'Stop'
if ($env:RELEASE_RUN -notmatch '^[1-9][0-9]{0,19}$' -or $env:RELEASE_ATTEMPT -notmatch '^[1-9][0-9]{0,3}$') {
    throw 'Expected a valid GitHub run and attempt.'
}
$label = "actions-release-$env:RELEASE_RUN"
$runRoot = Join-Path (Split-Path (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path) "127Vaults-Releases/actions/$label"
$parameters = @{
    Revision = $env:RELEASE_SOURCE
    Version = $env:RELEASE_VERSION
    Label = $label
    Attempt = [int]$env:RELEASE_ATTEMPT
    MacPackages = Join-Path $runRoot 'mac-packages'
    BuildOnly = $env:RELEASE_BUILD_ONLY -eq 'true'
    Stage = $Stage
}
& (Join-Path $PSScriptRoot 'publish-workflow.ps1') @parameters
