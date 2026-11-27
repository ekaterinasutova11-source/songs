param(
    [string]$ConfigPath = 'D:\ffmpeg-gui\songs-site\secrets\selectel-2026-10-20\backup-client.json',
    [switch]$InitializeRepository
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$mutex = [System.Threading.Mutex]::new($false, 'Local\SongsSelectelBackup')
if (-not $mutex.WaitOne(0)) { exit 0 }
$logPath = Join-Path $config.backupRoot 'last-run.log'
Start-Transcript -Path $logPath -Force | Out-Null
try {
    $env:RESTIC_CACHE_DIR = Join-Path $config.backupRoot 'cache'
    $repo = Join-Path $config.backupRoot 'repository'
    # Keep the server's backup/prune lock shared for the lifetime of source SFTP.
    # The subsystem binary speaks SFTP directly over SSH; no shell-built paths.
    $sshCommand = 'C:/Windows/System32/OpenSSH/ssh.exe -i "' + $config.sshKey.Replace('\','/') + '" -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes root@135.106.183.211 flock -s -w 900 /run/lock/songs-backup.lock /usr/lib/openssh/sftp-server'
    # Restic parses extended options as CSV; preserve the SSH path quoting.
    $sshOption = '"' + ('sftp.command=' + $sshCommand).Replace('"', '""') + '"'
    $resticOptions = @('-r', $repo, '--password-file', $config.localPassword, '-o', $sshOption)
    $fromOptions = @('--from-repo', 'sftp:root@135.106.183.211:/var/backups/songs-restic', '--from-password-file', $config.sourcePassword)
    $repositoryIdPath = Join-Path $config.backupRoot 'repository-id'
    if (-not (Test-Path -LiteralPath (Join-Path $repo 'config'))) {
        if (-not $InitializeRepository) { throw 'Backup repository is missing; refusing automatic reinitialization' }
        & $config.restic @resticOptions init @fromOptions --copy-chunker-params
        if ($LASTEXITCODE -ne 0) { throw 'Cannot initialize independent backup' }
        $identity = & $config.restic @resticOptions cat config | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or -not $identity.id) { throw 'Cannot identify new backup repository' }
        [IO.File]::WriteAllText($repositoryIdPath, $identity.id + "`n")
    }
    if (-not (Test-Path -LiteralPath $repositoryIdPath)) { throw 'Pinned backup repository ID is missing' }
    $identity = & $config.restic @resticOptions cat config | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $identity.id -ne (Get-Content -LiteralPath $repositoryIdPath -Raw).Trim()) { throw 'Unexpected independent backup repository' }
    & $config.restic @resticOptions copy @fromOptions --tag songs
    if ($LASTEXITCODE -ne 0) { throw 'Cannot download server snapshots' }
    & $config.restic @resticOptions check
    if ($LASTEXITCODE -ne 0) { throw 'Independent backup integrity check failed' }
    & $config.restic @resticOptions forget --tag songs --group-by host --keep-daily 14 --keep-weekly 8 --keep-monthly 6
    if ($LASTEXITCODE -ne 0) { throw 'Backup retention failed' }
    [DateTime]::UtcNow.ToString('o') | Set-Content -LiteralPath (Join-Path $config.backupRoot 'last-success.txt')
} finally {
    Stop-Transcript | Out-Null
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
