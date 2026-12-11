param(
  [Parameter(Mandatory = $true)][ValidateSet('msi', 'nsis')][string]$Format,
  [Parameter(Mandatory = $true)][string]$CurrentInstaller,
  [Parameter(Mandatory = $true)][string]$CurrentVersion,
  [string]$PreviousInstaller,
  [string]$PreviousVersion,
  [string]$InstallRoot,
  [switch]$NativeData,
  [switch]$SkipLaunch,
  [switch]$RequireSignature
)

$ErrorActionPreference = 'Stop'
if ($env:ZICHAN_INSTALLER_VM -ne '1') {
  throw 'Installer smoke test modifies Windows installation state. Set ZICHAN_INSTALLER_VM=1 inside a disposable VM.'
}
if ([bool]$PreviousInstaller -ne [bool]$PreviousVersion) {
  throw 'PreviousInstaller and PreviousVersion must be supplied together.'
}
if ($NativeData -and ($SkipLaunch -or -not $PreviousInstaller)) { throw 'NativeData requires a previous installer and real application launches.' }
$evidence = if ($env:ZICHAN_INSTALLER_EVIDENCE_DIR) { $env:ZICHAN_INSTALLER_EVIDENCE_DIR } else { Join-Path $PWD "ci-artifacts/installer-native-$Format" }
if ($NativeData) {
  New-Item -ItemType Directory -Force $evidence | Out-Null
  $env:ZICHAN_INSTALLER_EVIDENCE_DIR = $evidence
}
if ($PreviousInstaller -and ([version]$PreviousVersion -ge [version]$CurrentVersion)) {
  throw 'PreviousVersion must be lower than CurrentVersion for an upgrade test.'
}
if (-not $InstallRoot) {
  $InstallRoot = if ($Format -eq 'msi') {
    Join-Path $env:ProgramFiles '有本'
  } else {
    Join-Path $env:LOCALAPPDATA '有本'
  }
}
$CurrentInstaller = (Resolve-Path -LiteralPath $CurrentInstaller).Path
if ($PreviousInstaller) { $PreviousInstaller = (Resolve-Path -LiteralPath $PreviousInstaller).Path }
$dataRoot = Join-Path $env:LOCALAPPDATA 'com.zichan.ledger'
if (Test-Path -LiteralPath $dataRoot) { throw "VM must start without application data: $dataRoot" }
if (Test-Path -LiteralPath $InstallRoot) { throw "VM must start without an existing installation: $InstallRoot" }
if ($Format -eq 'msi' -and -not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'MSI smoke test requires an elevated VM shell'
}
if ($NativeData -and -not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'NativeData requires an elevated disposable VM for its temporary WebView2 test configuration' }

function Assert-Signature([string]$path) {
  if (-not $RequireSignature) { return }
  $signature = Get-AuthenticodeSignature -LiteralPath $path
  if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate) {
    throw "Missing trusted signature or timestamp: $path"
  }
}

function Install-Package([string]$path, [string]$label) {
  Write-Output "Starting $Format $label installation"
  Assert-Signature $path
  if ($Format -eq 'msi') {
    $log = if ($NativeData) { Join-Path $evidence "$label-msi.log" } else { Join-Path $env:TEMP "zichan-$label-msi.log" }
    $arguments = "/i `"$path`" INSTALLDIR=`"$InstallRoot`" /qn /norestart /L*v `"$log`""
    $process = Start-Process -FilePath msiexec.exe -ArgumentList $arguments -WindowStyle Hidden -PassThru
  } else {
    $process = Start-Process -FilePath $path -ArgumentList "/S /D=$InstallRoot" -WindowStyle Hidden -PassThru
  }
  # Wait for the installer client, rather than Start-Process -Wait's descendant
  # tree (a WebView2 installer may leave an updater service running).
  $null = $process.Handle
  if (-not $process.WaitForExit(600000)) { throw "$label installer client timed out after 10 minutes" }
  $process.Refresh()
  if ($process.ExitCode -ne 0) {
    if ($Format -eq 'msi' -and (Test-Path -LiteralPath $log)) {
      Get-Content -LiteralPath $log -Tail 80 | Write-Output
    }
    throw "$label installation failed with exit code $($process.ExitCode)"
  }
  Write-Output "Completed $Format $label installation"
}

