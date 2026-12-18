# 附录：IPC 通道与数据表清单

- 生成日期：2026-12-18；基准：Pagekin v1.5.6 / commit `0297b2c`
- 用途：移植排期与验收的覆盖清单。通道由生产代码里的 `ipcMain.handle/on` 及 `handle()` 调用正则扫描得到，共 **207 个**（循环注册的 `generation:*`、`import-generation:*`、`review-revision:*` 等动态通道不在内）；`src/shared/ipc-channels.ts` 里另有 224 个契约键（`db:` 103、`kb:` 21、`project:` 15、`llm:` 14、`chapter:` 12、`fs:` 11、`mcp:` 9 等）；`generation-owner-contract.ts` 单独列出 26 个 `generation:*` 通道（begin/execute/cancel/pause/resume/retry-draft-short-outline/commit-draft/prepare-draft-context/read-visible-composition/list-recovery 等）。数据表由 18 个迁移文件中的 `CREATE TABLE` 扫描得到，共 **55 个**（含历史/过渡表）。

## 1. IPC 通道（按前缀分组）

| 前缀 | 数量 | 通道 | 注册文件（主） |
| --- | ---: | --- | --- |
| `db:` | 101 | `db:annotation-commit`、`db:annotation-history-list`、`db:blueprint-character-sync-complete`、`db:blueprint-character-sync-get`、`db:blueprint-character-sync-list-pending`、`db:blueprint-clear-all`、`db:blueprint-commit-range`、`db:blueprint-delete`、`db:blueprint-get`、`db:blueprint-get-all`、`db:blueprint-relationship-hints`、`db:blueprint-update-notes`、`db:blueprint-upsert`、`db:blueprint-upsert-many`、`db:character-continuity-nodes`、`db:character-continuity-preflight-nodes`、`db:character-continuity-timeline`、`db:character-get-all`、`db:character-roster-commit`、`db:character-roster-read`、`db:close`、`db:consistency-exemption-list`、`db:consistency-exemption-revoke`、`db:consistency-exemption-save`、`db:continuity-list-before`、`db:continuity-read-source`、`db:continuity-save-finalized`、`db:draft-authority-sequence`、`db:draft-create`、`db:draft-delete`、`db:draft-export-authority-current`、`db:draft-export-snapshot`、`db:draft-get-finalized`、`db:draft-get-full`、`db:draft-get-latest`、`db:draft-get-max-finalized-chapter`、`db:draft-get-meta`、`db:draft-import-finalized-batch`、`db:draft-list`、`db:draft-list-all`、`db:draft-next-version`、`db:draft-update-content`、`db:draft-update-status`、`db:finalization-link-knowledge-document`、`db:get-llm-history`、`db:get-llm-stats`、`db:import-global-facts-commit`、`db:import-run-advance-stage`、`db:import-run-author-preview`、`db:import-run-cancel-at-boundary`、`db:import-run-complete`、`db:import-run-complete-batch`、`db:import-run-effect-receipt-commit`、`db:import-run-effect-receipt-get`、`db:import-run-effect-receipt-prepare`、`db:import-run-fail`、`db:import-run-finalize-parsing`、`db:import-run-get`、`db:import-run-list-chapters`、`db:import-run-list-resumable`、`db:import-run-prepare-inspection`、`db:import-run-renew-execution`、`db:import-run-request-cancel`、`db:import-run-restart`、`db:import-run-start-resume`、`db:narrative-thread-assignment-remove`、`db:narrative-thread-assignment-set`、`db:narrative-thread-event-confirm`、`db:narrative-thread-list`、`db:narrative-thread-list-relevant`、`db:narrative-thread-plan-create`、`db:narrative-thread-plan-delete`、`db:narrative-thread-plan-update`、`db:narrative-thread-review-candidates`、`db:plot-tree-clear`、`db:plot-tree-read`、`db:post-process-create-run`、`db:post-process-get-latest-run`、`db:post-process-get-steps`、`db:post-process-is-all-passed`、`db:post-process-mark-step-failed`、`db:post-process-mark-step-ok`、`db:project-core-commit-generated`、`db:project-core-get`、`db:project-core-synopsis-commit`、`db:project-core-update`、`db:recovery-candidate-list`、`db:recovery-candidate-record`、`db:recovery-candidate-resolve`、`db:recovery-candidate-update`、`db:review-create`、`db:review-cycle-get`、`db:review-get-full`、`db:review-get-latest`、`db:review-list`、`db:review-next-index`、`db:revision-get-full`、`db:revision-get-pending`、`db:revision-list`、`db:revision-mark-discarded`、`db:revision-merge` | `controllers/db-controller.ts` |
| `project:` | 15 | `project:archive-export`、`project:archive-restore`、`project:create`、`project:delete`、`project:get-runtime-context`、`project:import-legacy-copy`、`project:open`、`project:overview-current`、`project:peek-overview`、`project:recent-list`、`project:recent-remove`、`project:save`、`project:smoke-open-confirm`、`project:smoke-open-request`、`project:update-config` | `controllers/project-controller.ts`, `controllers/project-archive-controller.ts` |
| `llm:` | 14 | `llm:delete-model`、`llm:discover-local-context-window`、`llm:discover-models`、`llm:get-default-embedding-model`、`llm:get-default-model`、`llm:get-default-rerank-model`、`llm:get-stage-models`、`llm:list-models`、`llm:save-model`、`llm:set-default-embedding-model`、`llm:set-default-model`、`llm:set-default-rerank-model`、`llm:set-stage-model`、`llm:test-connection` | `controllers/llm-controller.ts` |
| `fs:` | 11 | `fs:check-exists`、`fs:grant-mkdir`、`fs:grant-read-file`、`fs:grant-write-file`、`fs:list-dir`、`fs:mkdir`、`fs:read-file`、`fs:read-json`、`fs:retire-legacy-prompt`、`fs:write-file`、`fs:write-json` | `controllers/fs-controller.ts`, `controllers/external-file-grant-controller.ts` |
| `mcp:` | 9 | `mcp:call-tool`、`mcp:connect`、`mcp:disconnect`、`mcp:disconnect-all`、`mcp:get-config-path`、`mcp:get-servers-status`、`mcp:list-resources`、`mcp:list-tools`、`mcp:load-config` | `mcp/mcp-ipc-bridge.ts` |
| `cloud-backup:` | 8 | `cloud-backup:backup`、`cloud-backup:cancel`、`cloud-backup:clear-credential`、`cloud-backup:confirm-binding`、`cloud-backup:connect`、`cloud-backup:list`、`cloud-backup:restore-copy`、`cloud-backup:view` | `controllers/cloud-backup-controller.ts` |
| `dialog:` | 7 | `dialog:select-export-directory`、`dialog:select-folder`、`dialog:select-legacy-project`、`dialog:select-novel-files`、`dialog:select-project-archive`、`dialog:select-project-archive-export`、`dialog:select-project-restore-target` | `controllers/project-archive-controller.ts`, `controllers/project-controller.ts`, `controllers/external-file-grant-controller.ts` 等 4 个文件 |
| `skills:` | 6 | `skills:inspect-github`、`skills:install-github`、`skills:install-local`、`skills:list-user`、`skills:pick-local`、`skills:uninstall-user` | `controllers/app-data-controller.ts` |
| `update:` | 6 | `update:check`、`update:defer-reminder`、`update:download`、`update:get-state`、`update:open-release`、`update:quit-and-install` | `controllers/update-controller.ts` |
| `window:` | 6 | `window:close`、`window:hold-session-end`、`window:minimize`、`window:notify-stage`、`window:resolve-close`、`window:toggle-maximize` | `controllers/window-controller.ts`, `controllers/stage-notification-controller.ts` |
| `character-avatar:` | 4 | `character-avatar:choose`、`character-avatar:commit`、`character-avatar:read-batch`、`character-avatar:remove` | `controllers/character-avatar-controller.ts` |
| `prompt:` | 3 | `prompt:delete-global`、`prompt:load-global`、`prompt:save-global` | `controllers/app-data-controller.ts` |
| `startup:` | 3 | `startup:appearance-ack`、`startup:get-state`、`startup:open-file-helper-guide` | `controllers/startup-controller.ts` |
| `unsaved-edits:` | 3 | `unsaved-edits:read`、`unsaved-edits:set-aside`、`unsaved-edits:write` | `controllers/unsaved-edits-controller.ts` |
| `usage-stats:` | 3 | `usage-stats:choose`、`usage-stats:mark-used`、`usage-stats:read` | `controllers/usage-stats-controller.ts` |
| `config:` | 2 | `config:get`、`config:set` | `controllers/config-controller.ts` |
| `finalization:` | 2 | `finalization:commit`、`finalization:retry` | `controllers/finalization-controller.ts` |
| `model-provider-resource:` | 1 | `model-provider-resource:open` | `controllers/model-provider-resource-controller.ts` |
| `official-homepage:` | 1 | `official-homepage:open` | `controllers/official-homepage-controller.ts` |
| `user-survey:` | 1 | `user-survey:open` | `controllers/user-survey-controller.ts` |
| `writing-stats:` | 1 | `writing-stats:read` | `controllers/writing-stats-controller.ts` |

