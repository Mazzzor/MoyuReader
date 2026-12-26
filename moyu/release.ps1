# 正式版：固定文件名 + 不可变版本归档；不主动停止用户程序。
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$repo = Split-Path -Parent $root
$dist = Join-Path $repo 'dist'
$archiveRoot = Join-Path $dist 'versions'
$exeName = '墨雨阅读-增强版.exe'
$stable = Join-Path $dist $exeName
$built = Join-Path $root 'target\release\moyu.exe'

function Read-Hash([string] $path) {
    (Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash
}
function Read-Version([string] $path) {
    $v = (Get-Item -LiteralPath $path -ErrorAction Stop).VersionInfo
    if ($v.ProductVersion -match '^\d+\.\d+\.\d+$' -and $v.FileVersion -eq $v.ProductVersion) {
        return $v.ProductVersion
    }
    return $null
}
function Assert-Version($binary, $expected) {
    $actual = Read-Version $binary
    if ($actual -ne $expected) {
        throw "EXE 版本不匹配：期望 $expected，实际 $actual"
    }
}
function Assert-Replaceable([string] $path) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
    $name = [IO.Path]::GetFileNameWithoutExtension($path)
    foreach ($process in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
        $processPath = $null
        try { $processPath = $process.Path } catch {}
        if (-not $processPath -or [String]::Equals($path, $processPath, [StringComparison]::OrdinalIgnoreCase)) {
            throw "正式版正在运行或进程路径无法核实；请先关闭 $name，再重新发布。未强制关闭程序。"
        }
    }
    try {
        $handle = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        $handle.Dispose()
    } catch {
        throw "正式版文件正在被占用或不可写，无法安全更新。请关闭后重新运行。"
    }
}
function Save-Archive([string] $source, [string] $label) {
    if ($label -notmatch '^(v\d+\.\d+\.\d+|legacy-\d{8}T\d{6}Z-[A-F0-9]{12})$') {
        throw "版本归档名称无效：$label"
    }
    $directory = Join-Path $archiveRoot $label
    $path = Join-Path $directory $exeName
    $hash = Read-Hash $source
    New-Item -Path $directory -ItemType Directory -Force | Out-Null
    if (Test-Path -LiteralPath $path) {
        if ((Read-Hash $path) -ne $hash) {
            throw "版本归档 $label 已存在不同内容。禁止覆盖，请增加版本号。"
        }
    } else {
        $staged = Join-Path $directory ('.archive-' + [Guid]::NewGuid().ToString('N') + '.tmp')
        try {
            Copy-Item -LiteralPath $source -Destination $staged -ErrorAction Stop
            if ((Read-Hash $staged) -ne $hash) { throw '归档复制校验失败' }
            [IO.File]::Move($staged, $path)
        } finally {
            if (Test-Path -LiteralPath $staged -PathType Leaf) {
                Remove-Item -LiteralPath $staged -Force -ErrorAction Stop
            }
        }
    }
    if ((Read-Hash $path) -ne $hash) { throw '归档哈希校验失败' }
    Write-Host "已验证归档：$path ($hash)"
    return $path
}
function Run-Checked([string] $program, [string[]] $arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program $arguments 失败：$LASTEXITCODE" }
}

