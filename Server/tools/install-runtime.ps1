#requires -Version 7.4
# Build a new private release from a reviewed commit. Switching the logon task is separate.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Commit)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$local = [Environment]::GetFolderPath('LocalApplicationData')
$self = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted = @($self, 'S-1-5-18', 'S-1-5-32-544') # user, SYSTEM, Administrators
$git = (Get-Command git.exe -CommandType Application).Source
if (!$git.StartsWith($env:ProgramFiles + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use a system-installed Git executable.'
}

function Assert-ArenaDirectory([string]$Path, [switch]$Private) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Not a regular directory: $Path"
    }
    $acl = Get-Acl -LiteralPath $Path
    $sid = [Security.Principal.SecurityIdentifier]
    $owner = $acl.GetOwner($sid).Value
    if ($owner -notin $trusted -or ($Private -and $owner -ne $self)) {
        throw "Unexpected owner: $Path"
    }
    foreach ($rule in $acl.GetAccessRules($true,$true,$sid)) {
        if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue }
        # Write, delete (including children), change ACL, take ownership, generic write/all.
        if ($Private -or (($rule.PropagationFlags -band 2) -eq 0 -and ([int]$rule.FileSystemRights -band 0x500D0156))) {
            throw "Unexpected permission on $Path"
        }
    }
}

function New-ArenaDirectory([string]$Path, [switch]$Exclusive) {
    if (Test-Path -LiteralPath $Path) {
        if ($Exclusive) { throw 'The release directory already exists.' }
    } else {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetAccessRuleProtection($true,$false)
        $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($self))
        foreach ($principal in $trusted) {
            $id = [Security.Principal.SecurityIdentifier]::new($principal)
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                $id,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
        }
        # Apply this ACL at creation, without a writable intermediate directory.
        [IO.FileSystemAclExtensions]::CreateDirectory($acl,$Path) | Out-Null
    }
    Assert-ArenaDirectory $Path -Private
}

function Copy-ArenaBlob([string]$Id, [string]$Path) {
    [IO.Directory]::CreateDirectory((Split-Path -Parent $Path)) | Out-Null
    $info = [Diagnostics.ProcessStartInfo]::new($git)
    $info.UseShellExecute = $false
    $info.RedirectStandardOutput = $true
    foreach ($arg in @('--no-replace-objects','-C',$repo,'cat-file','blob',$Id)) { $info.ArgumentList.Add($arg) }
    $file = [IO.File]::Open($Path,'CreateNew','Write','None')
    try {
        $proc = [Diagnostics.Process]::Start($info)
        try {
            $proc.StandardOutput.BaseStream.CopyTo($file)
            $proc.WaitForExit()
            if ($proc.ExitCode) { throw "Could not read committed file: $Path" }
        } finally { $proc.Dispose() }
    } finally { $file.Dispose() }
}

function Install-ArenaPackage([string]$Path, $Package) {
    if ($Package.integrity -cnotmatch '^sha512-[A-Za-z0-9+/]{86}==$' -or
        $Package.resolved -cnotmatch '^https://registry\.npmjs\.org/[a-z0-9_-]+/-/[a-zA-Z0-9_.-]+\.tgz$') {
        throw "Expected a pinned npm package: $Path"
    }
    $digest = [Convert]::ToHexString([Convert]::FromBase64String($Package.integrity.Substring(7))).ToLowerInvariant()
    $cache = Join-Path $local "npm-cache\_cacache\content-v2\sha512\$($digest.Substring(0,2))\$($digest.Substring(2,2))\$($digest.Substring(4))"
    if (Test-Path -LiteralPath $cache -PathType Leaf) {
        $bytes = [IO.File]::ReadAllBytes($cache)
    } else {
        $bytes = $client.GetByteArrayAsync($Package.resolved).GetAwaiter().GetResult()
    }
    if ([Convert]::ToHexString([Security.Cryptography.SHA512]::HashData($bytes)) -ne $digest) {
        throw "Package integrity check failed: $Path"
    }
    # Extract only ordinary package files. Do not run install scripts or honor tar permissions/links.
    $gzip = [IO.Compression.GzipStream]::new([IO.MemoryStream]::new($bytes),[IO.Compression.CompressionMode]::Decompress)
    $tar = [System.Formats.Tar.TarReader]::new($gzip)
    try {
        while ($entry = $tar.GetNextEntry()) {
            if ($entry.EntryType -eq 'Directory' -and $entry.Name.TrimEnd('/') -ceq 'package') { continue }
            if ($entry.EntryType -notin @('Directory','RegularFile','V7RegularFile') -or
                $entry.Name -cnotmatch '^package/([a-zA-Z0-9_.-]+/)*[a-zA-Z0-9_.-]+/?$' -or
                $entry.Name -match '(\.(/|$)|/(CON|AUX|PRN|NUL|COM[0-9]|LPT[0-9])([./]|$))') {
                throw "Unexpected archive entry in $Path"
            }
            if ($entry.EntryType -eq 'Directory') { continue }
            $target = Join-Path $Path $entry.Name.Substring(8)
            [IO.Directory]::CreateDirectory((Split-Path -Parent $target)) | Out-Null
            $file = [IO.File]::Open($target,'CreateNew','Write','None')
            try { $entry.DataStream?.CopyTo($file) } finally { $file.Dispose() }
        }
    } finally { $tar.Dispose() }
    if (!(Test-Path -LiteralPath (Join-Path $Path 'package.json') -PathType Leaf)) {
        throw "Package manifest missing: $Path"
    }
}

