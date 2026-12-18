// Builds dist/index.mjs (ESM bundle) + dist/index.d.ts + dist/types.d.ts + artifacts/build-meta.json.
// Upstream pure TS modules (src/shared/knowledge-*, electron/embedding.ts chunkText/generateEmbeddings,
// provider-presets, knowledge-base-failure, ...) are pulled in read-only through `@upstream/*` aliases.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
export const projectRoot = path.resolve(here, '..')
const srcDir = path.join(projectRoot, 'src')
const distDir = path.join(projectRoot, 'dist')
const artifactsDir = path.join(projectRoot, 'artifacts')
const pagekinRoot = path.resolve(projectRoot, '..', '..', '..')

export const upstreamAliases = {
  '@upstream/knowledge-query': path.join(pagekinRoot, 'src', 'shared', 'knowledge-query.ts'),
  '@upstream/knowledge-recall': path.join(pagekinRoot, 'src', 'shared', 'knowledge-recall.ts'),
  '@upstream/full-text-search': path.join(pagekinRoot, 'src', 'shared', 'full-text-search.ts'),
  '@upstream/knowledge-document-role': path.join(pagekinRoot, 'src', 'shared', 'knowledge-document-role.ts'),
  '@upstream/generation-knowledge': path.join(pagekinRoot, 'src', 'shared', 'generation-knowledge.ts'),
  '@upstream/embedding': path.join(pagekinRoot, 'electron', 'embedding.ts'),
  '@upstream/embedding-options': path.join(pagekinRoot, 'src', 'shared', 'embedding-options.ts'),
  '@upstream/provider-presets': path.join(pagekinRoot, 'src', 'shared', 'provider-presets.ts'),
  '@upstream/knowledge-base-failure': path.join(pagekinRoot, 'electron', 'services', 'knowledge-base-failure.ts'),
}

export async function build() {
  fs.mkdirSync(distDir, { recursive: true })
  fs.mkdirSync(artifactsDir, { recursive: true })
  for (const [specifier, target] of Object.entries(upstreamAliases)) {
    if (!fs.existsSync(target)) throw new Error(`missing upstream module for ${specifier}: ${target}`)
  }
  const outfile = path.join(distDir, 'index.mjs')
  const result = await esbuild.build({
    absWorkingDir: projectRoot,
    entryPoints: [path.join(srcDir, 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    charset: 'utf8',
    keepNames: true,
    treeShaking: true,
    external: ['node:*'],
    alias: upstreamAliases,
    metafile: true,
    logLevel: 'warning',
  })
  fs.copyFileSync(path.join(srcDir, 'index.d.ts'), path.join(distDir, 'index.d.ts'))
  fs.copyFileSync(path.join(srcDir, 'types.ts'), path.join(distDir, 'types.d.ts'))

  const text = fs.readFileSync(outfile, 'utf8')
  const bytes = fs.statSync(outfile).size
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')
  const inputs = Object.keys(result.metafile.inputs)
  const upstreamInputs = inputs.filter(p => p.startsWith('..') || /(^|\/)electron\//.test(p) || /(^|\/)src\/shared\//.test(p)).sort()
  const ownInputs = inputs.filter(p => !upstreamInputs.includes(p)).sort()
  const meta = {
    builtAt: new Date().toISOString(),
    node: process.version,
    esbuild: esbuild.version,
    outfile: 'dist/index.mjs',
    bytes,
    lines: text.split('\n').length,
    sha256,
    inputCount: inputs.length,
    ownInputs,
    upstreamInputs,
    alias: Object.fromEntries(Object.entries(upstreamAliases).map(([key, value]) => [key, path.relative(projectRoot, value).replace(/\\/g, '/')])),
    outputs: result.metafile.outputs,
    leftoverUpstreamSpecifiers: [...text.matchAll(/from\s+["']@upstream\/[^"']+["']/g)].map(match => match[0]),
    requireCalls: [...text.matchAll(/\brequire\w*\(\s*["'][^"']+["']\s*\)/g)].map(match => match[0]),
  }
  fs.writeFileSync(path.join(artifactsDir, 'build-meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
  console.log(`built dist/index.mjs ${bytes}B lines=${meta.lines} sha256=${sha256.slice(0, 16)}… inputs=${inputs.length} (own=${ownInputs.length}, upstream=${upstreamInputs.length})`)
  console.log(`upstream inputs: ${upstreamInputs.map(p => path.basename(p)).join(', ')}`)
  console.log(`leftover @upstream imports=${meta.leftoverUpstreamSpecifiers.length}, require() calls=${meta.requireCalls.length}`)
  console.log(`esbuild ${esbuild.version} node ${process.version}`)
  return meta
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build()
}
