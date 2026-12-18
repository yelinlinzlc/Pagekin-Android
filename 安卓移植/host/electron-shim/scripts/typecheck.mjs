// Type-checks src/ with tsc (no emit). Usage: node scripts/typecheck.mjs [--build]
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { findTsc, projectRoot } from './shared.mjs'

const build = process.argv.includes('--build')
const args = build ? ['-p', 'tsconfig.build.json'] : ['--noEmit', '-p', 'tsconfig.json']
const result = spawnSync(process.execPath, [findTsc(), ...args], { cwd: projectRoot, stdio: 'inherit' })
process.exit(result.status ?? 1)
