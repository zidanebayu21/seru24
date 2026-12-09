# get_dump_db.ps1 - backup SELURUH database Supabase seru24 (struktur + data, termasuk akun auth) ke backup\<waktu>\.
#   .\get_dump_db.ps1                          -> sumber dari web\.env (SUPABASE_DB_*)
#   .\get_dump_db.ps1 -EnvFile path\lain.env   -> sumber dari file env lain (kunci SUPABASE_DB_* yang sama)
# Hasilnya dipulihkan ke proyek Supabase lain yang masih kosong dengan .\get_restore_dump_db.ps1, tanpa migrasi.
# Isi folder backup:
#   pre.sql     ekstensi (citext, pgcrypto, pg_cron, ...)
#   schema.sql  struktur schema seru24 + public (tabel, fungsi RPC, RLS, grant)
#   data.sql    data seru24, public, dan auth (akun, identitas, sesi); auth.schema_migrations tidak ikut
#   post.sql    objek aplikasi di schema platform: trigger di auth.users, policy realtime.messages, job pg_cron
#   manifest.json  sumber, versi, dan SHA-256 tiap file (dicek ulang sebelum restore)
# Backup berisi data pribadi (email, hash password, pesan terenkripsi): folder backup\ di-.gitignore, jangan dibagikan
# atau di-commit, dan hapus backup lama yang tidak diperlukan (UU 27/2022 PDP Pasal 35-39, OWASP ASVS 4.0.3 V8.3.4).
param([string]$EnvFile = (Join-Path $PSScriptRoot 'web\.env'))

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'supabase\scripts\db_common.ps1')

# Baris dump yang tidak bisa dijalankan role postgres di proyek Supabase baru (objek milik supabase_admin) atau yang
# sudah ada di sana, dikomentari / dibuat idempoten.
$HeaderRules = @(
    @('^((SET|RESET) SESSION AUTHORIZATION.*)$', '-- $1'),
    @('^(SET transaction_timeout.*)$', '-- $1')
)
$SchemaRules = $HeaderRules + @(
    @('^CREATE SCHEMA ([^;]+);$', 'CREATE SCHEMA IF NOT EXISTS $1;'),
    @('^(COMMENT ON SCHEMA "?public"? .*)$', '-- $1'),
    @('^(ALTER DEFAULT PRIVILEGES FOR ROLE "?supabase_admin"? .*)$', '-- $1')
)

function Invoke-PgDump([string]$pgDump, [string]$outFile, [string[]]$options) {
    & $pgDump --no-owner --file=$outFile @options
    if ($LASTEXITCODE -ne 0) { throw "pg_dump gagal (exit $LASTEXITCODE): $outFile" }
}

$sqlList = { param([string[]]$names) "array[" + (($names | ForEach-Object { "'$_'" }) -join ', ') + "]" }
$appList = & $sqlList $AppSchemas
$platformList = & $sqlList $PlatformSchemas

$extensionsSql = @"
select format('create extension if not exists %I with schema %I;', e.extname, n.nspname)
from pg_extension e join pg_namespace n on n.oid = e.extnamespace
where e.extname <> 'plpgsql'
order by e.extname;
"@