Assert-ArenaDirectory $env:USERPROFILE
Assert-ArenaDirectory (Split-Path -Parent $local)
Assert-ArenaDirectory $local
$root = Join-Path $local 'HyunjaArena'
$releases = Join-Path $root 'releases'
$release = Join-Path $releases ($Commit.Substring(0,12) + '-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$server = Join-Path $release 'Server'
New-ArenaDirectory $root
New-ArenaDirectory $releases
New-ArenaDirectory $release -Exclusive

# Never copy live worktree files, node_modules, credentials or logs.
$files = & $git --no-replace-objects -C $repo ls-tree -r $Commit -- Server/src Server/public Server/tools/login-server.ps1 Server/package.json Server/package-lock.json
if ($LASTEXITCODE -ne 0 -or !$files) { throw 'Cannot find the reviewed server commit.' }
foreach ($row in $files) {
    if ($row -cnotmatch '^100(644|755) blob ([a-f0-9]{40})\t(Server/(public/previews/[HST](?:0[1-9]|1[0-5]|U[1-3])\.webp|(public|src)/[A-Za-z0-9_-][A-Za-z0-9_.-]*|tools/login-server\.ps1|package(-lock)?\.json))$') {
        throw 'Unexpected path or symlink in committed server tree.'
    }
    Copy-ArenaBlob $Matches[2] (Join-Path $release $Matches[3])
}
$lock = Get-Content -LiteralPath (Join-Path $server 'package-lock.json') -Raw | ConvertFrom-Json -AsHashtable
if ($lock.lockfileVersion -ne 3) { throw 'Expected an npm v3 lockfile.' }
$handler = [Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
try {
    foreach ($name in $lock.packages.Keys) {
        $pkg = $lock.packages[$name]
        if (!$name -or $pkg.dev) { continue }
        if ($name -cnotmatch '^(node_modules/[a-z0-9_-]+/)*node_modules/[a-z0-9_-]+$' -or $pkg.link) {
            throw 'Unexpected package path or link.'
        }
        Install-ArenaPackage (Join-Path $server $name) $pkg
    }
} finally { $client.Dispose() }

$src = Join-Path $repo 'Server\.tools\cloudflared.exe'
foreach ($path in @((Split-Path -Parent $src),$src)) {
    if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected link in Cloudflare installation.'
    }
}
$tools = Join-Path $server '.tools'
[IO.Directory]::CreateDirectory($tools) | Out-Null
$bin = Join-Path $tools 'cloudflared.exe'
[IO.File]::Copy($src,$bin,$false)
$signature = Get-AuthenticodeSignature -LiteralPath $bin
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN="Cloudflare, Inc\."') {
    throw 'Expected an authentic Cloudflare executable.'
}
Assert-ArenaDirectory $server -Private
foreach ($file in @('tools\login-server.ps1','src\start.js','node_modules\ws\package.json','node_modules\qrcode\package.json')) {
    if (!(Test-Path -LiteralPath (Join-Path $server $file) -PathType Leaf)) { throw "Missing $file" }
}
$server
