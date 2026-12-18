// Builds artifacts/upstream-compat.mjs: an independent esbuild bundle of upstream pure-TS reference modules
// (read-only) used by test/04 to cross-check chunking, query terms, recall fusion, lanes and row-by-row FTS ranking.
// Also records the upstream input list in artifacts/compat-meta.json.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')
const pagekinRoot = path.resolve(projectRoot, '..', '..', '..')
const artifactsDir = path.join(projectRoot, 'artifacts')
const outfile = path.join(artifactsDir, 'upstream-compat.mjs')

export async function buildCompat() {
  fs.mkdirSync(artifactsDir, { recursive: true })
  const contents = `
export { chunkText } from './electron/embedding.ts'
export { knowledgeTerms, textKnowledgeQuery, knowledgeQueryText, writingKnowledgeQuery } from './src/shared/knowledge-query.ts'
export { fuseRecall, RECIPROCAL_RANK_K } from './src/shared/knowledge-recall.ts'
export { knowledgeDocumentRole, isKnowledgeMaterialRole, KNOWLEDGE_MATERIAL_ROLES } from './src/shared/knowledge-document-role.ts'
export { knowledgeLaneOf } from './src/shared/generation-knowledge.ts'
export { rankFullText, fullTextFilter } from './test/helpers/row-by-row-word-ranking.ts'
`
  const result = await esbuild.build({
    absWorkingDir: pagekinRoot,
    stdin: { contents, resolveDir: pagekinRoot, loader: 'ts', sourcefile: 'upstream-compat-entry.ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    charset: 'utf8',
    keepNames: true,
    treeShaking: true,
    external: ['node:*'],
    outfile,
    metafile: true,
    logLevel: 'warning',
  })
  const text = fs.readFileSync(outfile, 'utf8')
  const bytes = fs.statSync(outfile).size
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')
  const inputs = Object.keys(result.metafile.inputs).sort()
  const meta = {
    builtAt: new Date().toISOString(),
    node: process.version,
    esbuild: esbuild.version,
    outfile: 'artifacts/upstream-compat.mjs',
    bytes,
    sha256,
    inputCount: inputs.length,
    inputs,
    exports: ['chunkText', 'knowledgeTerms', 'textKnowledgeQuery', 'knowledgeQueryText', 'writingKnowledgeQuery', 'fuseRecall', 'RECIPROCAL_RANK_K', 'knowledgeDocumentRole', 'isKnowledgeMaterialRole', 'KNOWLEDGE_MATERIAL_ROLES', 'knowledgeLaneOf', 'rankFullText', 'fullTextFilter'],
  }
  fs.writeFileSync(path.join(artifactsDir, 'compat-meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
  console.log(`built artifacts/upstream-compat.mjs ${bytes}B sha256=${sha256.slice(0, 16)}… inputs=${inputs.length}`)
  console.log(`inputs: ${inputs.join(', ')}`)
  return meta
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildCompat()
}
