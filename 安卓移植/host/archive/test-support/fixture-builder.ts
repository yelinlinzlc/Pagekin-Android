// Build-time bundled test fixture builder (NOT part of the production `dist/pagekin-archive.mjs` API).
//
// Creates a real canonical Pagekin project using the upstream project creation code on the host SQLite adapter:
//   projectAccess.createProject -> createProjectDatabase (migrations 0 -> v13) -> initProjectDatabase
//   -> ProjectCoreRepository.init/update -> (optional) raw assets + seeded drafts/avatars/ledger rows.
// Mirrors the fixture seed used by upstream `electron/services/__tests__/project-archive-service.test.ts`.

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

import { projectAccess } from '../../../../electron/services/project-access'
import {
  closeProjectDatabase,
  createProjectDatabase,
  initProjectDatabase,
} from '../../../../electron/database'
import { ProjectCoreRepository } from '../../../../electron/repositories/project-core-repository'
import { DIR_PROMPTS } from '../../../../src/shared/project-paths'
import {
  CANONICAL_PROJECT_DATABASE,
  CANONICAL_PROJECT_DIRECTORY,
} from '../../../../src/shared/project-format'
import { resolveWritingLanguage } from '../../../../src/shared/writing-language'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

function hash(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

export interface FixtureProjectSeedInfo {
  body: string
  secret: string
  secretDigest: string
  avatarPath: string
  avatarSha256: string
  characterIds: [string, string]
}

export interface FixtureProjectOptions {
  parentDir: string
  name?: string
  genre?: string
  targetAudience?: string
  writingLanguage?: string
  /** Seed realistic draft/outbox/character/avatar/ledger rows (default true). */
  seed?: boolean
  /** Write canonical raw assets (prompts/skills/writing-skills.json, default true). */
  rawAssets?: boolean
  /** Timestamp passed to project manifest createdAt (optional). */
  createdAt?: string
}

export interface FixtureProjectInfo {
  root: string
  storageRoot: string
  databasePath: string
  projectId: string
  name: string
  seed: FixtureProjectSeedInfo | null
  rawAssetFiles: string[]
}

function writeText(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

function seedProjectRows(databasePath: string, projectId: string, info: { name: string; genre: string; targetAudience: string }): FixtureProjectSeedInfo {
  const body = '雨落在铜钥匙上。作者写下 C:\\某地\\旧稿.txt，字节必须原样。'
  const secret = 'token-绝不外带'
  const rawReceipt = JSON.stringify({ secretRef: secret, path: 'C:\\Users\\writer\\token.txt' })
  const secretDigest = hash(rawReceipt)
  const avatar = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 9)])
  const characterA = randomUUID()
  const characterB = randomUUID()
  const avatarPath = `avatars/${hash(characterA)}/1-${hash(avatar)}.png`
  const storageRoot = path.dirname(databasePath)
  fs.mkdirSync(path.dirname(path.join(storageRoot, avatarPath)), { recursive: true })
  fs.writeFileSync(path.join(storageRoot, avatarPath), avatar)
  const database = new Database(databasePath)
  database.pragma('foreign_keys = ON')
  try {
    database.transaction(() => {
      database.prepare(
        "UPDATE project_core SET project_name=?, genre=?, target_audience=?, total_chapters=?, words_per_chapter=? WHERE id='main'",
      ).run(info.name, info.genre, info.targetAudience, 20, 3000)
      database.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(body)
      database.prepare(`INSERT INTO drafts_all(id,chapter_number,version,status,source,content_id,word_count,source_dependencies)
        VALUES(1,1,1,'finalized','write',1,?,?)`).run(body.length, '[]')
      database.prepare(`INSERT INTO finalization_outbox_all(
        finalization_id,draft_id,chapter_number,chapter_title,content_hash,content_revision,content_snapshot,
        target_file_name,publication_status,last_error
      ) VALUES(?,?,?,?,?,1,?,?,'pending',?)`).run('finalization-1', 1, 1, '雨夜', hash(body), body, '第一章-雨夜.md', `C:\\错误\\${secret}`)
      database.prepare(`INSERT INTO characters(character_id,name,role,static_provenance)
        VALUES(?,?,'protagonist','{}'),(?,?,'supporting','{}')`).run(characterA, '林澈', characterB, '苏晚')
      database.prepare(`INSERT INTO character_avatar_assets(
        character_id,asset_revision,relative_path,content_hash,mime,byte_size,source_reference
      ) VALUES(?,1,?,?,'image/png',?,'avatar.png')`).run(characterA, avatarPath, hash(avatar), avatar.length)
      database.prepare('INSERT INTO character_identity_approvals(operation_id,payload_hash,receipt_json) VALUES(?,?,?)')
        .run('approval-1', hash('approval'), JSON.stringify({ operationId: 'approval-1', secretRef: secret }))
      database.prepare(`INSERT INTO character_relationships(
        relationship_id,source_character_id,target_character_id,relation,source_display_snapshot,
        target_display_snapshot,provenance_json,approval_id
      ) VALUES(?,?,?,?,?,?,?,?)`).run('relationship-1', characterA, characterB, '盟友', '林澈', '苏晚',
        JSON.stringify({ source: 'author' }), 'approval-1')
      database.prepare(`INSERT INTO recovery_candidates(
        candidate_id,run_id,step_id,project_id,chapter_number,chapter_title,source_snapshot,source_hash,
        source_draft_identity_captured,visible_text,content_hash,failure_code,failure_reason,status
      ) VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?,'pending')`).run(
        'candidate-1', 'run-1', 'step-1', projectId, 2, '第二章', JSON.stringify({
          chapterNumber: 2, title: '第二章', role: '推进', purpose: '追踪', keyEvents: '发现线索', characters: ['林澈'],
        }), hash('source'), '候选正文', hash('候选正文'), 'MODEL_UNKNOWN', `secretRef=${secret}`,
      )
      const action = { projectId, epoch: 'epoch-1', operation: 'draft', uiActionNonce: 'nonce',
        frozenInputHash: hash('input'), rootActionId: 'root-1', status: 'active' }
      database.prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)')
        .run('root-1', 'root-key-1', JSON.stringify({ ...action, secretRef: secret }), JSON.stringify({
          maxPhysicalRequests: 2, maxTokenLiability: 1000, maxOutputPerRequest: 500, maxActiveElapsedMs: 1000,
        }))
      database.prepare('INSERT INTO generation_runs VALUES(?,?,?,?,?,?)').run(
        'run-1', 'root-1', JSON.stringify({ projectId, epoch: 'epoch-1', fingerprint: {},
          contextSnapshotId: 'context-1', sourceManifest: { secretRef: secret }, sourceRefs: [] }), 'running', 1, 'open-key-1')
      const attempt = { attemptId: 'attempt-1', reservationId: 'reservation-1', rootActionId: 'root-1',
        status: 'unknown', reservedTokens: 500, requestedOutputTokens: 400 }
      database.prepare('INSERT INTO generation_attempts VALUES(?,?,?,?,?,?,?)').run(
        'attempt-1', 'reservation-1', 'run-1', 'root-1', JSON.stringify(attempt),
        JSON.stringify({ rawReceipt, digest: secretDigest }), 'invocation-1')
      const artifact = { artifactId: 'artifact-1', attemptId: 'attempt-1', rootActionId: 'root-1',
        projectId, epoch: 'epoch-1', fingerprint: {}, revision: 1,
        text: '候选续写 C:\\作者设定\\地点', textHash: hash('候选续写 C:\\作者设定\\地点') }
      database.prepare('INSERT INTO generation_artifacts VALUES(?,?,?,?,?,?)').run(
        'artifact-1', 'attempt-1', 'run-1', JSON.stringify(artifact), 1, 'partial')
      database.prepare("INSERT INTO import_legacy_identity_bridge VALUES(?,?,?,?,datetime('now'))")
        .run('legacy-secret', Buffer.from(secret).toString('hex'), '01'.repeat(12), '02'.repeat(16))
      database.prepare(`INSERT INTO import_runs(
        id,purpose,root_run_id,effect_namespace,source_fingerprint,manifest_fingerprint,source_display_json,
        locale,stage,status,total_chapters,manifest_chapter_count,execution_owner,execution_epoch,lease_expires_at
      ) VALUES(?,?,?,?,?,?,?,'zh-CN','parsing','running',0,0,?,?,?)`).run(
        'import-1', 'reference', 'import-1', 'import:reference:import-1', hash('source-file'), hash('manifest'),
        JSON.stringify([{ displayName: '资料.txt', mediaType: 'text/plain', size: 12 }]), secret, 9, 999999,
      )
    })()
  } finally {
    database.close()
  }
  return {
    body,
    secret,
    secretDigest,
    avatarPath,
    avatarSha256: hash(avatar),
    characterIds: [characterA, characterB],
  }
}

