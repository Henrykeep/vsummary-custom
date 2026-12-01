param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^r[1-9][0-9]*$')]
    [string]$RunId,
    [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
$workspace = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$frontend = Join-Path $workspace 'src\frontend'
$library = Join-Path $frontend 'packages\workspace-ui'
$evidenceRoot = Join-Path $workspace '.cache\quality-tests\cookie-practice-inbox-20261122-v1\build'
$appOutput = Join-Path $evidenceRoot "app-$RunId"
$libraryOutput = Join-Path $evidenceRoot "workspace-ui-$RunId"
$receiptRoot = Join-Path $evidenceRoot "evidence-$RunId"
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$vite = Join-Path $frontend 'node_modules\vite\bin\vite.js'
$temporaryRoot = Join-Path $workspace '.cache\tmp'
$npmCache = 'D:\cache\npm'

function Assert-SafePath {
    param([string]$Path, [string]$AllowedRoot, [switch]$MustBeNew)
    $absolute = [System.IO.Path]::GetFullPath($Path)
    $root = [System.IO.Path]::GetFullPath($AllowedRoot).TrimEnd('\')
    if (-not $absolute.StartsWith('D:\', [System.StringComparison]::OrdinalIgnoreCase) -or
        (-not $absolute.Equals($root, [System.StringComparison]::OrdinalIgnoreCase) -and
         -not $absolute.StartsWith($root + '\', [System.StringComparison]::OrdinalIgnoreCase))) {
        throw "Path must stay inside its D: target root: $absolute"
    }
    $ancestor = $absolute
    while ($ancestor) {
        $item = $null
        try { $item = Get-Item -LiteralPath $ancestor -Force -ErrorAction Stop } catch {
            if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
        }
        if ($item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            throw "Path has a reparse-point target or ancestor: $ancestor"
        }
        $parent = Split-Path -Path $ancestor -Parent
        if ($parent -eq $ancestor) { break }
        $ancestor = $parent
    }
    if ($MustBeNew -and (Test-Path -LiteralPath $absolute)) {
        throw "Existing evidence is preserved; choose a new RunId: $absolute"
    }
}

foreach ($target in @($appOutput, $libraryOutput, $receiptRoot)) {
    Assert-SafePath -Path $target -AllowedRoot $evidenceRoot -MustBeNew
}
Assert-SafePath -Path $temporaryRoot -AllowedRoot $workspace
Assert-SafePath -Path $npmCache -AllowedRoot 'D:\cache'

function Read-ConfigurationTemporaryRoots {
    $roots = foreach ($buildRoot in @($frontend, $library)) {
        $directory = $buildRoot
        while ($directory -and ($directory.Equals($workspace, [System.StringComparison]::OrdinalIgnoreCase) -or
               $directory.StartsWith($workspace + '\', [System.StringComparison]::OrdinalIgnoreCase))) {
            $modules = Join-Path $directory 'node_modules'
            Assert-SafePath -Path $modules -AllowedRoot $workspace
            if (Test-Path -LiteralPath $modules -PathType Container) {
                $temporary = Join-Path $modules '.vite-temp'
                Assert-SafePath -Path $temporary -AllowedRoot $workspace
                $temporary
                break
            }
            $directory = Split-Path -Path $directory -Parent
        }
    }
    @($roots | Sort-Object -Unique)
}
$configurationTemporaryRoots = @(Read-ConfigurationTemporaryRoots)

$env:TEMP = $temporaryRoot
$env:TMP = $env:TEMP
$env:TMPDIR = $env:TEMP
$env:NPM_CONFIG_CACHE = $npmCache
$env:NODE_DISABLE_COMPILE_CACHE = '1'

function Read-Manifest {
    param([string[]]$Directories, [string[]]$Files = @())
    $entries = [System.Collections.Generic.List[System.IO.FileInfo]]::new()
    $pending = [System.Collections.Generic.Queue[string]]::new()
    foreach ($directory in $Directories) {
        Assert-SafePath -Path $directory -AllowedRoot $workspace
        if (Test-Path -LiteralPath $directory) { $pending.Enqueue($directory) }
    }
    # Inspect each child before descending; recursive enumeration must not follow a redirect.
    while ($pending.Count) {
        $directory = $pending.Dequeue()
        Assert-SafePath -Path $directory -AllowedRoot $workspace
        foreach ($entry in Get-ChildItem -LiteralPath $directory -Force) {
            Assert-SafePath -Path $entry.FullName -AllowedRoot $workspace
            if ($entry.PSIsContainer) { $pending.Enqueue($entry.FullName) } else { $entries.Add($entry) }
        }
    }
    foreach ($file in $Files) {
        Assert-SafePath -Path $file -AllowedRoot $workspace
        $entries.Add((Get-Item -LiteralPath $file))
    }
    @($entries | Sort-Object FullName -Unique | ForEach-Object {
        Assert-SafePath -Path $_.FullName -AllowedRoot $workspace
        [pscustomobject]@{ path = $_.FullName; bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
    })
}

function Read-ConfigurationInputs {
    Assert-SafePath -Path $temporaryRoot -AllowedRoot $workspace
    Assert-SafePath -Path $npmCache -AllowedRoot 'D:\cache'
    Read-ConfigurationTemporaryRoots | Out-Null
    # Parse config syntax with the existing parser; never import or evaluate the configs.
    $configurationReader = @'
const filesystem = require('node:fs');
const pathlib = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const workspace = pathlib.resolve(process.argv[1]);
const frontend = pathlib.resolve(process.argv[2]);
const roots = JSON.parse(process.argv[3]);
const parserRoot = pathlib.join(frontend, 'node_modules/@babel/parser');
const parser = require(parserRoot);
const files = new Set();
const parsed = new Set();
const pending = roots.map(filename => ({ filename, inspect: true }));
const coveredDirectories = [pathlib.join(frontend, 'src'), pathlib.join(frontend, 'packages/workspace-ui/src'), pathlib.join(frontend, 'public')];
function checkLocal(filename) {
    const absolute = pathlib.resolve(filename);
    if (!absolute.toLowerCase().startsWith(workspace.toLowerCase() + pathlib.sep)) throw new Error('Configuration dependency leaves workspace: ' + absolute);
    for (let ancestor = absolute; ; ancestor = pathlib.dirname(ancestor)) {
        try {
            if (filesystem.lstatSync(ancestor).isSymbolicLink()) throw new Error('Configuration dependency has a reparse point: ' + ancestor);
        } catch (error) {
            if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        }
        if (pathlib.dirname(ancestor) === ancestor) break;
    }
    return absolute;
}
function resolveLocal(parent, specifier) {
    const base = checkLocal(pathlib.resolve(pathlib.dirname(parent), specifier));
    const candidates = [base, ...['.js', '.mjs', '.cjs', '.json', '.ts', '.tsx', '.jsx'].map(extension => base + extension), ...['index.js', 'index.mjs', 'index.cjs', 'index.json'].map(filename => pathlib.join(base, filename))];
    const target = candidates.find(filename => {
        checkLocal(filename);
        return filesystem.existsSync(filename) && filesystem.statSync(filename).isFile();
    });
    if (!target) throw new Error('Unresolved local configuration dependency: ' + base);
    return checkLocal(target);
}
function resolveUrl(parent, specifier) {
    const url = new URL(specifier, pathToFileURL(parent));
    if (url.protocol !== 'file:') throw new Error('Configuration URL is not a local workspace input: ' + specifier);
    const target = checkLocal(fileURLToPath(url));
    const information = filesystem.statSync(target);
    if (information.isDirectory()) {
        if (!coveredDirectories.some(directory => target.toLowerCase() === directory.toLowerCase() || target.toLowerCase().startsWith(directory.toLowerCase() + pathlib.sep))) throw new Error('Configuration URL directory is not covered by source/public inputs: ' + target);
        return null;
    }
    if (!information.isFile()) throw new Error('Configuration URL input is not a file: ' + target);
    return target;
}
while (pending.length) {
    const { filename, inspect } = pending.pop();
    const absolute = checkLocal(filename);
    if (!filesystem.statSync(absolute).isFile()) throw new Error('Configuration input is not a file: ' + absolute);
    files.add(absolute);
    if (!inspect || parsed.has(absolute) || !/\.[cm]?[jt]sx?$/.test(absolute)) continue;
    parsed.add(absolute);
    const ast = parser.parse(filesystem.readFileSync(absolute, 'utf8'), { sourceType: 'unambiguous', attachComment: false, createImportExpressions: true, plugins: ['jsx', 'typescript'] });
    const nodes = [ast];
    const addDependency = (source, inspectDependency, urlDependency = false) => {
        if (!source || source.type !== 'StringLiteral') throw new Error('Configuration dependency must use a literal path: ' + absolute);
        if (urlDependency || source.value.startsWith('.')) {
            const target = urlDependency ? resolveUrl(absolute, source.value) : resolveLocal(absolute, source.value);
            if (target) pending.push({ filename: target, inspect: inspectDependency });
        } else if (pathlib.isAbsolute(source.value) || source.value.startsWith('file:')) {
            throw new Error('Configuration dependency must stay relative to the workspace: ' + source.value);
        }
    };
    while (nodes.length) {
        const current = nodes.pop();
        if ((current.type === 'ImportDeclaration' || current.type === 'ExportNamedDeclaration' || current.type === 'ExportAllDeclaration') && current.source) addDependency(current.source, true);
        if (current.type === 'ImportExpression') addDependency(current.source, true);
        if (current.type === 'CallExpression' && current.callee.type === 'Identifier' && current.callee.name === 'require') addDependency(current.arguments[0], true);
        if (current.type === 'CallExpression' && current.callee.type === 'MemberExpression' && current.callee.object.type === 'Identifier' && current.callee.object.name === 'require' && current.callee.property.name === 'resolve') addDependency(current.arguments[0], true);
        if (current.type === 'NewExpression' && current.callee.type === 'Identifier' && current.callee.name === 'URL' && current.arguments[1]?.type === 'MemberExpression' && current.arguments[1].object.type === 'MetaProperty' && current.arguments[1].property.name === 'url') addDependency(current.arguments[0], false, true);
        for (const value of Object.values(current)) {
            if (Array.isArray(value)) {
                for (const element of value) if (element && typeof element === 'object' && typeof element.type === 'string') nodes.push(element);
            } else if (value && typeof value === 'object' && typeof value.type === 'string') nodes.push(value);
        }
    }
}
console.log(JSON.stringify({ files: [...files].sort(), parser: { path: parserRoot, version: JSON.parse(filesystem.readFileSync(pathlib.join(parserRoot, 'package.json'), 'utf8')).version } }));
'@
    foreach ($configuration in $configurationRoots) {
        Assert-SafePath -Path $configuration -AllowedRoot $workspace
    }
    $rootsJson = ConvertTo-Json -InputObject @($configurationRoots) -Compress
    $configurationJson = & $node --input-type=commonjs -e $configurationReader -- $workspace $frontend $rootsJson
    if ($LASTEXITCODE -ne 0) { throw 'Configuration dependency scan failed; no new build is started.' }
    $result = $configurationJson | ConvertFrom-Json
    foreach ($configuration in $result.files) {
        Assert-SafePath -Path $configuration -AllowedRoot $workspace
    }
    $result
}

$sourceDirectories = @((Join-Path $frontend 'src'), (Join-Path $library 'src'), (Join-Path $frontend 'public'))
$sourceFiles = @('package.json', 'package-lock.json', 'index.html') |
    ForEach-Object { Join-Path $frontend $_ }
$sourceFiles += @((Join-Path $library 'package.json'), $PSCommandPath)
$configurationRoots = @($frontend, $library) | ForEach-Object {
    $root = $_
    @('vite.config.js', 'tailwind.config.js', 'postcss.config.js') | ForEach-Object { Join-Path $root $_ }
}
$configurationInputs = Read-ConfigurationInputs
$protectedDirectories = @((Join-Path $frontend 'dist'), (Join-Path $library 'dist'))
$sourceBefore = Read-Manifest -Directories $sourceDirectories -Files @($sourceFiles + $configurationInputs.files)
$protectedBefore = Read-Manifest -Directories $protectedDirectories
if ($ValidateOnly) {
    [pscustomobject]@{
        runId = $RunId; mode = 'validate-only'; sourceFiles = $sourceBefore.Count; publishedFiles = $protectedBefore.Count
        configurationFiles = $configurationInputs.files; configurationParser = $configurationInputs.parser
        sourceInputs = $sourceBefore; publishedInputs = $protectedBefore
        appOutput = $appOutput; libraryOutput = $libraryOutput; receiptRoot = $receiptRoot
        temporaryRoot = $temporaryRoot; npmCache = $npmCache; candidateBuildStarted = $false; createdPaths = @()
        configurationTemporaryRoots = $configurationTemporaryRoots
    } | ConvertTo-Json -Depth 6
    exit 0
}

function Write-Receipt {
    param([string]$Name, [object]$Value)
    $target = Join-Path $receiptRoot $Name
    Assert-SafePath -Path $target -AllowedRoot $receiptRoot
    ConvertTo-Json -InputObject $Value -Depth 6 | Set-Content -LiteralPath $target -Encoding utf8
}

foreach ($target in @($appOutput, $libraryOutput, $receiptRoot)) {
    Assert-SafePath -Path $target -AllowedRoot $evidenceRoot -MustBeNew
}
Assert-SafePath -Path $temporaryRoot -AllowedRoot $workspace
Assert-SafePath -Path $npmCache -AllowedRoot 'D:\cache'
New-Item -ItemType Directory -Path $receiptRoot -Force | Out-Null
Write-Receipt -Name 'source-before.json' -Value $sourceBefore
Write-Receipt -Name 'published-before.json' -Value $protectedBefore
$started = Get-Date
$exitCodes = @{}

foreach ($build in @(
    @{ name = 'workspace-ui'; root = $library; output = $libraryOutput },
    @{ name = 'app'; root = $frontend; output = $appOutput }
)) {
    Assert-SafePath -Path $build.output -AllowedRoot $evidenceRoot -MustBeNew
    Assert-SafePath -Path $temporaryRoot -AllowedRoot $workspace
    Assert-SafePath -Path $npmCache -AllowedRoot 'D:\cache'
    Read-ConfigurationTemporaryRoots | Out-Null
    $buildLog = Join-Path $receiptRoot ($build.name + '.log')
    Assert-SafePath -Path $buildLog -AllowedRoot $receiptRoot
    Push-Location -LiteralPath $build.root
    try {
        & $node $vite build --config (Join-Path $build.root 'vite.config.js') --outDir $build.output 2>&1 |
            Tee-Object -FilePath $buildLog
        $exitCodes[$build.name] = $LASTEXITCODE
    } finally { Pop-Location }
    if ($exitCodes[$build.name] -ne 0) { break }
}

$configurationAfter = Read-ConfigurationInputs
$sourceAfter = Read-Manifest -Directories $sourceDirectories -Files @($sourceFiles + $configurationAfter.files)
$protectedAfter = Read-Manifest -Directories $protectedDirectories
$outputs = Read-Manifest -Directories @($appOutput, $libraryOutput)
$sourceChanges = @(Compare-Object $sourceBefore $sourceAfter -Property path, bytes, sha256)
$publishedChanges = @(Compare-Object $protectedBefore $protectedAfter -Property path, bytes, sha256)
Write-Receipt -Name 'source-after.json' -Value $sourceAfter
Write-Receipt -Name 'published-after.json' -Value $protectedAfter
Write-Receipt -Name 'outputs.json' -Value $outputs
$summary = [pscustomobject]@{
    runId = $RunId; startedAt = $started.ToString('o'); endedAt = (Get-Date).ToString('o'); node = $node; vite = $vite
    exitCodes = $exitCodes; sourceFiles = $sourceBefore.Count; sourceChanges = $sourceChanges
    publishedFiles = $protectedBefore.Count; publishedChanges = $publishedChanges
    appOutput = $appOutput; libraryOutput = $libraryOutput; outputFiles = $outputs.Count
    outputBytes = ($outputs | Measure-Object -Property bytes -Sum).Sum
    installedDependencies = 0; serviceStarted = $false; deployed = $false
    configurationFiles = $configurationInputs.files; configurationParser = $configurationInputs.parser
    configurationTemporaryRoots = $configurationTemporaryRoots
}
Write-Receipt -Name 'summary.json' -Value $summary
$summary | ConvertTo-Json -Depth 6
if ($sourceChanges.Count -or $publishedChanges.Count) { exit 2 }
if ($exitCodes.Count -ne 2 -or @($exitCodes.Values | Where-Object { $_ -ne 0 }).Count) { exit 1 }
exit 0