# search_path kosong agar pg_get_triggerdef menulis nama yang lengkap dengan schema
$postSql = @"
set search_path = '';
select stmt from (
  select 1 as part, c.relname::text || t.tgname as sort_key, pg_get_triggerdef(t.oid) || ';' as stmt
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace cn on cn.oid = c.relnamespace
  join pg_proc p on p.oid = t.tgfoid
  join pg_namespace pn on pn.oid = p.pronamespace
  where not t.tgisinternal and cn.nspname = any($platformList) and pn.nspname = any($appList)
  union all
  select 2, tablename::text || policyname, format('create policy %I on %I.%I as %s for %s to %s%s%s;',
    policyname, schemaname, tablename, permissive, cmd,
    (select string_agg(quote_ident(r), ', ') from unnest(roles) r),
    coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', ''))
  from pg_policies where schemaname = any($platformList)
  union all
  select 3, schemaname::text || tablename, format('alter publication %I add table %I.%I;', pubname, schemaname, tablename)
  from pg_publication_tables where schemaname = any($appList)
) s order by part, sort_key;
"@

$cronSql = @"
select case when jobname is null
  then format('select cron.schedule(%L, %L);', schedule, command)
  else format('select cron.schedule(%L, %L, %L);', jobname, schedule, command) end
from cron.job order by jobid;
"@

$source = Connect-PgDatabase $EnvFile
try {
    Write-Step "Sumber: $source"
    $psql = (Find-PgTool 'psql').Path
    $serverNum = [int](Invoke-PgQuery $psql 'show server_version_num;')
    $serverMajor = [int][math]::Floor($serverNum / 10000)
    $pgDump = Find-PgTool 'pg_dump' $serverMajor
    $psql = (Find-PgTool 'psql' $pgDump.Major).Path
    Write-Step "Server PostgreSQL $serverMajor, memakai pg_dump $($pgDump.Major)"

    $dir = Join-Path $PSScriptRoot ('backup\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Force $dir | Out-Null
    $schemaOptions = $AppSchemas | ForEach-Object { "--schema=$_" }
    # pg_dump 18+ bisa ikut menulis statistik planner (pg_restore_*_stats) yang tidak dikenal server lebih lama
    $statsOptions = if ($pgDump.Major -ge 18) { @('--no-statistics') } else { @() }

    Write-Step 'Ekstensi -> pre.sql'
    Write-Utf8File (Join-Path $dir 'pre.sql') ("-- ekstensi dari $source`n" + (Invoke-PgQuery $psql $extensionsSql) + "`n")

    Write-Step "Struktur ($($AppSchemas -join ', ')) -> schema.sql"
    $schemaFile = Join-Path $dir 'schema.sql'
    Invoke-PgDump $pgDump.Path $schemaFile (@('--schema-only', '--no-publications', '--no-subscriptions') + $statsOptions + $schemaOptions)
    Edit-DumpFile $schemaFile $SchemaRules

    Write-Step "Data ($(($AppSchemas + 'auth') -join ', ')) -> data.sql"
    $dataFile = Join-Path $dir 'data.sql'
    Invoke-PgDump $pgDump.Path $dataFile (@('--data-only', '--schema=auth', '--exclude-table-data=auth.schema_migrations') + $statsOptions + $schemaOptions)
    Edit-DumpFile $dataFile $HeaderRules

    Write-Step 'Trigger auth, policy realtime, job pg_cron -> post.sql'
    $post = Invoke-PgQuery $psql $postSql
    if ((Invoke-PgQuery $psql "select to_regclass('cron.job') is not null;") -eq 't') {
        $post = ($post + "`n" + (Invoke-PgQuery $psql $cronSql)).Trim()
    }
    Write-Utf8File (Join-Path $dir 'post.sql') ("-- objek aplikasi di schema platform dari $source`n" + $post + "`n")

    $files = [ordered]@{}
    foreach ($name in 'pre.sql', 'schema.sql', 'data.sql', 'post.sql') { $files[$name] = Get-Sha256 (Join-Path $dir $name) }
    $manifest = [ordered]@{
        created_at         = (Get-Date).ToString('o')
        source             = $source
        server_version_num = $serverNum
        pg_dump_major      = $pgDump.Major
        files              = $files
    }
    Write-Utf8File (Join-Path $dir 'manifest.json') ($manifest | ConvertTo-Json)

    $sizeMb = [math]::Round(((Get-ChildItem $dir | Measure-Object Length -Sum).Sum / 1MB), 2)
    Write-Host "Backup selesai: $dir ($sizeMb MB)" -ForegroundColor Green
    Write-Host 'Pindahkan ke proyek Supabase lain: .\get_restore_dump_db.ps1 -EnvFile <env proyek baru>'
} finally {
    Disconnect-PgDatabase
}