function Assert-Installation([string]$version) {
  $exe = Join-Path $InstallRoot 'zichan.exe'
  $markerPath = Join-Path $InstallRoot 'installed-mode.json'
  $manifestPath = Join-Path $InstallRoot 'installed-files.json'
  foreach ($path in @($exe, $markerPath, $manifestPath, (Join-Path $InstallRoot 'server/node.exe'), (Join-Path $InstallRoot 'server/server.mjs'), (Join-Path $InstallRoot 'server/web/index.html'))) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Installed file missing: $path" }
  }
  if (Test-Path -LiteralPath (Join-Path $InstallRoot 'portable-mode.json')) { throw 'Portable marker leaked into installer' }
  if (Test-Path -LiteralPath (Join-Path $InstallRoot 'data')) { throw 'User data appeared in install directory' }
  $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($marker.appVersion -ne $version -or $manifest.appVersion -ne $version) { throw 'Installed version mismatch' }
  if ([version]$version -ge [version]'0.3.3' -and (Get-Content -LiteralPath (Join-Path $InstallRoot 'installer-channel.txt') -Raw).Trim() -ne $Format) { throw 'Installed MSI/NSIS update channel mismatch' }
  $expected = @{}
  foreach ($file in $manifest.files) {
    $expected[$file.path.ToLowerInvariant()] = $true
    $path = Join-Path $InstallRoot ($file.path.Replace('/', '\'))
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Manifest file missing: $path" }
    $info = Get-Item -LiteralPath $path
    if ($info.Length -ne $file.bytes -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) {
      throw "Installed resource differs from manifest: $path"
    }
  }
  $server = Join-Path $InstallRoot 'server'
  foreach ($file in Get-ChildItem -LiteralPath $server -File -Recurse) {
    $relative = ('server/' + $file.FullName.Substring($server.Length + 1).Replace('\', '/')).ToLowerInvariant()
    if (-not $expected.ContainsKey($relative)) { throw "Unexpected installed resource: $relative" }
  }
  Assert-Signature $exe
  return $exe
}

function Start-And-Close([string]$exe, [string]$stage) {
  $process = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru
  try {
    if ($NativeData) {
      $env:ZICHAN_INSTALLER_EXPECTED_VERSION = if ($stage -eq 'seed') { $PreviousVersion } else { $CurrentVersion }
      & node tools/e2e/installer-native-data.mjs $stage 2>&1 | Tee-Object -FilePath (Join-Path $evidence "$stage.log")
      if ($LASTEXITCODE -ne 0) { throw "Native ledger acceptance failed: $stage" }
      return
    }
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath (Join-Path $dataRoot 'runtime/app.lock'))) {
      if ($process.HasExited) { throw "Installed executable exited early: $($process.ExitCode)" }
      Start-Sleep -Milliseconds 500
    }
    if (-not (Test-Path -LiteralPath (Join-Path $dataRoot 'runtime/app.lock'))) { throw 'Installed app did not initialize user data' }
  } finally {
    if (-not $process.HasExited) {
      $null = $process.CloseMainWindow()
      if (-not $process.WaitForExit(10000)) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        $null = $process.WaitForExit(10000)
      }
    }
    $exitDeadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $exitDeadline -and (Get-Process -Name 'zichan' -ErrorAction SilentlyContinue)) {
      Start-Sleep -Milliseconds 300
    }
    if ($NativeData) {
      $browserDeadline = (Get-Date).AddSeconds(20)
      do {
        $browsers = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*com.zichan.ledger*' })
        if (-not $browsers.Count) { break }
        Start-Sleep -Milliseconds 300
      } while ((Get-Date) -lt $browserDeadline)
      if ($browsers.Count) { throw 'Native WebView2 did not exit; refusing to hash a live user profile' }
    }
  }
}

function Data-Hashes {
  $hashes = [ordered]@{}
  foreach ($file in Get-ChildItem -LiteralPath $dataRoot -File -Recurse | Sort-Object FullName) {
    $relative = $file.FullName.Substring($dataRoot.Length + 1).Replace('\', '/')
    $hashes[$relative] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  return $hashes
}
function Assert-Data-Preserved($before, [string]$stage) {
  $after = Data-Hashes
  $before | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $evidence "$stage-before-data-sha256.json")
  $after | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $evidence "$stage-data-sha256.json")
  if (($before | ConvertTo-Json -Compress) -cne ($after | ConvertTo-Json -Compress)) {
    $changed = @(@($before.Keys) + @($after.Keys) | Sort-Object -Unique | Where-Object { $before[$_] -cne $after[$_] })
    throw "Installer modified user data during ${stage}: $($changed -join ', ')"
  }
}

