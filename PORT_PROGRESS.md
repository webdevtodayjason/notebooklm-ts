# NotebookLM TypeScript Port Progress

Last updated: 2026-03-03 (America/Chicago)

## Goal
Port `notebooklm-py` to a Node/TypeScript SDK in incremental, resumable checkpoints.

## Directory
`/Users/sem/code/notebook LM port/notebooklm-ts-port`

## Done
- Initialized TypeScript package (`package.json`, `tsconfig.json`).
- Added base error hierarchy in `src/errors.ts`.
- Added path and URL helper utilities:
  - `src/paths.ts`
  - `src/url-utils.ts`
- Ported core RPC protocol primitives:
  - `src/rpc/types.ts`
  - `src/rpc/encoder.ts`
  - `src/rpc/decoder.ts`
- Ported auth foundation:
  - cookie extraction from Playwright storage state
  - `NOTEBOOKLM_AUTH_JSON` and default storage path loading
  - CSRF/session token extraction from NotebookLM HTML
  - `AuthTokens` with `fromStorage(...)`
- Ported client transport scaffold in `src/core.ts`:
  - batchexecute URL construction
  - RPC call flow, decode pipeline, HTTP error mapping
  - one-shot auth refresh retry path
- Ported first API namespace: `NotebooksAPI` in `src/api/notebooks.ts`
  - `list`, `create`, `get`, `delete`, `rename`, `getSummary`, `getDescription`, `removeFromRecent`, `getRaw`
- Ported second API namespace: `SourcesAPI` in `src/api/sources.ts`
  - `list`, `get`, `waitUntilReady`, `waitForSources`
  - `addUrl` (with YouTube detection), `addText`, `addDrive`
  - `addFile` with resumable upload (`register -> start upload -> stream/finalize`)
  - `delete`, `rename`, `refresh`, `checkFreshness`, `getGuide`, `getFulltext`
- Ported third API namespace: `ChatAPI` in `src/api/chat.ts`
  - `ask` (query endpoint flow + response parsing)
  - citation/reference extraction (`ChatReference`)
  - `getConversationTurns`, `getConversationId`, `getHistory`
  - `configure`, `setMode`, `getCachedTurns`, `clearCache`
- Ported fourth API namespace (artifacts core lifecycle): `ArtifactsAPI` in `src/api/artifacts.ts`
  - list/get: `list`, `get`, `listAudio`, `listVideo`, `listReports`, `listQuizzes`, `listFlashcards`, `listInfographics`, `listSlideDecks`, `listDataTables`
  - generation: `generateAudio`, `generateVideo`, `generateReport`, `generateStudyGuide`, `generateQuiz`, `generateFlashcards`, `generateInfographic`, `generateSlideDeck`, `generateDataTable`, `reviseSlide`
  - task lifecycle: `pollStatus`, `waitForCompletion`
  - management: `delete`, `rename`
- Completed remaining artifacts operations:
  - downloads: `downloadAudio`, `downloadVideo`, `downloadInfographic`, `downloadSlideDeck`, `downloadReport`, `downloadDataTable`, `downloadQuiz`, `downloadFlashcards`
  - exports: `exportReport`, `exportDataTable`, `exportArtifact`
  - suggestions: `suggestReports`
  - interactive artifact parsing and markdown/json/html formatting for quizzes/flashcards
  - CSV parsing/serialization path for data tables
- Completed mind map parity in artifacts:
  - list integration: mind maps from Notes API are merged into `artifacts.list(...)` and exposed via `listMindMaps(...)`
  - generation: `generateMindMap(...)` now calls `yyryJe` and persists output via Notes API
  - download: `downloadMindMap(...)` now exports JSON from notes-backed mind maps
- Ported fifth API namespace: `NotesAPI` in `src/api/notes.ts`
  - `list`, `get`, `create`, `update`, `delete`
  - mind map helpers: `listMindMaps`, `deleteMindMap`
- Ported sixth API namespace: `ResearchAPI` in `src/api/research.ts`
  - `start`, `poll`, `importSources`
- Ported seventh API namespace: `SettingsAPI` in `src/api/settings.ts`
  - `setOutputLanguage`, `getOutputLanguage`
- Ported eighth API namespace: `SharingAPI` in `src/api/sharing.ts`
  - `getStatus`, `setPublic`, `setViewLevel`, `addUser`, `updateUser`, `removeUser`
- Expanded shared types/errors for sources:
  - `Source`, `SourceFulltext`, `SourceStatus` in `src/types.ts`
  - `SourceAddError`, `SourceNotFoundError`, `SourceProcessingError`, `SourceTimeoutError` in `src/errors.ts`
- Wired `sources` namespace into `NotebookLMClient`.
- Expanded shared types for chat:
  - `AskResult`, `ConversationTurn`, `ChatReference`, `ChatMode` in `src/types.ts`
- Expanded shared types/enums for artifacts:
  - `ArtifactType`, `Artifact`, `GenerationStatus`, `ReportSuggestion` in `src/types.ts`
  - artifact/generation enums in `src/rpc/types.ts` (`ArtifactTypeCode`, `ArtifactStatus`, generation option enums)
- Expanded shared types/enums for notes/research/sharing:
  - `Note`, `MindMapGenerationResult`, research result/source types, sharing status/user types in `src/types.ts`
  - sharing/drive enums in `src/rpc/types.ts` (`ShareAccess`, `SharePermission`, `ShareViewLevel`, `DriveMimeType`)
- Expanded shared errors for artifacts:
  - `ArtifactError`, `ArtifactNotFoundError`, `ArtifactNotReadyError`, `ArtifactParseError`, `ArtifactDownloadError`
- Expanded core infrastructure for chat:
  - request ID generation
  - conversation cache storage + helpers
  - source ID extraction helper for `ask(...)` defaults
- Wired `chat` namespace into `NotebookLMClient`.
- Wired `artifacts` namespace into `NotebookLMClient`.
- Wired `notes`, `research`, `settings`, and `sharing` namespaces into `NotebookLMClient`.
- Added top-level exports in `src/index.ts`.
- Added runnable smoke script:
  - `src/scripts/smoke.ts`
  - npm script: `npm run smoke`
  - flow: create/use notebook -> add text source -> generate report -> wait -> download -> optional cleanup
- Added parser-focused unit tests:
  - `src/tests/parser.test.ts`
  - npm script: `npm test` (build + Node test runner)
  - coverage focus: note parsing, mind map parsing/mapping, artifact variant parsing, report suggestion parsing, share status parsing
- Validation completed:
  - `npm run typecheck` passed
  - `npm run build` passed
  - `npm test` passed (6 tests)

## Remaining (High Priority)
- Expand type coverage beyond notebook-focused subset.
- Add automated tests (unit + cassette-style integration).
- Run `npm run smoke` against live credentials and collect a real execution log.

## Remaining (Medium Priority)
- Add richer logging and optional debug hooks.
- Add CLI wrapper for Node workflows.
- Add README with usage parity examples.

## Roadblocks / Risks
- Upstream is an undocumented Google API; payload structure can change without notice.
- Some endpoints use deeply nested positional arrays with weak schema guarantees.
- `ChatAPI` and artifact parsing rely on brittle response shapes and require careful fixture coverage.
- File upload/download flows need robust cookie/domain handling and streaming behavior parity.

## Suggested Next Checkpoint
1. Run `npm run smoke` with real auth/session to validate end-to-end behavior in a live account.
2. Capture fixture responses for notes/mind-map, research, and sharing payloads to harden parsers.
3. Expand parser tests to artifact download/export payload edge cases.
