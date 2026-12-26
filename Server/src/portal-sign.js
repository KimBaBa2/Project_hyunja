import {execFile} from 'node:child_process';

// The private key never leaves the Windows key storage provider.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$name = 'HyunjaArena-Portal-v1'
if (![Security.Cryptography.CngKey]::Exists($name)) {
  if ($env:ARENA_OPERATION -ne 'setup') { exit 2 }
  $options = [Security.Cryptography.CngKeyCreationParameters]::new()
  $options.ExportPolicy = [Security.Cryptography.CngExportPolicies]::None
  $key = [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::ECDsaP256, $name, $options)
} else {
  $key = [Security.Cryptography.CngKey]::Open($name)
}
if ($env:ARENA_OPERATION -eq 'sign') {
  $signer = [Security.Cryptography.ECDsaCng]::new($key)
  $signer.HashAlgorithm = [Security.Cryptography.CngAlgorithm]::Sha256
  $data = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd())
  $bytes = $signer.SignData($data)
} else {
  $blob = $key.Export([Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
  $bytes = [byte[]](@(4) + $blob[8..71])
}
[Console]::Write([BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant())
`;

function run(operation, body = '') {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      {windowsHide:true, timeout:5000, env:{...process.env, ARENA_OPERATION:operation}},
      (err, output) => err ? reject(err) : resolve(output.trim()));
    child.stdin.on('error', () => {}); // execFile reports launch and timeout errors.
    child.stdin.end(body);
  });
}

export async function portalSigner() {
  if (process.platform !== 'win32') return null;
  try {
    await run('check');
    return body => run('sign',body);
  } catch {
    return null;
  }
}

// Operator setup prints the uncompressed PUBLIC point only.
if (process.argv[2] === '--setup-portal-key') console.log(await run('setup'));
