// One-command test entry: build dist -> build smoke bundles -> tsc --noEmit -> node --test (NODE_ENV=test).
// Output is mirrored to artifacts/test-run.txt. Usage: node scripts/run-tests.mjs
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { projectRoot, findTsc } from './shared.mjs'

function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: projectRoot, encoding: 'utf8', ...options })
  return { label, result, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

const steps = []
for (const script of ['scripts/build.mjs', 'scripts/build-smoke.mjs']) {
  const step = run(script, process.execPath, [script])
  if (step.output.trim()) process.stdout.write(step.output)
  if (step.result.status !== 0) {
    console.error(`FAILED: ${script}`)
    process.exit(step.result.status ?? 1)
  }
  steps.push(step)
}

const typecheck = run('tsc --noEmit', process.execPath, [findTsc(), '--noEmit', '-p', 'tsconfig.json'])
if (typecheck.output.trim()) process.stdout.write(typecheck.output)

const tests = run('node --test', process.execPath, ['--test'], { env: { ...process.env, NODE_ENV: 'test' } })
process.stdout.write(tests.output)

const logPath = path.join(projectRoot, 'artifacts', 'test-run.txt')
fs.mkdirSync(path.dirname(logPath), { recursive: true })
fs.writeFileSync(logPath, [
  `$ node scripts/build.mjs  (exit ${steps[0].result.status})`,
  steps[0].output.trim(),
  '',
  `$ node scripts/build-smoke.mjs  (exit ${steps[1].result.status})`,
  steps[1].output.trim(),
  '',
  `$ tsc --noEmit -p tsconfig.json  (exit ${typecheck.result.status})`,
  typecheck.output.trim() || '(no output)',
  '',
  '$ NODE_ENV=test node --test  (exit ' + tests.result.status + ')',
  tests.output,
].join('\n'))

if (typecheck.result.status !== 0) {
  console.error('FAILED: tsc --noEmit')
  process.exit(typecheck.result.status ?? 1)
}
process.exit(tests.result.status ?? 1)
