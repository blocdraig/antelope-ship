# Run from the repository root with MSYS2 UCRT64 g++ on PATH.
$ErrorActionPreference = 'Stop'
$rev = '89848e4cbba325a5872e9889f9b5fd74bd4781d1'
if (!(Test-Path target/wharf)) {
    git init target/wharf
    git -C target/wharf fetch --depth=1 https://github.com/wharfkit/js.git $rev
    if ($LASTEXITCODE) { throw 'WharfKit fetch failed' }
    git -C target/wharf checkout --detach FETCH_HEAD
    if ($LASTEXITCODE) { throw 'WharfKit checkout failed' }
}
Push-Location bench/codecs
try {
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE) { throw 'Dependency install failed' }
    $metadata = cargo metadata --locked --format-version 1 | ConvertFrom-Json
    $manifest = ($metadata.packages | Where-Object name -eq 'rs_abieos').manifest_path
    $src = (Split-Path $manifest) + '/lib/abieos'
    g++ -O3 -std=gnu++17 -shared -static -s -w "-ffile-prefix-map=$src=/abieos" "-I$src/external/rapidjson/include" "-I$src/include" "$src/src/abieos.cpp" "$src/src/abi.cpp" "$src/src/crypto.cpp" -o ../../target/abieos.dll
    if ($LASTEXITCODE) { throw 'abieos build failed' }
    node build.mjs
    if ($LASTEXITCODE) { throw 'WharfKit build failed' }
} finally { Pop-Location }
