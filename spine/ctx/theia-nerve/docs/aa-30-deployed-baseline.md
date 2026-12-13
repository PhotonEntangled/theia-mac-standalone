# AA-30 Phase 1 deployed baseline

Nerve `ae663e9918b0065f5051a91c18e59d0eba6e1d73` (`phase2-obsidian-memory`); Pi `d9ae2710c98b5e266b7a1e818d5f21c962fb15e3` (`main`). Both services active. Nerve `/health` and Pi `/healthz`: 200. Unauthenticated Nerve legacy board: 200 (auth disabled); unauthenticated Pi `/v1/tree`: 401. Nerve probes Pi `/healthz` and uses `/v1` REST; Pi exposes session and agent SSE. The generic session connector does not itself enforce the two tool-free quote contracts or provide an atomic Phase 1 attempt ledger. Pi unchanged; no checkpoints or approvals added. SOUL: 1835 bytes.

Git blob IDs below identify the source inspected, not test coverage claims. Explicit matching test names are listed where present; `none` means no same-stem test.

```text

80e9b3472a57e067ae8f084ab5ad1d8488594df5 server/lib/aletheia-jev.ts
same-stem test: server/lib/aletheia-jev.test.ts
export type JevConfidenceBand
export interface JevResult
export interface JevScoreFactor
export interface JevScoreValue
export interface JevCallOptions
export interface JevGuardResult
export interface JevLastRoutingTelemetry
export const DEFAULT_JEV_MODEL
export const JEV_ALLOWED_FILE_ROOTS
export function getJevModel
export function getJevLastRouting
export function recordJevRoutingTelemetry
export function classifyConfidenceBand
export function clamp01
export async function jevBool
export async function jevChoice
export function computeWeightedJevScore
export async function jevScore
export async function jevGuardToolCall
export function resolveAllowedJevFilePath
export type JevReadFileSpec
export interface JevReadFileOutcome
export async function jevReadFile

f497327b1773e47089ac87aec7e9a16252dbab85 server/lib/aletheia-security.ts
same-stem test: server/lib/aletheia-security.test.ts
export type SecurityLevel
export const SECURITY_LEVELS
export const L4_OUTPUT_CAP_BYTES
export const L5_READ_OUTPUT_CAP_BYTES
export interface SecurityModeState
export class ToolDisabledL5Error
export function getSecurityModeFilePath
export function getSecurityDevLogPath
export function isValidSecurityLevel
export function normalizeSecurityLevel
export function resetSecurityModeCacheForTests
export function getSecurityLevel
export function isShellEnabled
export function getSecurityStatus
export function setSecurityLevel
export function filterToolsForSecurityLevel
export function capOutputBytes
export type L4ValidationResult
export function validateL4PinnedCommand
export async function appendSecurityAuditAsync

c8e18246f04cffce132d483c807b92cd07f6886e server/lib/aletheia-fault-tolerance.ts
same-stem test: server/lib/aletheia-fault-tolerance.test.ts
export const DEFAULT_SPEND_BUDGET_PATH
export const DEFAULT_DLQ_PATH
export const DEFAULT_DAILY_CAP_USD
export const DEFAULT_PER_RUN_CAP_USD
export interface SpendLedgerEntry
export interface SpendBudgetStoreFile
export interface SpendBudgetStatus
export class BudgetCapExceededError
export function getSpendBudgetStatus
export function updateSpendBudgetCaps
export function checkSpendBudget
export function recordSpendUsd
export type DlqItemStatus
export interface DeadLetterItem
export interface IdempotentStepRecord
export function getIdempotentStepOutcome
export function saveIdempotentStepOutcome
export async function executeIdempotentStep
export function recordDeadLetter
export function listDeadLetters
export function getDeadLetterCount
export function dismissDeadLetter
export function markDeadLetterRetrying
export interface NtfySendParams
export interface NtfySendResult
export function getNtfyUrl
export function isNtfyConfigured
export async function sendNtfyNotification
export function fireStopBriefingNtfy

f6bb0e3f6dbdf42f8422787c7b89a3c1dfc4eeb0 server/lib/aletheia-envelopes.ts
same-stem test: server/lib/aletheia-envelopes.test.ts
export const DEFAULT_STOP_BRIEFINGS_PATH
export const ALLOWED_ENVELOPE_STATUSES
export type WorkerEnvelopeStatus
export const ALLOWED_VISUAL_ARTIFACT_KINDS
export type WorkerVisualArtifactKind
export interface WorkerEnvelopeArtifact
export interface WorkerEnvelopeReceipts
export interface WorkerEnvelopeFinding
export interface WorkerEnvelopeRisk
export interface WorkerEnvelopeDecisionOption
export interface WorkerEnvelopeDecision
export interface WorkerEnvelopeVisualArtifact
export interface WorkerEnvelope
export interface EnvelopeViolation
export interface ValidateWorkerEnvelopeOptions
export type ValidateWorkerEnvelopeResult
export type BriefingLifecycleState
export type BriefingDecisionAction
export interface BriefingDecisionRecord
export interface StopBriefingRecord
export interface StopBriefingsStoreFile
export const DEFAULT_ALLOWED_ARTIFACT_ROOTS
export const WORKER_ENVELOPE_REPORT_SPEC
export function extractEnvelopeCandidate
export function validateWorkerEnvelope
export function buildGateRepairPrompt
export interface GateRepairLoopParams
export interface GateRepairLoopResult
export async function runGateRepairLoop
export function listStopBriefings
export function getPendingBriefingsCount
export function getStopBriefing
export interface CreateStopBriefingMeta
export function createStopBriefing
export interface DecideStopBriefingInput
export function decideStopBriefing
export function deleteStopBriefing

6114081a65c6dfc9572728959fdb548b588695a5 server/lib/aletheia-worker-fs.ts
same-stem test: none
export const DEFAULT_WORKER_FS_ROOTS
export const SCOPED_WORKER_FS_TOOLS
export class WorkerFsJailError
export interface WorkerFsJailOptions
export function resolveScopedWorkerPath
export function sanitizeWorkspaceSlug
export function buildTaskWorkspaceDirs

ae50aaf9669e6118fb3bb585bf8e3ec435f5ea6c server/lib/aletheia-compaction.ts
same-stem test: server/lib/aletheia-compaction.test.ts
export type CompactionStage
export interface CompactionThresholds
export interface ContextGaugeState
export interface CompactableMessage
export interface CompactionExecutionResult
export interface BootReceiptFile
export interface BootSnapshotReceipt
export const DEFAULT_TALK_CONTEXT_CEILING
export const DEFAULT_SOFT_PCT
export const DEFAULT_WARNING_PCT
export const DEFAULT_FORCED_PCT
export const NOTE_TO_SELF_MIN_CHARS
export const NOTE_TO_SELF_MAX_CHARS
export const COMPACTION_PROMPT_PATH
export function getCompactionThresholds
export function estimateMessageTokens
export function computeContextGauge
export function computeSessionContextGauge
export function resetCompactionNoticeState
export function consumeCompactionStagePrompt
export function isToolAllowedInStage
export function validateNoteToSelf
export async function loadCompactionPrompt
export function buildDeterministicFallbackSummary
export function appendJsonlEvent
export async function executeSessionCompaction
export function generateBootSnapshotReceipt
export function getCachedBootSnapshotReceipt

2c49df39112f782d53f40a41a3055d2a8808e46f server/lib/aletheia-kanban-deps.ts
same-stem test: none
export const DEPENDENCY_SATISFIED_STATUSES
export interface TeamPodStageDef
export interface StageDependencySpecInput
export interface ResolvedStageDependencyPlan
export interface DependencyCheckResult
export function isTaskDependencySatisfied
export function checkTaskDependencies
export function resolvePodStageDependencies
export function findReadyDownstreamTasks
export function findAffectedDownstreamTasks
export function buildUpstreamContextBlock
export async function advanceReadyDependentTasks
export async function blockDownstreamTasksOnUpstreamError

de9d9e2e89bfe739894431e8572ae173191ff676 server/lib/aletheia-writer-lease.ts
same-stem test: none
export const MAX_CONCURRENT_WRITE_ENABLED_CHILDREN
export const DEFAULT_WRITER_LEASE_TTL_MS
export const WRITE_ENABLED_TASK_TYPES
export const READ_ONLY_TASK_TYPES
export function isWriteEnabledTaskType
export interface WriterLeaseRecord
export interface WriterLeaseConflict
export type AcquireWriterLeaseResult
export class WriterLeaseConflictError
export function getWriterLeaseDir
export function normalizeLeaseCwd
export function acquireWriterLease
export function releaseWriterLease
export function listWriterLeases

be9b5f97d116464ffcee38595d221f64c9102d08 server/lib/aletheia-loop-detector.ts
same-stem test: none
export type LoopDetectorSignal
export type LoopDetectorRung
export interface LoopStepRecord
export interface LoopDetectorEvaluation
export interface LoopDetectorOptions
export function normalizeErrorSignature
export function logLoopDetectorEscalated
export class LoopDetector

ffb4a7e4c552608d4631090c8298fc6bc4810890 server/lib/aletheia-masking.ts
same-stem test: server/lib/aletheia-masking.test.ts
export const DEFAULT_MASK_ARCHIVE_DIR
export const DEFAULT_KEEP_RECENT_TOOL_TURNS
export const DEFAULT_MAX_OUTPUT_CHARS
export interface MaskingOptions
export interface MaskedObservationEntry
export interface ObservationMaskingResult
export function maskOldToolObservations
export function restoreMaskedObservation
export function stabilizeToolDefinitions
export function computeStaticToolPrefixHash
export function logObservationMaskingEvent
export function formatSavedBytes

944194ae287da343abf3a5ac40dc5a82839db7c7 server/lib/aletheia-gateway.ts
same-stem test: none
export const BANNED_GROK_PATTERNS
export function isGrokBanned
export function assertNoGrok
export type ChatMode
export const VOICE_REPLY_DEADLINE_MS
export type TalkProgress
export interface AletheiaModelDescriptor
export function getTalkModel
export function getValueModel
export function getDeepModel
export function getWorkerModel
export const DEFAULT_TALK_MODEL
export const DEFAULT_VALUE_MODEL
export const DEFAULT_DEEP_MODEL
export const DEFAULT_COORDINATOR_MODEL
export const DEFAULT_WORKER_MODEL
export const FAST_ALT_TALK_MODEL
export function getAllowedModels
export const ALETHEIA_MODELS
export const DPI_BASE_URL
export const DEBBY_VOICE_URL
export const ALETHEIA_PROMPTS_DIR
export const ALETHEIA_TEAMS_DIR
export const ALETHEIA_SKILLS_DIR
export const ALETHEIA_WORKTREES_DIR
export const ALETHEIA_MODE
export type TheiaUiAction
export interface AletheiaMessage
export type ToolLifecycleEvent
export interface PersistedExecutionToolTrace
export interface PersistedExecutionTrace
export interface AletheiaSessionRecord
export interface AletheiaUsageRecord
export function getAletheiaStartedAt
export function getAletheiaUsage
export function initAletheiaBootSnapshot
export function getAletheiaBootReceipt
export function getSessionContextGauge
export async function compactAletheiaSession
export function getAletheiaRouterStatus
export function broadcastReaderDirective
export async function resumeDurablePiSession
export async function probeDurablePi
export interface TalkAttachment
export function redactSensitiveText
export function formatSanitizedArgsPreview
export function formatSanitizedOutputPreview
export function extractReasoningDelta
export class InlineThinkStreamParser
export async function callOpenRouterStream
export async function compileMetaPromptForTask
export function stripTheiaActionBlocks
export function stripMarkdownForSpokenTts
export function extractUiActions
export function buildWorkerFilesystemInstructions
export async function launchQueuedKanbanTask
export async function dispatchCompiledTasksToKanban
export function getOrCreateSession
export function getMainSessionSeedHint
export function clearOrDeleteSession
export function listAletheiaSessions
export function truncateSessionMessages
export async function runDirectTalkTurn
export async function spawnAndRunWorkerSubagent
export async function handleAletheiaRpc
export async function invokeAletheiaTool
export function handleAletheiaWsConnection

c0fa9332507b3052b299b8cda0d2aea2dd1a5113 server/lib/aletheia-harness.ts
same-stem test: server/lib/aletheia-harness.test.ts
export type ResolvedTier
export type JevRouteChoice
export interface EscalationDecision
export interface DeepLintFinding
export interface DeepLintReport
export type HarnessStatusEventKind
export interface HarnessStatusEvent
export interface TheiaDevLogRecord
export const THEIA_DEV_LOG_PATH
export function friendlyModelName
export function formatTierBadge
export function isGlmFlashModel
export function resolveMaxTokensForTier
export function buildSafeReasoningParam
export function classifyTalkEscalation
export async function classifyTalkEscalationWithJev
export const OTR_DEEP_COMPACT_RUBRIC
export const OTR_PASS2_REVIEW_SYSTEM
export function quoteInWindow
export function lintDeepResponse
export function stripStreamingControlBlocks
export type MicroAliasKey
export const MICRO_ALIAS_EXPANSIONS
export interface MicroAliasExpansionResult
export function expandStandaloneMicroAlias
export function appendTheiaDevLog

ce8d17849c9d3da0b9e2eca8a1a6b8a58e67b5b0 server/lib/aletheia-tools.ts
same-stem test: none
export type WorkerTaskType
export const WORKER_TASK_TYPES
export interface OpenRouterToolDefinition
export interface ResearcherConsultResult
export interface ToolExecutionContext
export interface ToolExecutionOutcome
export const THEIA_OPENROUTER_TOOLS
export function getAdvertisedTheiaTools
export function selectWorkerModelForTaskType
export async function classifyWorkerTaskWithJev
export function checkServerCommandSafety
export async function executeTheiaTool

dc08975b3323a7475607af963710f17a6cf6d35f server/lib/aletheia-openai-proxy.ts
same-stem test: none
export const DEFAULT_PROXY_TALK_MODEL
export const DEFAULT_PROXY_VALUE_MODEL
export const DEFAULT_PROXY_DEEP_MODEL
export const DEFAULT_PROXY_VISION_MODEL
export const MIN_PROXY_MAX_TOKENS
export class VetoBannedProviderError
export interface PromotedModelDescriptor
export interface ResolvedProxyModel
export function hasMultimodalContent
export function inferTierForModelId
export function resolveProxyModel
export function getPromotedProxyModels
export function sanitizeProxyReasoning
export function buildUpstreamChatPayload
export function extractToolCallNamesFromResponse

f709f06fae817a6f877ef489adf64a731d043bff server/lib/openrouter-pricing.ts
same-stem test: none
export const BANNED_MODEL_PATTERNS
export function isModelBanned
export function assertModelAllowed
export function readEnvFileKey
export function resolveEnvVar
export function getOpenRouterApiKey
export function getOpenRouterBaseUrl
export function getMaskedOpenRouterKey
export interface ModelPricing
export async function refreshOpenRouterPricing
export function getModelPricing
export interface RealTokenUsage
export function computeRealUsageCost

edf9ee39cef91ed4cc3be01362d50399bdf254bb server/routes/aletheia-api.ts
same-stem test: none
export interface VaultNoteSummary

68dbfb8518ff0f4c8ca3bc96012d8fd5cdd35689 server/routes/aletheia-proxy.ts
same-stem test: server/routes/aletheia-proxy.test.ts

1f62fc9bc797cdd453a17b72c2264dd92f8ce6a3 server/routes/kanban.ts
same-stem test: server/routes/kanban.test.ts
export async function cleanupKanbanPollers

848f5423cb92b102164ed7d828b03308edf46525 apps/dpi-backend/src/main.ts

338eee662e25d53a3ce6ca0fb4fa525c754d53e6 apps/dpi-backend/src/routes.ts
export function v1

1fd23216f1cf6fc51134d09d252e2f1cea989acf apps/dpi-backend/src/streams.ts
export interface Sse
export function openSse
export function coalesce
export function parseDocs
export function diffActivity
export function deviceStream
export async function sessionStream
export async function agentStream

d6d765c2469d63ba804dd10332679a7c7a60868b apps/dpi-backend/src/store.ts
export const DURABLE_VERSION
export const WRITE_TOOLS
export type SessionRow
export interface StoreOptions
export const AGENT_DOC_KINDS
export const DEVICE_DOC_KINDS
export function lockFile
export class Store

5a0e7fc01bb89ca852d13521bb3bee2fc26c4939 apps/dpi-backend/src/jobs.ts
export const JobRuns
export const JOB_DEFS
export const jobDef
export function resolveJobInput
export interface JobsDeps
export function createJobs
export type Jobs

5cedd2e4266064b8dfbee2d57ef0a67c831efe92 apps/dpi-backend/src/jev.ts
export type JevQuestion
export type JevAnswer
export async function askJev

4ec88461f37b8595cabc8d158503bb716e869b44 apps/dpi-sdk/src/client.ts
export interface RequestOptions
export class DpiClient
export class SessionHandle
export class AgentHandle
export type ConnectionState
export async function follow

a6499236762b2a6f7fd89c2488d41af7a146fb6b apps/dpi-sdk/src/sse.ts
export interface SseMessage
export function parseBlock

2d351957da7eb15a437da17d9fc799fa4119035b apps/dpi-backend/tests/recovery.test.ts

d08af177a93b5a116997f9a5d6ea04e2b7535628 apps/dpi-backend/tests/api.test.ts

f42a268d5052ae9256c4c9864248774d16a667a4 apps/dpi-backend/tests/streams.test.ts
```