$debugPolicy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
if ($NativeData) {
  # Hosted runners are elevated; WebView2 ignores environment / HKCU flags.
  # Only this disposable VM and this executable receive a loopback test endpoint.
  if (Get-ItemProperty -Path $debugPolicy -Name 'zichan.exe' -ErrorAction SilentlyContinue) { throw 'Existing WebView2 test policy would be overwritten' }
  New-Item -Path $debugPolicy -Force | Out-Null
  New-ItemProperty -Path $debugPolicy -Name 'zichan.exe' -Value '--remote-debugging-port=19341 --remote-debugging-address=127.0.0.1 --disable-gpu' -PropertyType String -Force | Out-Null
}
try {
$initialInstaller = if ($PreviousInstaller) { $PreviousInstaller } else { $CurrentInstaller }
$initialVersion = if ($PreviousVersion) { $PreviousVersion } else { $CurrentVersion }
Install-Package $initialInstaller 'initial'
$exe = Assert-Installation $initialVersion
if ($SkipLaunch) { New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null }
else { Start-And-Close $exe 'seed' }
$sentinel = Join-Path $dataRoot 'installer-smoke-preserve.txt'
'keep user data across upgrade and uninstall' | Set-Content -LiteralPath $sentinel -Encoding UTF8
if ($PreviousInstaller) {
  if ($NativeData) {
    foreach ($critical in @('ledger/ledger.sqlite', 'security/sync-vault.hold', 'security/stronghold-salt.txt')) {
      if (-not (Test-Path -LiteralPath (Join-Path $dataRoot $critical))) { throw "Native fixture missing: $critical" }
    }
    $beforeUpgrade = Data-Hashes
  }
  Install-Package $CurrentInstaller 'upgrade'
  $exe = Assert-Installation $CurrentVersion
  if (-not (Test-Path -LiteralPath $sentinel)) { throw 'Upgrade removed user data' }
  if ($NativeData) { Assert-Data-Preserved $beforeUpgrade 'upgrade' }
  if (-not $SkipLaunch) { Start-And-Close $exe 'verify-upgrade' }
  if ($NativeData) { Start-And-Close $exe 'verify-restart'; $beforeUninstall = Data-Hashes }
}
if ($Format -eq 'msi') {
  $log = if ($NativeData) { Join-Path $evidence 'uninstall-msi.log' } else { Join-Path $env:TEMP 'zichan-uninstall-msi.log' }
  $arguments = "/x `"$CurrentInstaller`" /qn /norestart /L*v `"$log`""
  $process = Start-Process -FilePath msiexec.exe -ArgumentList $arguments -WindowStyle Hidden -PassThru
} else {
  $uninstaller = Get-ChildItem -LiteralPath $InstallRoot -File -Filter 'uninstall*.exe' | Select-Object -First 1
  if (-not $uninstaller) { throw 'NSIS uninstaller missing' }
  Assert-Signature $uninstaller.FullName
  $process = Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -WindowStyle Hidden -PassThru
}
$null = $process.Handle
if (-not $process.WaitForExit(600000)) { throw 'Uninstaller client timed out after 10 minutes' }
$process.Refresh()
if ($process.ExitCode -ne 0) {
  if ($Format -eq 'msi' -and (Test-Path -LiteralPath $log)) {
    Get-Content -LiteralPath $log -Tail 80 | Write-Output
  }
  throw "Uninstall failed with exit code $($process.ExitCode)"
}
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline -and (Test-Path -LiteralPath (Join-Path $InstallRoot 'zichan.exe'))) { Start-Sleep -Milliseconds 500 }
if (Test-Path -LiteralPath (Join-Path $InstallRoot 'zichan.exe')) { throw 'Uninstall left the executable behind' }
if (-not (Test-Path -LiteralPath $sentinel)) { throw 'Uninstall removed user data' }
if ($NativeData) {
  Assert-Data-Preserved $beforeUninstall 'uninstall'
  Install-Package $CurrentInstaller 'reinstall'
  $exe = Assert-Installation $CurrentVersion
  Assert-Data-Preserved $beforeUninstall 'reinstall'
  Start-And-Close $exe 'verify-reinstall'
  @{ format=$Format; previousVersion=$PreviousVersion; currentVersion=$CurrentVersion; stages=@('seed','upgrade','verify-upgrade','verify-restart','uninstall','reinstall','verify-reinstall'); result='PASS' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $evidence 'result.json')
}
Write-Output "PASS $Format install, $(if ($PreviousInstaller) { 'upgrade, ' })uninstall, resource integrity, and user-data preservation"
} finally {
  if ($NativeData) { Remove-ItemProperty -Path $debugPolicy -Name 'zichan.exe' -ErrorAction SilentlyContinue }
}
