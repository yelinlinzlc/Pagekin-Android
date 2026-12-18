#!/usr/bin/env node
// P1-10: deploy the upstream Vite build output (`Pagekin/dist`) into the Android shell `app/www`
// without touching `app/www/nodejs` (real host bundle) or `app/www/bridge-shim.js`.
//
// - Copies: dist/index.html (with bridge-shim.js + update-shim.js injected before the module entry),
//           dist/assets/**, dist/fonts-mobile/** (WOFF2 subsets, 8.85 MB).
// - Skips:  dist/fonts/** (full TTF collection, 95.6 MB) to keep the debug APK small; upstream
//           paper-ink fonts.css will 404 for /fonts/*.ttf and fall back (mobile components use the
//           PK Mobile * WOFF2 families from /fonts-mobile/). See P1-10 report for the measured
//           font tradeoff.
// - Preserves: www/nodejs/** (host), www/bridge-shim.js, www/update-shim.js, and P4-13 compliance docs
//   (www/LICENSE, NOTICES.md, PRIVACY.md, SOURCE_OFFER.md, licenses/**).
// - P4-13 合规文档：部署（清理）完成后自动把 `../../release-docs`（相对本脚本，即 安卓移植/release-docs）中的
//   LICENSE、NOTICES.md、PRIVACY.md、SOURCE_OFFER.md、licenses/** 复制/更新到 app/www（源文件保留），并在
//   post-deploy must 断言中检查存在；输出统计包含 complianceFiles / complianceBytes / complianceDocs。
//   若 release-docs 源缺失会在清理 www 之前直接失败（避免清空 app/www 后才发现缺文档）。
//
// Usage: node tools/deploy-upstream-www.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(SCRIPT_DIR, '..');
const PROJECT_ROOT = path.resolve(APP_ROOT, '..', '..');
const SRC = path.join(PROJECT_ROOT, 'dist');
const DST = path.join(APP_ROOT, 'www');
// P4-13: release-docs 相对本脚本为 ../../release-docs（app/tools → app → 安卓移植/release-docs）
const RELEASE_DOCS = path.resolve(SCRIPT_DIR, '..', '..', 'release-docs');
const COMPLIANCE_FILES = ['LICENSE', 'NOTICES.md', 'PRIVACY.md', 'SOURCE_OFFER.md'];
const COMPLIANCE_LICENSES_DIR = 'licenses';
const PRESERVE = new Set(['nodejs', 'bridge-shim.js', 'update-shim.js', ...COMPLIANCE_FILES, COMPLIANCE_LICENSES_DIR]);
const SKIP_TOP = new Set(['fonts']); // full TTF dir → not deployed (WOFF2 subsets live in fonts-mobile/)

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function sizeOf(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = sizeOf(p);
      bytes += sub.bytes;
      files += sub.files;
    } else {
      bytes += fs.statSync(p).size;
      files++;
    }
  }
  return { bytes, files };
}

