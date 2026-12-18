// Builds dist/index.mjs (ESM), dist/index.cjs (CJS) and emits dist/*.d.ts via tsc.
// Usage: node scripts/build.mjs
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { loadEsbuild, findTsc, projectRoot, rel, fileSize } from './shared.mjs'

const esbuild = loadEsbuild()
const srcDir = path.join(projectRoot, 'src')
const distDir = path.join(projectRoot, 'dist')
fs.mkdirSync(distDir, { recursive: true })

const common = {
  entryPoints: [path.join(srcDir, 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  charset: 'utf8',
  keepNames: true,
  logLevel: 'warning',
}

esbuild.buildSync({ ...common, format: 'esm', outfile: path.join(distDir, 'index.mjs') })
esbuild.buildSync({ ...common, format: 'cjs', outfile: path.join(distDir, 'index.cjs') })

// Emit declarations next to the bundles (dist/index.d.ts, dist/core.d.ts, dist/types.d.ts).
const tsc = spawnSync(process.execPath, [findTsc(), '-p', 'tsconfig.build.json'], { cwd: projectRoot, encoding: 'utf8' })
if (tsc.status !== 0) {
  process.stderr.write(tsc.stdout ?? '')
  process.stderr.write(tsc.stderr ?? '')
  throw new Error('tsc declaration emit failed')
}

const lines = []
for (const file of ['dist/index.mjs', 'dist/index.cjs', 'dist/index.d.ts', 'dist/core.d.ts', 'dist/types.d.ts']) {
  const full = path.join(projectRoot, file)
  lines.push(`${file} ${fileSize(full)}B`)
}
lines.push(`esbuild ${esbuild.version} node ${process.version}`)
const log = lines.join('\n') + '\n'
fs.mkdirSync(path.join(projectRoot, 'artifacts'), { recursive: true })
fs.writeFileSync(path.join(projectRoot, 'artifacts', 'build-log.txt'), log)
console.log(`built dist: ${lines.slice(0, 5).join(', ')}`)
console.log(lines[lines.length - 1])
console.log(`root: ${rel(distDir)}`)