## 2. 数据表（按迁移文件）

| 表名 | 来源迁移文件 |
| --- | --- |
| `annotation_history` | `m09-annotation-history.ts` |
| `blueprint_character_sync_operations` | `baseline-blueprint-schema.ts` |
| `blueprint_commit_operations` | `baseline-blueprint-schema.ts` |
| `blueprint_continuity_suggestions` | `m08-continuity-foundation.ts` |
| `blueprints` | `baseline-schema.ts` |
| `chapter_deletion_operations` | `baseline-schema.ts` |
| `character_aliases` | `m02-character-identity.ts` |
| `character_avatar_assets` | `m05-character-assets.ts` |
| `character_avatar_unresolved` | `m05-character-assets.ts` |
| `character_continuity_events` | `m08-continuity-foundation.ts` |
| `character_identity_approvals` | `m02-character-identity.ts` |
| `character_identity_meta` | `m02-character-identity.ts` |
| `character_identity_origins` | `m02-character-identity.ts` |
| `character_identity_proposals` | `m02-character-identity.ts` |
| `character_relationships` | `m02-character-identity.ts` |
| `characters` | `baseline-schema.ts` |
| `characters_m02` | `m02-character-identity.ts` |
| `consistency_exemptions` | `baseline-schema.ts` |
| `consistency_exemptions_m08` | `m08-continuity-foundation.ts` |
| `contents` | `baseline-schema.ts` |
| `continuity_projection_meta` | `baseline-schema.ts` |
| `drafts` | `baseline-schema.ts` |
| `finalization_outbox` | `baseline-schema.ts` |
| `finalized_draft_import_operations` | `baseline-schema.ts` |
| `generation_artifacts` | `m01-generation-runs.ts` |
| `generation_attempts` | `m01-generation-runs.ts` |
| `generation_roots` | `m01-generation-runs.ts` |
| `generation_runs` | `m01-generation-runs.ts` |
| `import_effect_ledger` | `m04-import-effect-ledger.ts` |
| `import_global_fact_operations` | `baseline-schema.ts` |
| `import_legacy_identity_bridge` | `baseline-schema.ts` |
| `import_reference_documents` | `baseline-schema.ts` |
| `import_run_chapters` | `baseline-schema.ts` |
| `import_run_knowledge_receipts` | `baseline-schema.ts` |
| `import_run_receipts` | `baseline-schema.ts` |
| `import_run_source_chapters` | `baseline-schema.ts` |
| `import_run_sources` | `baseline-schema.ts` |
| `import_runs` | `baseline-schema.ts` |
| `import_runs_stage_v3` | `baseline-schema.ts` |
| `import_source_aliases` | `baseline-schema.ts` |
| `import_source_chapter_map` | `baseline-schema.ts` |
| `llm_calls` | `baseline-schema.ts` |
| `narrative_thread_assignments` | `m08-continuity-foundation.ts` |
| `narrative_thread_confirmations` | `baseline-schema.ts` |
| `narrative_thread_plans` | `baseline-schema.ts` |
| `post_process_runs` | `baseline-schema.ts` |
| `post_process_steps` | `baseline-schema.ts` |
| `project_core` | `baseline-schema.ts` |
| `recovery_candidates` | `baseline-schema.ts` |
| `review_cycle_merges` | `m03-review-cycle.ts` |
| `review_cycles` | `m03-review-cycle.ts` |
| `review_findings` | `m03-review-cycle.ts` |
| `reviews` | `baseline-schema.ts` |
| `revisions` | `baseline-schema.ts` |
| `summary_snapshots` | `baseline-schema.ts` |

