# db_common.ps1 - fungsi bersama get_dump_db.ps1 dan get_restore_dump_db.ps1 (di-dot-source, bukan dijalankan sendiri).
# Koneksi memakai variabel PG* milik proses ini saja, jadi password tidak pernah muncul di argumen perintah atau daftar
# proses (OWASP ASVS 4.0.3 V2.10.4, CWE-214), dan selalu lewat TLS (PGSSLMODE=require, ASVS V9.2.2).

# Schema milik aplikasi (struktur + data ikut backup) dan schema platform Supabase yang sudah ada di setiap proyek baru
# (hanya datanya / objek aplikasi di dalamnya yang ikut, strukturnya dibuat oleh Supabase sendiri).
$AppSchemas = @('seru24', 'public')
$PlatformSchemas = @('auth', 'storage', 'realtime')
$Utf8NoBom = New-Object Text.UTF8Encoding $false
$PgEnvNames = 'PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSSLMODE', 'PGAPPNAME', 'PGCLIENTENCODING'

function Write-Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }

function Read-DotEnv([string]$path) {
    $values = @{}
    foreach ($line in [IO.File]::ReadAllLines($path)) {
        if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
    }
    return $values
}

function Write-Utf8File([string]$path, [string]$text) { [IO.File]::WriteAllText($path, $text, $Utf8NoBom) }

# Mengembalikan "user@host:port/db" (tanpa password) untuk ditampilkan dan dicatat di manifest.
function Connect-PgDatabase([string]$envFile) {
    if (-not (Test-Path $envFile)) { throw "File env tidak ditemukan: $envFile" }
    $values = Read-DotEnv $envFile
    foreach ($key in 'SUPABASE_DB_HOST', 'SUPABASE_DB_USER', 'SUPABASE_DB_PASSWORD') {
        if (-not $values[$key]) { throw "$key kosong di $envFile" }
    }
    # env sertifikat di mesin ini menunjuk file yang tidak ada; jangan sampai terbaca libpq/OpenSSL
    foreach ($name in 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'PIP_CERT') {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
    $env:PGHOST = $values['SUPABASE_DB_HOST']
    $env:PGPORT = if ($values['SUPABASE_DB_PORT']) { $values['SUPABASE_DB_PORT'] } else { '5432' }
    $env:PGDATABASE = if ($values['SUPABASE_DB_NAME']) { $values['SUPABASE_DB_NAME'] } else { 'postgres' }
    $env:PGUSER = $values['SUPABASE_DB_USER']
    $env:PGPASSWORD = $values['SUPABASE_DB_PASSWORD']
    $env:PGSSLMODE = 'require'
    $env:PGAPPNAME = 'seru24-backup'
    $env:PGCLIENTENCODING = 'UTF8'
    return "$($env:PGUSER)@$($env:PGHOST):$($env:PGPORT)/$($env:PGDATABASE)"
}

function Disconnect-PgDatabase {
    foreach ($name in $PgEnvNames) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
}

# Alat klien PostgreSQL dengan versi mayor terkecil yang >= $minMajor (pg_dump menolak server yang lebih baru darinya).
function Find-PgTool([string]$name, [int]$minMajor = 0) {
    $tool = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\$name.exe" -ErrorAction SilentlyContinue |
        ForEach-Object { [pscustomobject]@{ Major = [int]($_.Directory.Parent.Name -replace '\D.*$', ''); Path = $_.FullName } } |
        Where-Object { $_.Major -ge $minMajor } |
        Sort-Object Major |
        Select-Object -First 1
    if (-not $tool) {
        throw "$name versi $minMajor+ tidak ditemukan di C:\Program Files\PostgreSQL (pasang: winget install PostgreSQL.PostgreSQL.$minMajor)"
    }
    return $tool
}

# Jalankan SQL lewat file sementara (aman dari masalah kutip argumen di PowerShell 5.1) dan kembalikan hasilnya
# sebagai satu teks UTF-8 tanpa header/footer (psql -A -t).
function Invoke-PgQuery([string]$psql, [string]$sql) {
    $sqlFile = [IO.Path]::GetTempFileName()
    $outFile = [IO.Path]::GetTempFileName()
    try {
        Write-Utf8File $sqlFile $sql
        & $psql -X -q -A -t -v ON_ERROR_STOP=1 -f $sqlFile -o $outFile
        if ($LASTEXITCODE -ne 0) { throw "psql gagal (exit $LASTEXITCODE)" }
        return [IO.File]::ReadAllText($outFile, $Utf8NoBom).TrimEnd()
    } finally {
        Remove-Item $sqlFile, $outFile -ErrorAction SilentlyContinue
    }
}

# Ubah baris file dump sesuai aturan @(pola, pengganti), di luar blok data COPY (isi baris data tidak pernah disentuh).
# Ditulis ulang dengan akhir baris LF agar data COPY tidak mendapat \r tambahan.
function Edit-DumpFile([string]$path, [object[]]$rules) {
    $temp = "$path.tmp"
    $reader = New-Object IO.StreamReader($path, $Utf8NoBom)
    $writer = New-Object IO.StreamWriter($temp, $false, $Utf8NoBom)
    $writer.NewLine = "`n"
    $inCopy = $false
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($inCopy) {
                $inCopy = $line -ne '\.'
            } elseif ($line -match '^COPY .+ FROM stdin;$') {
                $inCopy = $true
            } else {
                foreach ($rule in $rules) {
                    if ($line -match $rule[0]) { $line = $line -replace $rule[0], $rule[1]; break }
                }
            }
            $writer.WriteLine($line)
        }
    } finally {
        $reader.Dispose()
        $writer.Dispose()
    }
    Move-Item -Force $temp $path
}

function Get-Sha256([string]$path) { return (Get-FileHash -Algorithm SHA256 $path).Hash.ToLowerInvariant() }