export function createFixtureProject(options: FixtureProjectOptions): FixtureProjectInfo {
  const parentDir = path.resolve(options.parentDir)
  fs.mkdirSync(parentDir, { recursive: true })
  const name = typeof options.name === 'string' && options.name.trim() ? options.name.trim() : '铜钥匙'
  const genre = options.genre ?? '悬疑'
  const targetAudience = options.targetAudience ?? '成年读者'
  const created = projectAccess.createProject(parentDir, name)
  const root = created.rootPath
  const storageRoot = path.join(root, CANONICAL_PROJECT_DIRECTORY)
  const databasePath = path.join(storageRoot, CANONICAL_PROJECT_DATABASE)
  try {
    fs.mkdirSync(path.join(root, DIR_PROMPTS), { recursive: true })
    createProjectDatabase(root, Buffer.alloc(32, 7))
    initProjectDatabase(root)
    ProjectCoreRepository.init(name, resolveWritingLanguage(options.writingLanguage ?? 'zh-CN'))
    ProjectCoreRepository.update({ genre, targetAudience, totalChapters: 20, wordsPerChapter: 3000 } as never)
    closeProjectDatabase()
  } catch (error) {
    try { closeProjectDatabase() } catch { /* ignore */ }
    throw error
  }

  const rawAssetFiles: string[] = []
  if (options.rawAssets !== false) {
    const files: Array<[string, string]> = [
      ['prompts/system-zh.txt', '你是书童的中文写作助手。\n'],
      ['skills/demo-skill/SKILL.md', '# 示例技能\n\n保持人物口吻一致。\n'],
      ['skills/demo-skill/reference/notes.txt', '参考资料：渡口、铜钥匙。\n'],
      ['writing-skills.json', '{"version":1,"skills":["demo-skill"]}\n'],
    ]
    for (const [relative, text] of files) {
      const file = path.join(storageRoot, ...relative.split('/'))
      writeText(file, text)
      rawAssetFiles.push(relative)
    }
  }

  let seed: FixtureProjectSeedInfo | null = null
  if (options.seed !== false) {
    seed = seedProjectRows(databasePath, created.projectId, { name, genre, targetAudience })
  }
  return {
    root,
    storageRoot,
    databasePath,
    projectId: created.projectId,
    name,
    seed,
    rawAssetFiles,
  }
}

export function hashFixtureValue(value: Buffer | string): string {
  return hash(value)
}