## 3. 迁移文件

- `baseline-blueprint-schema.ts`（33 行）
- `baseline-schema.ts`（980 行）
- `desktop-registry.ts`（120 行）
- `m00-baseline.ts`（9 行）
- `m01-generation-runs.ts`（27 行）
- `m02-character-identity.ts`（116 行）
- `m03-review-cycle.ts`（659 行）
- `m04-import-effect-ledger.ts`（245 行）
- `m05-character-assets.ts`（347 行）
- `m07-chapter-recycle.ts`（60 行）
- `m08-continuity-foundation.ts`（152 行）
- `m09-annotation-history.ts`（24 行）
- `m10-ai-sources.ts`（15 行）
- `m11-review-proof-v2.ts`（6 行）
- `m12-blueprint-bridge.ts`（21 行）
- `registry.ts`（90 行）
- `runner.ts`（87 行）
- `sqlite-schema-adapter.ts`（28 行）

## 4. 主进程业务模块地图（按行数）

### electron/services（104 文件 / 21096 行）

main-generation-owner.ts(1841)、project-archive-service.ts(1469)、project-restore-service.ts(939)、portable-project-archive.ts(761)、webdav-backup-service.ts(693)、generation-source-binding.ts(654)、update-service.ts(572)、project-peek.ts(463)、legacy-project-copy-import.ts(450)、model-discovery-service.ts(404)、sqlite-project-migration.ts(379)、portable-project-format.ts(369)、generation-knowledge-source.ts(367)、character-proposal-service.ts(358)、project-access.ts(355)、epub-extraction-service.ts(353)、review-revision-generation.ts(351)、project-format-migration.ts(339)、portable-transfer-authority.ts(320)、generation-run-service.ts(320)、main-generation-plan.ts(311)、chapter-deletion-service.ts(303)、external-file-grant-service.ts(294)、cloud-credential-store.ts(268)、global-data-migration.ts(253)、editor-inline-generation.ts(238)、writing-skill-package.ts(232)、generation-draft-effects.ts(228)、cloud-project-binding-store.ts(219)、usage-stats/service.ts(218)、finalization-service.ts(217)、character-asset-service.ts(215)、release-vector-smoke.ts(213)、model-execution-lease.ts(210)、draft-unit-migration.ts(198)、vector-migration-snapshot.ts(195)、import-inspection-store.ts(192)、generation-character-proposal-proof.ts(184)、usage-stats/state.ts(178)、knowledge-tidy.ts(178)、review-revision-context.ts(175)、manuscript-publisher.ts(175)、release-official-homepage-smoke.ts(172)、import-generation.ts(163)、portable-runtime-freeze.ts(158)、knowledge-rebuild.ts(156)、character-roster-author.ts(156)、portable-export-host.ts(149)、graph-generation.ts(149)、finalization-generation.ts(145)、portable-export-job.ts(138)、knowledge-word-search.ts(136)、graph-generation-source.ts(131)、agent-generation.ts(130)、project-storage-preflight.ts(128)、portable-project-assets.ts(120)、replaced-final-cleanup.ts(104)、legacy-roster-source.ts(102)、current-character-projection.ts(98)、prompt-file-normalization.ts(95)、usage-stats/samples.ts(94)、finalized-character-generation.ts(93)、usage-stats/events.ts(89)、unsaved-edits-store.ts(84)、writing-stats-ledger.ts(82)、finalized-character-generation-proof.ts(81)、portable-current-authority.ts(80)、project-data-locator.ts(75)、finalization-generation-source.ts(75)、transferred-character-continuity.ts(72)、update-startup.ts(70)、legacy-roster-generation.ts(69)、review-proof-tidy.ts(65)、project-sqlite-host.ts(59)、electron-updater-adapter.ts(58)、agent-generation-context.ts(55)、knowledge-base-loader.ts(52)、app-data-locator.ts(51)、ipc-slow-call-log.ts(50)、github-release-update-backend.ts(48)、import-generation-source.ts(46)、legacy-roster-generation-proof.ts(45)、avatar-image.ts(44)、knowledge-fill.ts(38)、usage-stats/setup.ts(37)、knowledge-source-gate.ts(33)、single-instance-runtime.ts(32)、generation-knowledge-capture.ts(32)、import-source-identity-secret.ts(31)、official-homepage-navigation.ts(30)、legacy-roster-generation-context.ts(27)、update-runtime.ts(26)、project-sqlite-worker.ts(26)、embedding-response-error.ts(24)、chapter-retitle-service.ts(20)、physical-path.ts(19)、chapter-reopen-service.ts(17)、update-preferences-store.ts(15)、session-end-hold.ts(15)、worker-electron-stub.ts(13)、knowledge-base-failure.ts(13)、error-stack-frames.ts(11)、knowledge-base-migration-error.ts(10)、portable-export-worker.ts(9)

