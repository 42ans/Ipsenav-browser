param(
  [Parameter(Mandatory = $true)][ValidateSet('protect', 'unprotect')][string]$Action
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$text = [Console]::In.ReadToEnd().Trim()
if (-not $text) {
  [Console]::Error.Write('empty input')
  exit 2
}

$bytes = [Convert]::FromBase64String($text)
if ($Action -eq 'protect') {
  $out = [System.Security.Cryptography.ProtectedData]::Protect(
    $bytes,
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  )
} else {
  $out = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $bytes,
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  )
}

[Console]::Out.Write([Convert]::ToBase64String($out))
