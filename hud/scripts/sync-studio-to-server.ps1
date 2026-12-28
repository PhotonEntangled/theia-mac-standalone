param(
  [string]$StudioRoot = 'C:\Projects\Aletheia Nexus\kurzgesagt-studio',
  [string]$SshHost = 'aletheia-tailnet',
  [string]$RemoteRoot = '/srv/aletheia/video',
  [string]$Project = 'sozo'
)

$ErrorActionPreference = 'Stop'

$notesFile = Join-Path $StudioRoot 'out\review-notes\SozoProposalFilm.mp4.notes.json'
$summaryFile = Join-Path $StudioRoot 'out\review-notes\SozoProposalFilm.mp4.notes.summary.json'
$mdFile = Join-Path $StudioRoot 'out\review-notes\SozoProposalFilm.mp4.notes.md'

if (Test-Path $notesFile) {
  $nodeScript = @'
const fs = require('fs');
const [src, summaryOut, mdOut] = process.argv.slice(2);
const notes = JSON.parse(fs.readFileSync(src, 'utf8'));
const sorted = [...notes].sort((a, b) => (a.frame - b.frame) || (a.createdAt - b.createdAt));
const slim = sorted.map(({ thumbnailDataUrl, ...rest }) => rest);
fs.writeFileSync(summaryOut, JSON.stringify(slim, null, 2), 'utf8');
const open = slim.filter((n) => n.status === 'open');
const closed = slim.filter((n) => n.status !== 'open');
const lines = [
  '# Director Notes — SozoProposalFilm.mp4',
  '',
  `- **Total:** ${slim.length} · **Open:** ${open.length} · **Done/Addressed:** ${closed.length}`,
  `- **Updated:** ${new Date().toISOString()}`,
  '',
];
for (const [label, group] of [['Open Notes', open], ['Done / Addressed Notes', closed]]) {
  lines.push(`## ${label} (${group.length})`, '');
  if (!group.length) {
    lines.push('_None._', '');
    continue;
  }
  group.forEach((n, idx) => {
    lines.push(
      `### ${idx + 1}. [${n.formattedTime} · f${n.frame}] ${n.sceneTitle || n.sceneId} (\`${n.componentName}\`)`,
      `- **ID:** \`${n.id}\` · **Status:** \`${n.status}\` · **Author:** \`${n.author}\``,
      `- **Source:** \`${n.sourceFile}\`${n.beatId ? ` · **Beat:** \`${n.beatId}\`` : ''}`,
      ...(n.beatText ? [`- **Narration:** ${n.beatText}`] : []),
      `- **Note:** ${n.note}`,
      ...(n.remotionFix ? [`- **Remotion Fix:** ${n.remotionFix}`] : []),
      '',
    );
  });
}
fs.writeFileSync(mdOut, lines.join('\n'), 'utf8');
console.log(JSON.stringify({ total: slim.length, open: open.length, closed: closed.length, summaryBytes: fs.statSync(summaryOut).size }));
'@
  $nodeScript | node - $notesFile $summaryFile $mdFile
  if ($LASTEXITCODE -ne 0) { throw 'Failed to generate slim director notes' }
}

$prepCmd = "mkdir -p '$RemoteRoot/src/scenes' '$RemoteRoot/src/data' '$RemoteRoot/src/kit' '$RemoteRoot/data' '$RemoteRoot/out/review-notes' '$RemoteRoot/pipeline/lib' '$RemoteRoot/projects'"
ssh -o ConnectTimeout=10 $SshHost $prepCmd
if ($LASTEXITCODE -ne 0) { throw 'Failed to create remote directories' }

$pairs = @(
  @{ local = 'package.json'; remote = 'package.json' },
  @{ local = 'tsconfig.json'; remote = 'tsconfig.json' },
  @{ local = 'remotion.config.ts'; remote = 'remotion.config.ts' },
  @{ local = 'pipeline\run-pipeline.mjs'; remote = 'pipeline/run-pipeline.mjs' },
  @{ local = 'pipeline\lib\env.mjs'; remote = 'pipeline/lib/env.mjs' },
  @{ local = 'src\index.ts'; remote = 'src/index.ts' },
  @{ local = 'src\Root.tsx'; remote = 'src/Root.tsx' },
  @{ local = 'src\SozoComposition.tsx'; remote = 'src/SozoComposition.tsx' },
  @{ local = 'src\tokens.ts'; remote = 'src/tokens.ts' },
  @{ local = 'src\scenes\SozoScenes.tsx'; remote = 'src/scenes/SozoScenes.tsx' },
  @{ local = 'src\data\sozo-timings.json'; remote = 'src/data/sozo-timings.json' },
  @{ local = 'data\sozo-script.json'; remote = 'data/sozo-script.json' },
  @{ local = 'out\SozoProposalFilm.mp4'; remote = 'out/SozoProposalFilm.mp4' },
  @{ local = 'out\sozo-render-report.json'; remote = 'out/sozo-render-report.json' },
  @{ local = 'out\review-notes\SozoProposalFilm.mp4.notes.summary.json'; remote = 'out/review-notes/SozoProposalFilm.mp4.notes.summary.json' },
  @{ local = 'out\review-notes\SozoProposalFilm.mp4.notes.md'; remote = 'out/review-notes/SozoProposalFilm.mp4.notes.md' },
  @{ local = 'out\review-notes\SozoProposalFilm.mp4.notes.json'; remote = 'out/review-notes/SozoProposalFilm.mp4.notes.json' }
)

$projDir = Join-Path $StudioRoot 'projects'
if (Test-Path $projDir) {
  Get-ChildItem -Path $projDir -Filter '*.manifest.json' -File | ForEach-Object {
    scp -q $_.FullName "${SshHost}:$RemoteRoot/projects/$($_.Name)"
    if ($LASTEXITCODE -ne 0) { throw "scp failed for projects/$($_.Name)" }
  }
}

foreach ($p in $pairs) {
  $srcPath = Join-Path $StudioRoot $p.local
  if (Test-Path $srcPath) {
    scp -q "$srcPath" "${SshHost}:$RemoteRoot/$($p.remote)"
    if ($LASTEXITCODE -ne 0) { throw "scp failed for $($p.local)" }
  }
}

$kitDir = Join-Path $StudioRoot 'src\kit'
if (Test-Path $kitDir) {
  Get-ChildItem -Path $kitDir -File | ForEach-Object {
    scp -q $_.FullName "${SshHost}:$RemoteRoot/src/kit/$($_.Name)"
    if ($LASTEXITCODE -ne 0) { throw "scp failed for kit/$($_.Name)" }
  }
}

ssh -o ConnectTimeout=10 $SshHost "ls -lh '$RemoteRoot/out/SozoProposalFilm.mp4' '$RemoteRoot/src/scenes/SozoScenes.tsx' '$RemoteRoot/data/sozo-script.json' '$RemoteRoot/src/data/sozo-timings.json' '$RemoteRoot/out/sozo-render-report.json' '$RemoteRoot/out/review-notes/SozoProposalFilm.mp4.notes.summary.json' '$RemoteRoot/out/review-notes/SozoProposalFilm.mp4.notes.md'"