## Phase 1 acceptance and limits

- Durable Pi TypeScript check and node test suite: **12/12 passed**. No Pi code or runtime configuration changed; the existing authenticated REST/SSE connector stays in place. Phase 1 owns a tool-free two-call quote workflow in Nerve; no Phase 2 approval checkpoint, reconnection job or schedule.
- The synthetic live pilot ran DeepSeek extraction and independent GLM verification. A separate PDF reader recovered **NZD 500.00 subtotal, NZD 75.00 GST, NZD 575.00 total**. Human-acceptance API semantics mark Verified, no send. The successful isolated cohort had 1 accepted draft, 0 blocked and USD 0.0000753687 provider billed; both reported cache counters were measured zero. A prior prompt revision bailed out and cost USD 0.000078296 on the same synthetic job (combined testing spend USD 0.0001536647; no pilot savings or customer demand established). Fixture tests include failed attempts in the same cohort's metric. No manual-prep baseline or paid pilot commitment was measured.
- Legacy workspace routes previously let the upstream workspace test write `# Fail Soul` into the deployed prompt. Workspace tests now stub the actual route roots and cannot write outside canonical temp fixtures; the full run used an additional OS read-only boundary. Live SOUL and the backup were restored with the authorized wording, 1835 bytes, equal SHA-256 `769526901ad7ba80fa1f2665e839c769b6af5c592fede9911996f4e5574712c0`. This is a reconstruction, not the pre-test hash `4287860bb324db41ccfb2eb8125215e4e329d0f44f5703484024d0330cc546c6`.
- The pre-change full Nerve suite already had broad legacy failures (gateway, themes, workspace, App, voice, etc.) and hung after progress. The protected rerun completed with 2894 passed / 192 failed. The remaining cross-application failures are not scoped to the quote changes. Phase 1 does not introduce customer integrations, a commercial price book, raw vault access, or a worker shell.
