# GitHub Actions adapter for the local staged workstation script.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference = 'Stop'
if ($env:RELEASE_RUN -notmatch '^[1-9][0-9]{0,19}$' -or $env:RELEASE_ATTEMPT -notmatch '^[1-9][0-9]{0,3}$') {
    throw 'Expected a valid GitHub run and attempt.'
}
$label = "actions-release-$env:RELEASE_RUN"
. (Join-Path $PSScriptRoot 'actions-paths.ps1')
$repository = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$paths = Get-ReleaseRunnerPaths $repository
$runRoot = Join-Path $paths.Output "actions/$label"
$parameters = @{
    Revision = $env:RELEASE_SOURCE
    Version = $env:RELEASE_VERSION
    Label = $label
    Attempt = [int]$env:RELEASE_ATTEMPT
    MacPackages = Join-Path $runRoot 'mac-packages'
    IntelMacPackages = Join-Path $paths.Output "intel-mac-packages/$env:RELEASE_SOURCE"
    BuildOnly = $env:RELEASE_BUILD_ONLY -eq 'true'
    Stage = $Stage
}
& (Join-Path $PSScriptRoot 'publish-workflow.ps1') @parameters
