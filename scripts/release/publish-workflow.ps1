# Complete protected release on the provisioned workstation. Uses the established release-set engine.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Revision,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{0,79}$')][string]$Label,
    [ValidateRange(1,9999)][int]$Attempt = 1,
    [string]$MacPackages,
    [switch]$Plan,
    [switch]$BuildOnly,
    [ValidateSet('Source','Preflight','Sites','WorkspaceCheck','WorkspaceTest','PackageExtension','PackageDesktop','PackageCli','PackageServer','PackageInstaller','PackageSeal','Accept','RunnerSignIn','RunnerSignInBeforeDeploy','CodeQL','Deploy','Live','PostCheck','PostTest','Notes','GitHub','VerifyGitHub','Finalize')][string]$Stage
)
$ErrorActionPreference = 'Stop'
if (-not $Plan -and -not $Stage) { throw 'Specify a release workflow stage, or use -Plan.' }
if ($Plan -and $Stage) { throw 'Specify either a release workflow stage or -Plan.' }
$publishStages = @('RunnerSignIn','RunnerSignInBeforeDeploy','CodeQL','Deploy','Live','PostCheck','PostTest','Notes','GitHub','VerifyGitHub','Finalize')
if ($BuildOnly -and $Stage -in $publishStages) { throw 'Build-only requests cannot call publish stages.' }
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'
$repository = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Set-Location -LiteralPath $repository
. (Join-Path $PSScriptRoot 'actions-paths.ps1')
$paths = Get-ReleaseRunnerPaths $repository
Assert-RunnerCheckout $Revision $paths.Isolated
$sourceGate = if ($paths.Isolated) { 'actions' } else { 'sync' }
$mainRefspec = '+refs/heads/main:refs/remotes/origin/main'
$runRoot = Join-Path $paths.Output "actions/$Label"
New-Item -ItemType Directory -Path $runRoot -Force | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $runRoot /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE) { throw 'Could not protect the release run directory.' }
$configPath = Join-Path $runRoot 'release-set.json'
$requestPath = Join-Path $runRoot 'request.json'
$request = @{sourceRevision=$Revision;version=$Version;label=$Label;buildOnly=[bool]$BuildOnly}
if (Test-Path -LiteralPath $requestPath) {
    $old=Get-Content -LiteralPath $requestPath -Raw | ConvertFrom-Json
    if ($old.sourceRevision -ne $Revision -or $old.version -ne $Version -or $old.label -ne $Label -or [bool]$old.buildOnly -ne [bool]$BuildOnly) { throw 'This run label belongs to a different source or version.' }
} else {
    $originalConfig=Join-Path $paths.Config 'release-set.json'
    $originalDirectory=Split-Path $originalConfig
    $settings=if(Test-Path -LiteralPath $originalConfig){Get-Content -LiteralPath $originalConfig -Raw | ConvertFrom-Json -AsHashtable}else{@{}}
    foreach($field in @('deploymentConfig','cacheRoot','composeProvider','sevenZip','r2CredentialsFile','issuerPublicKeys','acceptanceIssuerPrivateKey')) {
        if($settings[$field] -and -not [IO.Path]::IsPathRooted($settings[$field])){$settings[$field]=[IO.Path]::GetFullPath((Join-Path $originalDirectory $settings[$field]))}
    }
    if(-not $settings.deploymentConfig){$settings.deploymentConfig=Join-Path $originalDirectory 'config.json'}
    $settings.outputRoot=Join-Path $runRoot 'packages'; $settings.version=$Version
    if($MacPackages){$settings.macPackages=[IO.Path]::GetFullPath($MacPackages)}
    $settings | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $configPath -Encoding utf8NoBOM
    $request | ConvertTo-Json | Set-Content -LiteralPath $requestPath -Encoding utf8NoBOM
}
$settings=Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$cacheRoot=if($settings.cacheRoot){$settings.cacheRoot}else{Join-Path ([Environment]::GetFolderPath('UserProfile')) '.127vaults-release-cache'}
$setRoot=Join-Path $cacheRoot "sets/$Label"
$receiptName = if($Stage){"attempt-$Attempt-$Stage"}else{"attempt-$Attempt"}
$logPath=Join-Path $runRoot "$receiptName.log"
$receiptPath=Join-Path $runRoot "$receiptName.json"
if((Test-Path -LiteralPath $logPath) -or (Test-Path -LiteralPath $receiptPath)){throw 'Use a fresh attempt number; earlier receipts are retained.'}
$record=[ordered]@{schemaVersion=1;stage=$Stage;sourceRevision=$Revision;version=$Version;label=$Label;attempt=$Attempt;plan=[bool]$Plan;status='running';startedAt=[DateTime]::UtcNow.ToString('o');steps=@();setRoot=$setRoot;outputRoot=$settings.outputRoot}
function Invoke-ReleaseStep([string]$Name,[string]$Command,[string[]]$Arguments) {
    $step=[ordered]@{name=$Name;status='running';startedAt=[DateTime]::UtcNow.ToString('o')}; $record.steps+=$step
    Write-Output "Checking $Name..."
    try { & $Command @Arguments 2>&1 | Out-Host; $step.exitCode=$LASTEXITCODE; if($LASTEXITCODE -ne 0){throw "$Name failed (exit $LASTEXITCODE)."}; $step.status='passed' }
    catch {$step.status='failed';throw}
    finally {$step.finishedAt=[DateTime]::UtcNow.ToString('o')}
}
Start-Transcript -LiteralPath $logPath | Out-Null
try {
    if ($Plan -or $Stage -eq 'Source') { Invoke-ReleaseStep 'Committed versioned notes' 'node' @('scripts/release/workflow-gates.mjs','notes',$Version) }
    $setArgs = @('-NoProfile','-File','./release-set.ps1')
    $configArgs = @('-Config',$configPath,'-Ref',$Revision,'-Label',$Label)
    if($Plan) {
        Invoke-ReleaseStep 'Coordinated release plan' 'pwsh' @('-NoProfile','-File','./release-set.ps1','build','-Config',$configPath,'-Ref',$Revision,'-Label',$Label,'-Plan')
    } elseif ($Stage -eq 'Preflight') {
        if(-not $MacPackages -or -not (Test-Path -LiteralPath $MacPackages -PathType Container)){throw 'Verified experimental Mac packages from this Actions run are required.'}
        Invoke-ReleaseStep 'Intel Mac package source and checksum verification' 'node' @('scripts/release/experimental-mac.mjs','verify',$MacPackages,$Version,$Revision)
        Invoke-ReleaseStep 'Provision and build reviewed browser cryptography' 'node' @('scripts/build-fixture.mjs','--provision')
    } elseif ($Stage -eq 'Source') {
        Invoke-ReleaseStep 'Fetch remote main' 'git' @('fetch','origin',$mainRefspec)
        Invoke-ReleaseStep 'Pinned source and pushed main' 'node' @('scripts/release/workflow-gates.mjs',$sourceGate,$Revision)
    } elseif ($Stage -eq 'Sites') {
        Invoke-ReleaseStep 'Local sites' 'pnpm' @('test:sites')
    } elseif ($Stage -eq 'WorkspaceCheck') {
        Invoke-ReleaseStep 'Workspace checks before build' 'pnpm' @('check')
    } elseif ($Stage -eq 'WorkspaceTest') {
        Invoke-ReleaseStep 'Workspace tests before build' 'pnpm' @('test')
    } elseif ($Stage.StartsWith('Package')) {
        $part = $Stage.Substring('Package'.Length).ToLowerInvariant()
        Invoke-ReleaseStep "Release packaging: $part" 'pwsh' ($setArgs + @('package') + $configArgs + @('-PackagePart',$part))
    } else {
        if ($Stage -eq 'Accept') {
            Invoke-ReleaseStep 'Packaged server acceptance and restore' 'pwsh' ($setArgs + @('accept') + $configArgs)
        }
        $build = Get-Content -LiteralPath (Join-Path $setRoot 'build.json') -Raw | ConvertFrom-Json
        if ($build.status -ne 'tested' -or $build.revision -ne $Revision -or $build.releaseDirectories.Count -ne 10 -or
            @($build.versions.PSObject.Properties | Where-Object {$_.Value -ne $Version}).Count) {
            throw 'Tested packages do not match the dispatched source and coordinated version.'
        }
        if ($Stage -eq 'Accept' -and $env:GITHUB_STEP_SUMMARY) {
            $catalogue = Get-Content -LiteralPath $build.catalogueFile -Raw | ConvertFrom-Json
            @("### Tested release $Version", "Source: ``$Revision``", '', 'Packaged server acceptance and restore passed.', '', '| Package | SHA-256 |', '| --- | --- |') | Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY
            $catalogue.artifacts | Where-Object { -not $_.supporting } | ForEach-Object {
                "| $($_.filename) | ``$($_.sha256)`` |" | Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY
            }
        }
        switch ($Stage) {
            { $_ -in 'RunnerSignIn','RunnerSignInBeforeDeploy' } {
                if ($Stage -eq 'RunnerSignInBeforeDeploy' -and $paths.Isolated) {
                    Invoke-ReleaseStep 'Refresh main before deployment' 'git' @('fetch','origin',$mainRefspec)
                    Invoke-ReleaseStep 'Dispatched source remains reachable from main' 'node' @('scripts/release/workflow-gates.mjs','actions',$Revision)
                }
                Invoke-ReleaseStep 'Sign in with the enrolled Admin runner device' 'node' @('scripts/ops/admin-runner-device.mjs','check',$settings.deploymentConfig)
            }
            'CodeQL' {
                Invoke-ReleaseStep 'Exact-source CodeQL review' 'node' @('scripts/release/codeql-gate.mjs',$Revision,(Join-Path $runRoot "codeql-attempt-$Attempt.json"))
            }
            'Deploy' {
                Invoke-ReleaseStep 'Cloudflare backup, private upload and deployment' 'pwsh' ($setArgs + @('deploy') + $configArgs)
            }
            'Live' {
                Invoke-ReleaseStep 'Cloudflare protected delivery verification' 'pwsh' ($setArgs + @('verify-deployment') + $configArgs)
            }
            'PostCheck' { Invoke-ReleaseStep 'Workspace checks after deployment' 'pnpm' @('check') }
            'PostTest' { Invoke-ReleaseStep 'Workspace tests after deployment' 'pnpm' @('test') }
            'Notes' {
                $active = Get-Content -LiteralPath $settings.deploymentConfig -Raw | ConvertFrom-Json
                $notes = Invoke-WebRequest -Uri "$($active.origin)/downloads" -Headers @{'Cache-Control'='no-cache'}
                $anchor = 'version-' + $Version.Replace('.','-')
                if ($notes.StatusCode -ne 200 -or -not $notes.Content.Contains(('id="{0}"' -f $anchor))) { throw 'Versioned public release notes are not live.' }
                $record.siteNotes = "$($active.origin)/downloads#$anchor"
            }
            'GitHub' {
                Invoke-ReleaseStep 'Verify tested package checksums before GitHub upload' 'pwsh' ($setArgs + @('publish') + $configArgs + @('-Plan'))
                if (-not $paths.Isolated) { Invoke-ReleaseStep 'Push completed main' 'git' @('push','origin','main') }
                Invoke-ReleaseStep 'Fetch immediately before GitHub tag creation' 'git' @('fetch','origin',$mainRefspec)
                if ($paths.Isolated) {
                    Invoke-ReleaseStep 'Dispatched source remains reachable from main' 'node' @('scripts/release/workflow-gates.mjs','actions',$Revision)
                } else {
                    Invoke-ReleaseStep 'Reachable source and synchronized main' 'node' @('scripts/release/workflow-gates.mjs','tag',$Revision,$Version)
                }
                Invoke-ReleaseStep 'GitHub release with verified installer assets' 'node' @('scripts/release/github.mjs',"v$Version",$Revision,"docs/release/$Version.md",'--publish',$settings.outputRoot,$settings.outputRoot)
            }
            'VerifyGitHub' {
                Invoke-ReleaseStep 'Verify GitHub release and uploaded assets' 'node' @('scripts/release/github.mjs',"v$Version",$Revision,"docs/release/$Version.md",'--plan',$settings.outputRoot,$settings.outputRoot)
            }
            'Finalize' {
                if (-not $paths.Isolated) { Invoke-ReleaseStep 'Push final related main state' 'git' @('push','origin','main') }
                Invoke-ReleaseStep 'Final remote synchronization' 'git' @('fetch','origin',$mainRefspec)
                if ($paths.Isolated) {
                    Invoke-ReleaseStep 'Dispatched source remains reachable from main' 'node' @('scripts/release/workflow-gates.mjs','actions',$Revision)
                } else {
                    Invoke-ReleaseStep 'Final source gate' 'node' @('scripts/release/workflow-gates.mjs','tag',$Revision,$Version)
                }
                Copy-Item -LiteralPath (Join-Path $runRoot 'latest-release-set.json') -Destination (Join-Path $paths.Config 'latest-release-set.json') -Force
                $record.githubRelease = "https://github.com/$env:GITHUB_REPOSITORY/releases/tag/v$Version"
            }
        }
    }
    $record.status='passed'; Write-Output "Release workflow passed for $Version (plan: $([bool]$Plan))."
} catch {$record.status='failed';$record.error=$_.Exception.Message;throw}
finally {
    $record.finishedAt=[DateTime]::UtcNow.ToString('o')
    $record | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $receiptPath -Encoding utf8NoBOM
    if($env:GITHUB_STEP_SUMMARY){"$receiptName`: 127Vaults $Version $($record.status). Source: $Revision." | Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY}
    Stop-Transcript | Out-Null
}