$toml = [IO.File]::ReadAllText((Join-Path $root 'Cargo.toml'))
$versionMatch = [regex]::Match($toml, '(?m)^version\s*=\s*"(\d+\.\d+\.\d+)"\s*$')
if (-not $versionMatch.Success) { throw 'Cargo.toml 中缺少 X.Y.Z 版本号' }
$version = $versionMatch.Groups[1].Value
$tauri = Get-Content -LiteralPath (Join-Path $root 'tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($tauri.version -ne $version) { throw 'Cargo.toml 与 tauri.conf.json 版本不一致' }
$lock = [IO.File]::ReadAllText((Join-Path $root 'Cargo.lock'))
$lockPattern = '(?m)^name = "moyu"\r?\nversion = "' + [regex]::Escape($version) + '"\s*$'
if ($lock -notmatch $lockPattern) { throw 'Cargo.lock 的 moyu 版本未同步' }
if (Test-Path -LiteralPath $stable -PathType Leaf) {
    Assert-Replaceable $stable
    $prior = Read-Version $stable
    if ($prior -and [version]$prior -gt [version]$version) {
        throw "固定版版本 $prior 高于当前项目 $version；禁止无意降级。"
    }
}

Push-Location -LiteralPath $root
try {
    Run-Checked 'node' @('--test','reader-core.test.js','edge-preload.test.js','volume.test.js','local-preload.test.js')
    Run-Checked 'node' @('edge-preload.ui.js')
    Run-Checked 'node' @('ui-layout.ui.js')
    Run-Checked 'cargo' @('test','--release','--locked','--offline')
    Run-Checked 'cargo' @('build','--release','--locked','--offline')
} finally { Pop-Location }

if (-not (Test-Path -LiteralPath $built -PathType Leaf)) { throw '未找到 Release EXE' }
Assert-Version $built $version
$newHash = Read-Hash $built
New-Item -Path $dist -ItemType Directory -Force | Out-Null
$oldHash = $null
if (Test-Path -LiteralPath $stable -PathType Leaf) {
    $oldHash = Read-Hash $stable
    $oldVersion = Read-Version $stable
    if ($oldHash -ne $newHash) {
        Assert-Replaceable $stable
        if ($oldVersion -and [version]$oldVersion -ge [version]$version) {
            throw "已存在版本 $oldVersion 的不同文件，请增加版本号，不允许覆盖同版本或降级。"
        }
        if ($oldVersion) { $oldLabel = 'v' + $oldVersion }
        else { $oldLabel = 'legacy-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ') + '-' + $oldHash.Substring(0,12) }
        $oldArchive = Save-Archive $stable $oldLabel
        if ((Read-Hash $oldArchive) -ne $oldHash) { throw '原固定版归档未通过校验' }
    }
}
$newArchive = Save-Archive $built ('v' + $version)
if ((Read-Hash $newArchive) -ne $newHash) { throw '新版本归档未通过校验' }

if ($oldHash -ne $newHash) {
    $staged = Join-Path $dist ('.release-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        Copy-Item -LiteralPath $newArchive -Destination $staged -ErrorAction Stop
        if ((Read-Hash $staged) -ne $newHash) { throw '发布暂存文件校验失败' }
        if ($oldHash) {
            Assert-Replaceable $stable
            if ((Read-Hash $stable) -ne $oldHash) { throw '原固定版在归档后发生变化，停止发布。' }
            $rollback = Join-Path $dist ('.rollback-' + [Guid]::NewGuid().ToString('N') + '.tmp')
            # The backup argument must be a real path on some PowerShell/.NET
            # versions. Keep it until both old and new hashes have verified.
            [IO.File]::Replace($staged, $stable, $rollback)
            if ((Read-Hash $rollback) -ne $oldHash -or (Read-Hash $stable) -ne $newHash) {
                throw "原子替换后的哈希校验失败；额外回滚文件保留于 $rollback"
            }
            Remove-Item -LiteralPath $rollback -Force -ErrorAction Stop
        } else {
            [IO.File]::Move($staged, $stable)
        }
    } finally {
        if (Test-Path -LiteralPath $staged -PathType Leaf) {
            Remove-Item -LiteralPath $staged -Force -ErrorAction Stop
        }
    }
}
Assert-Version $stable $version
if ((Read-Hash $stable) -ne $newHash -or (Read-Hash $newArchive) -ne $newHash) {
    throw '最终固定文件和归档哈希不一致'
}
Write-Host "已发布 v$version"
Write-Host "固定入口：$stable"
Write-Host "版本归档：$newArchive"
Write-Host "SHA-256：$newHash"
