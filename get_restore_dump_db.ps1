# get_restore_dump_db.ps1 - pulihkan backup get_dump_db.ps1 ke proyek Supabase lain yang masih kosong, tanpa migrasi.
#   .\get_restore_dump_db.ps1 -EnvFile target.env              -> backup terbaru di backup\ ke proyek di target.env
#   .\get_restore_dump_db.ps1 -EnvFile target.env -Backup backup\20261207-101500
#   .\get_restore_dump_db.ps1 -EnvFile target.env -Check       -> uji penuh di target lalu ROLLBACK (tidak ada yang tersimpan)
#   -Yes                                                         -> lewati konfirmasi
# target.env cukup berisi SUPABASE_DB_HOST/PORT/NAME/USER/PASSWORD proyek baru (Dashboard -> Connect -> Session pooler,
# port 5432). Tanpa -EnvFile dipakai web\.env, jadi isi dulu web\.env dengan proyek baru.
# Pengaman: target ditolak bila sama dengan sumber backup atau sudah punya schema seru24; checksum file dicek dulu.
# Semua file dijalankan dalam SATU transaksi (psql --single-transaction + ON_ERROR_STOP): bila satu perintah gagal,
# target kembali seperti semula. Data dimuat dengan session_replication_role = replica (trigger dan cek FK tidak jalan
# saat memuat data, mis. trigger pembuat profil di auth.users tidak membuat profil ganda).
param(
    [string]$EnvFile = (Join-Path $PSScriptRoot 'web\.env'),
    [string]$Backup,
    [switch]$Check,
    [switch]$Yes
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'supabase\scripts\db_common.ps1')

if (-not $Backup) {
    $latest = Get-ChildItem (Join-Path $PSScriptRoot 'backup') -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path (Join-Path $_.FullName 'manifest.json') } |
        Sort-Object Name -Descending |
        Select-Object -First 1
    if (-not $latest) { throw 'Belum ada backup. Jalankan .\get_dump_db.ps1 dulu.' }
    $Backup = $latest.FullName
}
$Backup = (Resolve-Path $Backup).Path
$manifest = Get-Content -Raw -Encoding UTF8 (Join-Path $Backup 'manifest.json') | ConvertFrom-Json

Write-Step "Backup: $Backup (dari $($manifest.source), $($manifest.created_at))"
$files = @('pre.sql', 'schema.sql', 'data.sql', 'post.sql')
foreach ($name in $files) {
    if ((Get-Sha256 (Join-Path $Backup $name)) -ne $manifest.files.$name) {
        throw "Checksum $name tidak cocok dengan manifest.json: file berubah atau rusak, restore dibatalkan."
    }
}

$target = Connect-PgDatabase $EnvFile
try {
    Write-Step "Target: $target"
    if ($target -eq $manifest.source) { throw 'Target sama dengan sumber backup. Isi -EnvFile / web\.env dengan proyek baru.' }
    $psql = (Find-PgTool 'psql' ([int]$manifest.pg_dump_major)).Path
    if ((Invoke-PgQuery $psql "select to_regnamespace('seru24') is not null;") -eq 't') {
        throw 'Target sudah punya schema seru24 (bukan proyek kosong). Restore hanya ke proyek Supabase baru.'
    }

    if (-not ($Check -or $Yes)) {
        $answer = Read-Host "Pulihkan backup ke $target ? Ketik YA untuk lanjut"
        if ($answer -cne 'YA') { Write-Host 'Dibatalkan.'; exit 1 }
    }

    $path = { param([string]$name) Join-Path $Backup $name }
    $options = @(
        '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction',
        '-f', (& $path 'pre.sql'),
        '-f', (& $path 'schema.sql'),
        '-c', 'SET session_replication_role = replica',
        '-f', (& $path 'data.sql'),
        '-c', 'SET session_replication_role = origin',
        '-f', (& $path 'post.sql')
    )
    if ($Check) { $options += @('-c', 'ROLLBACK') }
    Write-Step $(if ($Check) { 'Uji restore (akan di-ROLLBACK)...' } else { 'Restore...' })
    & $psql @options
    if ($LASTEXITCODE -ne 0) { throw "Restore gagal (exit $LASTEXITCODE); tidak ada perubahan yang tersimpan di target." }

    if ($Check) {
        Write-Host 'Uji restore berhasil dan sudah di-ROLLBACK. Jalankan lagi tanpa -Check untuk menyimpan.' -ForegroundColor Green
        exit 0
    }
    $users = Invoke-PgQuery $psql 'select count(*) from auth.users;'
    Write-Host "Restore selesai: $users akun di auth.users." -ForegroundColor Green
} finally {
    Disconnect-PgDatabase
}

Write-Host @'
Langkah setelah restore (kunci proyek baru berbeda dari proyek lama):
  1. web\.env dan Vercel: NUXT_PUBLIC_SUPABASE_URL, NUXT_PUBLIC_SUPABASE_ANON_KEY, NUXT_SUPABASE_SERVICE_ROLE_KEY,
     SUPABASE_DB_* proyek baru, lalu redeploy.
  2. mobile\.env: SUPABASE_URL, SUPABASE_ANON_KEY, lalu .\release_apk.ps1 (APK lama tetap menunjuk proyek lama).
  3. Dashboard proyek baru: Authentication -> URL Configuration (Site URL + Redirect URLs), SMTP, dan pengaturan
     auth lain disamakan dengan proyek lama (pengaturan proyek, bukan isi database).
  4. Semua pengguna perlu login ulang (JWT secret proyek baru berbeda); password tetap sama.
  5. Cek job pg_cron: select jobname, schedule, active from cron.job;
'@
