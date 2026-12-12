# Runner configuration and receipts are intentionally outside the disposable CI source checkout.
function Get-ReleaseRunnerPaths([string]$Repository) {
    if ($env:GITHUB_ACTIONS -eq 'true') {
        if (-not $env:VAULTS_RUNNER_CONFIG -or -not [IO.Path]::IsPathFullyQualified($env:VAULTS_RUNNER_CONFIG) -or
            -not $env:VAULTS_RUNNER_OUTPUT -or -not [IO.Path]::IsPathFullyQualified($env:VAULTS_RUNNER_OUTPUT)) {
            throw 'The release runner needs absolute private config and output directory paths.'
        }
        $source = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Repository))
        $config = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($env:VAULTS_RUNNER_CONFIG))
        $output = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($env:VAULTS_RUNNER_OUTPUT))
        foreach ($path in @($config,$output)) {
            if ($path -eq $source -or $path.StartsWith($source + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {
                throw 'Keep runner config and receipts outside its checkout.'
            }
        }
        return @{ Config = $config; Output = $output; Isolated = $true }
    }
    return @{ Config = (Join-Path $Repository '.cloudflare-deploy'); Output = (Join-Path (Split-Path $Repository) '127Vaults-Releases'); Isolated = $false }
}
function Assert-RunnerCheckout([string]$Revision, [bool]$Isolated) {
    $branch = git branch --show-current
    if ($LASTEXITCODE) { throw 'Could not read the release checkout branch.' }
    $head = git rev-parse HEAD
    if ($LASTEXITCODE) { throw 'Could not read the release checkout source.' }
    $dirty = git status --porcelain
    if ($LASTEXITCODE -or $head -ne $Revision -or $dirty -or
        ($Isolated -and $branch) -or (-not $Isolated -and $branch -ne 'main')) {
        throw 'Use a clean release checkout at the dispatched source (detached in CI; main for direct local runs).'
    }
}
