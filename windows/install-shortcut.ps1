# Membuat pintasan PhoneDesk di Desktop dan menu Start. Hapus pintasannya untuk membatalkan.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath("Desktop"), [Environment]::GetFolderPath("Programs"))) {
    $path = Join-Path $folder "PhoneDesk.lnk"
    $link = $shell.CreateShortcut($path)
    $link.TargetPath = Join-Path $root "phonedesk.cmd"
    $link.WorkingDirectory = $root
    $link.WindowStyle = 7
    $link.Description = "Tampilkan dan kendalikan HP Android"
    $link.Save()
    Write-Host "Pintasan dibuat: $path"
}