### electron/repositories（33 文件 / 12747 行）

import-run-repository.ts(2826)、summary-repository.ts(1108)、generation-run-repository.ts(1028)、review-cycle-repository.ts(816)、blueprint-repository.ts(808)、chapter-deletion-repository.ts(627)、character-roster-repository.ts(593)、finalization-repository.ts(573)、draft-repository.ts(564)、finalized-draft-import-repository.ts(448)、revision-repository.ts(341)、narrative-thread-repository.ts(293)、project-core-repository.ts(260)、recovery-candidate-repository.ts(235)、post-process-repository.ts(211)、import-global-facts-repository.ts(204)、character-continuity-repository.ts(194)、import-source-identity-repository.ts(190)、project-clear-repository.ts(173)、plot-tree-repository.ts(146)、character-repository.ts(142)、character-asset-repository.ts(141)、review-repository.ts(136)、generation-ledger-admission.ts(133)、replacement-impact-repository.ts(99)、llm-repository.ts(97)、generation-run-index.ts(89)、character-roster-schema.ts(71)、blueprint-suggestion-repository.ts(66)、draft-source-guard.ts(48)、consistency-exemption-repository.ts(42)、content-repository.ts(39)、draft-version.ts(6)

### electron/controllers（28 文件 / 6992 行）

