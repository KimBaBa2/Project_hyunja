# Run in PowerShell 7 as the Windows account that owns the portal key.
[CmdletBinding()]
param([ValidateSet('Install','Check','Run','Stop','Start','Remove')][string]$Action = 'Check')
$ErrorActionPreference = 'Stop'
$server = Split-Path -Parent $PSScriptRoot
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$name = 'HyunjaArena-' + $identity.User.Value
$exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
# Resolve the signed installation at logon. Codex runtime updates change its versioned path.
$launcher = @(
    '$ErrorActionPreference=''Stop'''
    '$pwsh=Join-Path $env:ProgramFiles ''PowerShell\7\pwsh.exe'''
    'if (!(Test-Path -LiteralPath $pwsh)) { $app=Get-AppxPackage -Name ''OpenAI.CodexPrimaryRuntime*'' | Sort-Object Version -Descending | Select-Object -First 1'
    '$pwsh=Join-Path $app.InstallLocation ''dependencies\native\powershell\pwsh.exe'' }'
    '& $pwsh -NoProfile -NonInteractive -WindowStyle Hidden -File ''.\tools\login-server.ps1'' Run'
    'exit $LASTEXITCODE'
) -join '; '
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -Command "' + $launcher + '"'
$stopFile = Join-Path $server '.tools\login.stop'
$statusFile = Join-Path $server '.tools\login.status'

if ($Action -in @('Install','Run','Start')) {
    $releases = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'HyunjaArena\releases'
    $release = Split-Path -Parent $server
    if ((Split-Path -Parent $release) -ne $releases -or
        (Split-Path -Leaf $release) -notmatch '^[a-f0-9]{12}-[a-f0-9]{8}$' -or
        (Split-Path -Leaf $server) -ne 'Server') {
        throw 'Run install-runtime.ps1 first. Use the private release to start the server.'
    }
}

function Get-ArenaNode {
    $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (!(Test-Path -LiteralPath $node -PathType Leaf)) {
        $runtime = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' |
            Sort-Object Version -Descending | Select-Object -First 1
        if (!$runtime) { throw 'Install Node.js 22.14 or newer.' }
        $node = Join-Path $runtime.InstallLocation 'dependencies\node\bin\node.exe'
    }
    & $node -e 'if (Number.parseInt(process.versions.node) < 22) process.exit(1)'
    if ($LASTEXITCODE -ne 0) { throw 'Update Node.js.' }
    foreach ($file in @('node_modules\ws\package.json','node_modules\qrcode\package.json','src\start.js')) {
        if (!(Test-Path -LiteralPath (Join-Path $server $file) -PathType Leaf)) { throw "Missing $file" }
    }
    $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $server '.tools\cloudflared.exe')
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN="Cloudflare, Inc\."') {
        throw 'Check the Cloudflare publisher signature.'
    }
    if (![Security.Cryptography.CngKey]::Exists('HyunjaArena-Portal-v1')) {
        throw 'Sign in with the Windows account registered for this Site.'
    }
    return $node
}

if ($Action -eq 'Run') {
    Set-Location -LiteralPath $server
    if (Test-Path -LiteralPath $stopFile) { Remove-Item -LiteralPath $stopFile }
    [IO.File]::WriteAllText($statusFile,'starting')
    try {
        $env:PUBLIC_URL = $null
        $env:NODE_OPTIONS = $null
        $env:NODE_PATH = $null
        $node = Get-ArenaNode
        # No console output, URLs, or credentials in the status file.
        & $node src/start.js --internet --admin --background
        if ($LASTEXITCODE -ne 0) { throw 'Server unavailable.' }
        [IO.File]::WriteAllText($statusFile,'stopped')
        exit 0
    } catch {
        [IO.File]::WriteAllText($statusFile,'failed')
        exit 1
    }
}

$task = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($task -and ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or
        $task.Actions[0].WorkingDirectory -ne $server -or $task.Actions[0].Arguments -ne $arguments)) { throw 'A different task already uses this name.' }

if ($Action -eq 'Check') {
    Get-ArenaNode | Out-Null
    if ($task) { $task.State } else { 'Not installed' }
    if (Test-Path -LiteralPath $statusFile) {
        Get-Content -LiteralPath $statusFile
        (Get-Item -LiteralPath $statusFile).LastWriteTime
    }
    return
}
if ($Action -eq 'Install') {
    Get-ArenaNode | Out-Null
    if (!$task) {
        $run = New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $server
        $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
        $logon = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
        $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
        $task = Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $run -Principal $principal -Trigger $logon -Settings $settings -Description 'Hyunja Arena game server and Cloudflare Quick Tunnel. Standby until the Site owner opens a room.'
    }
    'Installed for the current Windows user.'
    return
}
if (!$task) { throw 'No Hyunja login task for this account.' }
if ($Action -eq 'Start') {
    if ($task.State -ne 'Running') { Start-ScheduledTask -InputObject $task }
    return
}
if ($task.State -eq 'Running') {
    [IO.File]::WriteAllText($stopFile,'stop')
    for ($i=0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        if ((Get-ScheduledTask -TaskName $name -TaskPath '\').State -ne 'Running') { break }
    }
    if ((Get-ScheduledTask -TaskName $name -TaskPath '\').State -eq 'Running') {
        throw 'Shutdown is still pending. Check the scheduled task.'
    }
}
if ($Action -eq 'Remove') {
    Unregister-ScheduledTask -InputObject $task -Confirm:$false
}