function main() {
  if (!fs.existsSync(SRC)) {
    console.error('missing upstream dist: ' + SRC + ' (run vite build in the Pagekin repo first)');
    process.exit(1);
  }
  const srcIndex = path.join(SRC, 'index.html');
  if (!fs.existsSync(srcIndex)) {
    console.error('missing ' + srcIndex);
    process.exit(1);
  }
  if (!fs.existsSync(path.join(DST, 'nodejs', 'pagekin-host.mjs'))) {
    console.error('refusing to deploy: www/nodejs/pagekin-host.mjs missing (would break host)');
    process.exit(1);
  }
  // P4-13: fail closed before cleaning www if compliance docs source is incomplete.
  for (const rel of COMPLIANCE_FILES) {
    if (!fs.existsSync(path.join(RELEASE_DOCS, rel)) || !fs.statSync(path.join(RELEASE_DOCS, rel)).isFile()) {
      console.error('refusing to deploy: missing release-docs/' + rel + ' at ' + RELEASE_DOCS);
      process.exit(1);
    }
  }
  if (!fs.existsSync(path.join(RELEASE_DOCS, COMPLIANCE_LICENSES_DIR)) || !fs.statSync(path.join(RELEASE_DOCS, COMPLIANCE_LICENSES_DIR)).isDirectory()) {
    console.error('refusing to deploy: missing release-docs/' + COMPLIANCE_LICENSES_DIR + ' at ' + RELEASE_DOCS);
    process.exit(1);
  }
  if (!fs.existsSync(path.join(RELEASE_DOCS, COMPLIANCE_LICENSES_DIR, 'nodejs-mobile-LICENSE.txt'))) {
    console.error('refusing to deploy: missing release-docs/' + COMPLIANCE_LICENSES_DIR + '/nodejs-mobile-LICENSE.txt at ' + RELEASE_DOCS);
    process.exit(1);
  }

  // 1. clean previous upstream web outputs (keep host + bridge shims + preserved files + compliance docs)
  for (const entry of fs.readdirSync(DST, { withFileTypes: true })) {
    if (PRESERVE.has(entry.name)) continue;
    fs.rmSync(path.join(DST, entry.name), { recursive: true, force: true });
  }

  // 2. copy dist dirs/files except skipped full-font dir
  let copiedFiles = 0;
  let copiedBytes = 0;
  function copyTree(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const s = path.join(from, entry.name);
      const d = path.join(to, entry.name);
      if (entry.isDirectory()) copyTree(s, d);
      else {
        fs.copyFileSync(s, d);
        const st = fs.statSync(s);
        copiedFiles++;
        copiedBytes += st.size;
      }
    }
  }
  for (const entry of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (entry.name === 'index.html') continue;
    if (SKIP_TOP.has(entry.name)) continue;
    const s = path.join(SRC, entry.name);
    const d = path.join(DST, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else {
      fs.copyFileSync(s, d);
      copiedFiles++;
      copiedBytes += fs.statSync(s).size;
    }
  }

  // 2b. deployment-layer WebView 104 compat shim (color-mix / :has fallbacks; upstream src untouched)
  const compatSrc = path.join(APP_ROOT, 'tools', 'compat');
  if (!fs.existsSync(compatSrc)) {
    console.error('missing tools/compat (webview104.css/js)');
    process.exit(1);
  }
  for (const f of fs.readdirSync(compatSrc)) {
    const s = path.join(compatSrc, f);
    if (!fs.statSync(s).isFile()) continue;
    fs.mkdirSync(path.join(DST, 'compat'), { recursive: true });
    fs.copyFileSync(s, path.join(DST, 'compat', f));
    copiedFiles++;
    copiedBytes += fs.statSync(s).size;
  }

  // 3. index.html: inject classic scripts before the module entry so window.aiNovelAPI
  //    (bridge-shim.js) exists before React loads/imports the IPC client.
  let html = fs.readFileSync(srcIndex, 'utf8');
  const inject = [
    '    <!-- P1-10 Android shell injection (deploy-upstream-www.mjs): classic scripts run before the deferred module entry -->',
    '    <script src="./compat/upstream-back.js"></script>',
    '    <script src="./bridge-shim.js"></script>',
    '    <script src="./update-shim.js"></script>',
    '    <link rel="stylesheet" href="./compat/webview104.css">',
    '    <link rel="stylesheet" href="./compat/mobile-select-sheet.css">',
    '    <script src="./compat/webview104.js"></script>',
    '    <script src="./compat/mobile-select-sheet.js"></script>',
    '',
  ].join('\n');
  const marker = /([ \t]*)<script type="module"/;
  if (!marker.test(html)) {
    console.error('unexpected dist/index.html: no <script type="module"> entry found');
    process.exit(1);
  }
  html = html.replace(marker, (m, indent) => inject + indent + '<script type="module"');
  // P2-12 T3/M-02: inject the page CSP meta into the deployed index.html (idempotent).
  if (!/http-equiv="Content-Security-Policy"/i.test(html)) {
    const csp = '    <meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; font-src \'self\' data:; media-src \'self\' data: blob:; connect-src \'self\'; worker-src \'self\' blob:; object-src \'none\'; base-uri \'none\'; frame-src \'none\'; form-action \'self\'" />';
    html = html.replace(/<head>/i, '<head>\n' + csp);
  }
  fs.writeFileSync(path.join(DST, 'index.html'), html, 'utf8');
  copiedFiles++;
  copiedBytes += Buffer.byteLength(html, 'utf8');

  // 3b. P4-13 合规文档：从 ../../release-docs 复制/更新 LICENSE、NOTICES.md、PRIVACY.md、SOURCE_OFFER.md、licenses/**
  //     （源文件保留；清理步骤已通过 PRESERVE 保留这些条目，此处覆盖为最新版本；不删除其它资产）
  let complianceFiles = 0;
  let complianceBytes = 0;
  const complianceList = [];
  function copyComplianceFile(src, rel) {
    const dst = path.join(DST, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    const st = fs.statSync(src);
    complianceFiles++;
    complianceBytes += st.size;
    complianceList.push({ file: rel, bytes: st.size, sha256: sha256(fs.readFileSync(src)) });
  }
  for (const rel of COMPLIANCE_FILES) {
    copyComplianceFile(path.join(RELEASE_DOCS, rel), rel);
  }
  function copyComplianceTree(from, relBase) {
    for (const entry of fs.readdirSync(from, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const s = path.join(from, entry.name);
      const rel = `${relBase}/${entry.name}`;
      if (entry.isDirectory()) copyComplianceTree(s, rel);
      else if (entry.isFile()) copyComplianceFile(s, rel);
    }
  }
  copyComplianceTree(path.join(RELEASE_DOCS, COMPLIANCE_LICENSES_DIR), COMPLIANCE_LICENSES_DIR);

  // 4. verify + report
  const must = [
    'index.html',
    'bridge-shim.js',
    'update-shim.js',
    'compat/upstream-back.js',
    'compat/webview104.css',
    'compat/webview104.js',
    'compat/mobile-select-sheet.css',
    'compat/mobile-select-sheet.js',
    'nodejs/pagekin-host.mjs',
    'nodejs/index.js',
    // P4-13 合规文档（缺失即失败，避免打出无 LICENSE/NOTICES 的包）
    ...COMPLIANCE_FILES,
    `${COMPLIANCE_LICENSES_DIR}/nodejs-mobile-LICENSE.txt`,
  ];
  for (const rel of must) {
    if (!fs.existsSync(path.join(DST, rel))) {
      console.error('post-deploy check failed: missing www/' + rel);
      process.exit(1);
    }
  }
  const total = sizeOf(DST);
  const distAll = sizeOf(SRC);
  const skipped = fs.existsSync(path.join(SRC, 'fonts')) ? sizeOf(path.join(SRC, 'fonts')) : { bytes: 0, files: 0 };
  const report = {
    deployedAt: new Date().toISOString(),
    source: SRC,
    target: DST,
    copiedFiles,
    copiedBytes,
    distTotalBytes: distAll.bytes,
    distTotalFiles: distAll.files,
    skippedFontsBytes: skipped.bytes,
    skippedFontsFiles: skipped.files,
    // P4-13 合规文档统计（release-docs → app/www）
    complianceDocs: {
      source: RELEASE_DOCS,
      copiedFiles: complianceFiles,
      copiedBytes: complianceBytes,
      files: complianceList,
    },
    complianceFiles,
    complianceBytes,
    wwwTotalBytes: total.bytes,
    wwwTotalFiles: total.files,
    indexSha256: sha256(fs.readFileSync(path.join(DST, 'index.html'))),
    assets: fs.readdirSync(path.join(DST, 'assets')).length,
    fontsMobile: sizeOf(path.join(DST, 'fonts-mobile')),
  };
  const outDir = path.join(APP_ROOT, 'build-output');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'upstream-www-deploy.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}

main();
