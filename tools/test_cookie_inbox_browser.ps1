param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^r[1-9][0-9]*$')]
    [string]$RunId,
    [string]$EvidenceRoot = '',
    [ValidateRange(0, 100)]
    [int]$MaxFailures = 0
)

$ErrorActionPreference = 'Stop'
$workspace = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$frontend = Join-Path $workspace 'src\frontend'
if ($workspace.StartsWith('C:\', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'Browser validation must run from a non-system drive.'
}
if (-not $EvidenceRoot) {
    $EvidenceRoot = Join-Path $workspace '.cache\quality-tests\cookie-practice-inbox-20261122-v1\browser'
}
$EvidenceRoot = [System.IO.Path]::GetFullPath($EvidenceRoot)
if (-not $EvidenceRoot.StartsWith('D:\', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'Browser evidence, profiles and caches must be stored on D:.'
}
$output = Join-Path $EvidenceRoot "run-$RunId"
$log = Join-Path $EvidenceRoot "browser-$RunId.log"
$report = Join-Path $EvidenceRoot "run-$RunId-result.json"
$beforePath = Join-Path $EvidenceRoot "browser-$RunId-before.json"
$afterPath = Join-Path $EvidenceRoot "browser-$RunId-after.json"
foreach ($target in @($output, $log, $report, $beforePath, $afterPath)) {
    if (Test-Path -LiteralPath $target) { throw "Existing evidence is preserved; choose another RunId: $target" }
}
New-Item -ItemType Directory -Path $EvidenceRoot -Force | Out-Null
$env:TEMP = Join-Path $workspace '.cache\tmp'
$env:TMP = $env:TEMP
$env:TMPDIR = $env:TEMP
$env:NPM_CONFIG_CACHE = 'D:\cache\npm'
$env:NODE_DISABLE_COMPILE_CACHE = '1'
$env:COOKIE_INBOX_BROWSER_OUTPUT = $output
$env:PLAYWRIGHT_JSON_OUTPUT_NAME = $report
$sourceRoots = @('src\frontend\packages\workspace-ui\src', 'src\frontend\src\testing', 'src\frontend\tests\e2e')
$sources = @($sourceRoots | ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $workspace $_) -File -Recurse })
$sources += @('src\frontend\playwright.inbox.config.js', 'src\frontend\vite.inbox-fixture.config.js',
    'src\frontend\vite.config.js', 'src\frontend\practice-inbox-fixture.html', 'tools\test_cookie_inbox_browser.ps1') |
    ForEach-Object { Get-Item -LiteralPath (Join-Path $workspace $_) }
function Read-SourceManifest {
    @($sources | Sort-Object FullName -Unique | ForEach-Object {
        $file = Get-Item -LiteralPath $_.FullName
        [pscustomobject]@{ path = $file.FullName; bytes = $file.Length; sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash }
    })
}
$before = Read-SourceManifest
$before | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $beforePath -Encoding utf8
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
Push-Location -LiteralPath $frontend
try {
    & $node '.\node_modules\@playwright\test\cli.js' test --config='playwright.inbox.config.js' "--max-failures=$MaxFailures" --reporter=list,json 2>&1 |
        Tee-Object -FilePath $log
    $result = $LASTEXITCODE
} finally { Pop-Location }
$after = Read-SourceManifest
$after | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $afterPath -Encoding utf8
$changed = @(Compare-Object $before $after -Property path, bytes, sha256)
Write-Output "SOURCE_FILES=$($before.Count) SOURCE_CHANGES=$($changed.Count) PLAYWRIGHT_EXIT=$result"
if ($changed.Count) { $changed | ConvertTo-Json; exit 2 }
exit $result
