[CmdletBinding()]
param(
    [string]$EvidenceDirectory = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$previousLocation = Get-Location
$previousE2EDirectory = $env:ULTRA_E2E_ARTIFACT_DIR

function Get-ToolPath([string]$Name) {
    $command = Get-Command $Name -ErrorAction Stop
    if (-not $command.Source) {
        throw "EXECUTABLE_PATH_UNAVAILABLE:$Name"
    }
    return $command.Source
}

function Invoke-LoggedStep {
    param(
        [string]$Name,
        [string]$Executable,
        [string[]]$Arguments,
        [string]$LogDirectory
    )

    $logPath = Join-Path $LogDirectory ($Name + ".log")
    Write-Host ""
    Write-Host "== $Name =="

    & $Executable @Arguments 2>&1 | Tee-Object -FilePath $logPath | Out-Host
    $exitCode = $LASTEXITCODE

    if ($exitCode -ne 0) {
        throw "STEP_FAILED:$Name (exit $exitCode; see $logPath)"
    }

    return [ordered]@{
        name = $Name
        exit_code = $exitCode
        log = $logPath
    }
}

try {
    Set-Location $root

    $nodePath = Get-ToolPath "node.exe"
    $npmPath = Get-ToolPath "npm.cmd"
    $ffmpegPath = Get-ToolPath "ffmpeg.exe"
    $ffprobePath = Get-ToolPath "ffprobe.exe"

    $nodeVersion = (& $nodePath -p "process.versions.node" 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw "NODE_VERSION_CHECK_FAILED"
    }
    $nodeMajor = [int]($nodeVersion.Split(".")[0])
    if ($nodeMajor -lt 22) {
        throw "NODE_22_OR_NEWER_REQUIRED:found $nodeVersion"
    }

    $ffmpegOutput = & $ffmpegPath -version 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "FFMPEG_VERSION_CHECK_FAILED"
    }
    $ffprobeOutput = & $ffprobePath -version 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "FFPROBE_VERSION_CHECK_FAILED"
    }

    if (-not $EvidenceDirectory) {
        $home = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
        $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmss")
        $EvidenceDirectory = Join-Path $home (Join-Path "ultra-owner-acceptance" $stamp)
    }
    $EvidenceDirectory = [System.IO.Path]::GetFullPath($EvidenceDirectory)
    $logsDirectory = Join-Path $EvidenceDirectory "logs"
    $outputsDirectory = Join-Path $EvidenceDirectory "outputs"
    New-Item -ItemType Directory -Force -Path $logsDirectory, $outputsDirectory | Out-Null

    $commit = "unknown"
    $git = Get-Command "git.exe" -ErrorAction SilentlyContinue
    if ($git -and $git.Source) {
        $candidateCommit = (& $git.Source rev-parse HEAD 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and $candidateCommit -match "^[a-f0-9]{40}$") {
            $commit = $candidateCommit
        }
    }

    $steps = @()
    $steps += Invoke-LoggedStep -Name "unit-tests" -Executable $npmPath -Arguments @("test") -LogDirectory $logsDirectory
    $steps += Invoke-LoggedStep -Name "syntax-and-policy-checks" -Executable $npmPath -Arguments @("run", "check") -LogDirectory $logsDirectory

    $env:ULTRA_E2E_ARTIFACT_DIR = $outputsDirectory
    $steps += Invoke-LoggedStep -Name "synthetic-media-render-e2e" -Executable $npmPath -Arguments @("run", "test:e2e") -LogDirectory $logsDirectory

    $doctorPath = Join-Path $logsDirectory "ultra-doctor.json"
    $doctorOutput = & $nodePath (Join-Path $root "bin/ultra.js") doctor 2>&1
    $doctorExitCode = $LASTEXITCODE
    $doctorText = ($doctorOutput | Out-String).Trim()
    Set-Content -Path $doctorPath -Value $doctorText -Encoding UTF8
    if ($doctorExitCode -ne 0) {
        throw "ULTRA_DOCTOR_FAILED:see $doctorPath"
    }
    $doctor = $doctorText | ConvertFrom-Json
    if (-not $doctor.node.supported) {
        throw "ULTRA_DOCTOR_NODE_UNSUPPORTED"
    }
    if (-not $doctor.media_runtime.can_render) {
        throw "ULTRA_DOCTOR_RENDER_RUNTIME_UNAVAILABLE"
    }
    $steps += [ordered]@{
        name = "ultra-doctor"
        exit_code = 0
        log = $doctorPath
    }

    $outputs = @()
    Get-ChildItem -Path $outputsDirectory -File -Recurse | ForEach-Object {
        $hash = Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256
        $outputs += [ordered]@{
            path = $_.FullName
            bytes = $_.Length
            sha256 = $hash.Hash.ToLowerInvariant()
        }
    }

    $summary = [ordered]@{
        schema_version = "ultra.owner-device-acceptance.v1"
        status = "PASS"
        tested_at_utc = (Get-Date).ToUniversalTime().ToString("o")
        repository = "znth8/ultra-local"
        source_commit = $commit
        operating_system = [System.Environment]::OSVersion.VersionString
        node_version = $nodeVersion
        ffmpeg_version = [string]$ffmpegOutput[0]
        ffprobe_version = [string]$ffprobeOutput[0]
        doctor = $doctor
        steps = $steps
        outputs = $outputs
        evidence_directory = $EvidenceDirectory
        scope = "synthetic local render and runtime acceptance; no original user media is modified"
        network_or_external_services_used = $false
        public_package_build_run = $false
        note = "This report proves checks on the machine that ran this script only. It is not a KIT/Drive transfer receipt."
    }

    $summaryPath = Join-Path $EvidenceDirectory "acceptance-summary.json"
    $summary | ConvertTo-Json -Depth 12 | Set-Content -Path $summaryPath -Encoding UTF8

    Write-Host ""
    Write-Host "ULTRA_OWNER_DEVICE_ACCEPTANCE_PASS"
    Write-Host "Evidence: $EvidenceDirectory"
    Write-Host "Summary:  $summaryPath"
}
catch {
    $failure = $_.Exception.Message
    if ($EvidenceDirectory) {
        try {
            New-Item -ItemType Directory -Force -Path $EvidenceDirectory | Out-Null
            Set-Content -Path (Join-Path $EvidenceDirectory "acceptance-failure.txt") -Value $failure -Encoding UTF8
        }
        catch {
            Write-Warning "Unable to write failure evidence: $($_.Exception.Message)"
        }
    }
    Write-Error $failure
    exit 1
}
finally {
    $env:ULTRA_E2E_ARTIFACT_DIR = $previousE2EDirectory
    Set-Location $previousLocation
}