db-controller.ts(1159)、project-controller.ts(1078)、cloud-backup-controller.ts(612)、import-controller.ts(587)、app-data-controller.ts(550)、kb-controller.ts(452)、llm-controller.ts(382)、fs-controller.ts(369)、generation-controller.ts(331)、project-archive-controller.ts(298)、chapter-lifecycle-controller.ts(192)、external-file-grant-controller.ts(169)、character-avatar-controller.ts(142)、window-controller.ts(106)、finalization-controller.ts(93)、usage-stats-controller.ts(85)、startup-controller.ts(77)、import-run-failure.ts(58)、update-controller.ts(55)、config-controller.ts(30)、model-provider-resource-controller.ts(29)、external-file-read-failure.ts(28)、official-homepage-controller.ts(24)、stage-notification-controller.ts(23)、project-path.ts(22)、user-survey-controller.ts(16)、writing-stats-controller.ts(14)、unsaved-edits-controller.ts(11)

### electron/llm（16 文件 / 2250 行）

anthropic-provider.ts(458)、openai-responses-provider.ts(421)、openai-provider.ts(413)、gemini-provider.ts(289)、provider-http-failure.ts(148)、generation-parameter-policy.ts(117)、provider.interface.ts(96)、transport-diagnostics.ts(95)、connection-advice.ts(47)、visible-stream.ts(45)、provider-context-length.ts(39)、llm-factory.ts(20)、openai-compatible-endpoint.ts(19)、gemini-endpoint.ts(15)、opencode-go.ts(14)、model-fetch.ts(14)
