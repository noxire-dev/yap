# Installs yap, or brings an installed one up to date:
#   irm https://raw.githubusercontent.com/noxire-dev/yap/main/install.ps1 | iex
# It gets Bun if there is none, puts yap in ~\.yap\app and runs src\install.ts there, which does the rest.
# YAP_HOME is where yap lives, YAP_REPO where it comes from; YAP_NO_PATH=1 leaves your PATH alone. `yap uninstall` takes it all out again.
# ASCII only: Windows PowerShell reads a file without a BOM in the system's code page.

# All of it in one block, so a download that broke off runs nothing. No `exit`: under iex it would close the terminal.
& {
  $ErrorActionPreference = 'Stop'
  $global:LASTEXITCODE = 0
  function Test-Command($Name) { [bool](Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue) }

  try {
    $yapHome = if ($env:YAP_HOME) { $env:YAP_HOME } else { Join-Path $env:USERPROFILE '.yap' }
    $app = Join-Path $yapHome 'app'
    $bunHome = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE '.bun' }
    $bin = Join-Path $bunHome 'bin'

    if (-not (Test-Command git)) { throw 'needs Git for Windows. Run `winget install --id Git.Git -e`, open a new terminal, then run this again.' }

    # For this terminal, so yap works in it right away.
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$bin;$env:Path" }
    if (-not (Test-Command bun)) {
      Write-Host 'Installing Bun, which yap runs on...'
      # In a PowerShell of its own: what it sets or ends stays there.
      powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://bun.sh/install.ps1 | iex' | Out-Null
      if (-not (Test-Command bun)) { throw 'Bun did not install. See https://bun.sh, then run this again.' }
    }

    if (Test-Path (Join-Path $app '.git')) {
      Write-Host 'Updating yap...'
      git -C $app pull -q --ff-only
      if ($LASTEXITCODE) { throw "couldn't update $app. What git says is above." }
    } else {
      if (Test-Path $app) { throw "$app is there and is not yap. Move it away, then run this again." }
      Write-Host 'Getting yap...'
      New-Item -ItemType Directory -Force $yapHome | Out-Null
      $from = if ($env:YAP_REPO) { $env:YAP_REPO } else { 'https://github.com/noxire-dev/yap' }
      git clone -q --depth 1 $from $app
      if ($LASTEXITCODE) { throw "couldn't get yap. What git says is above." }
    }

    Push-Location $yapHome
    try { bun --no-env-file "--config=$app\src\empty.toml" "$app\src\install.ts" } finally { Pop-Location }
    if ($LASTEXITCODE -or $env:YAP_NO_PATH) { return }

    # For every terminal from now on. Read and written raw: %NAMES% in it stay names.
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    try {
      $path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
      $has = ($path -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') }) -contains $bin
      if (-not $has) {
        $key.SetValue('Path', (@($bin) + @($path -split ';' | Where-Object { $_ }) -join ';'), 'ExpandString')
        # Tells what is open that the environment changed; the registry alone does not.
        [Environment]::SetEnvironmentVariable('YAP_INSTALL', '1', 'User')
        [Environment]::SetEnvironmentVariable('YAP_INSTALL', $null, 'User')
      }
    } finally { $key.Close() }
  } catch {
    Write-Host "yap: $($_.Exception.Message)" -ForegroundColor Red
    $global:LASTEXITCODE = 1
  }
}
