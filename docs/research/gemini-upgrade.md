# Gemini upgrade assessment

Research date: **2026-11-14**. Scope: Cadence and Ecliptic; documentation only.

Use `gemini-4-hydrogen` as the proposed default for media understanding and edit planning, with `gemini-4-carbon` evaluated for difficult planning and `gemini-3.5-flash-lite` for inexpensive drafts. Move Cadence to the current `@google/genai` Interactions client and remove its explicit-cache dependency. Ecliptic already uses Interactions; update its model and model-specific tuning, then harden response and file lifecycle handling. Preserve DSP measurement, timeline semantics, EditPlan formats and FFmpeg rendering.

This is an implementation recommendation, not a successful model evaluation. Public Google documentation and published SDK artifacts were fetched; no authenticated model listing, inference, uploads, deletion, or rendering was performed. Account availability, quality, latency and actual cost remain unmeasured.

## Inventory and findings

Repository links identify the source snapshot audited here; line numbers will move during implementation.

| Surface | Current behavior and migration consequence |
| --- | --- |
| [Cadence dependency](../../plugins/cadence/server/package.json#L24), [lockfile](../../plugins/cadence/server/package-lock.json#L501) | Declares `@google/genai ^1.49.0`, resolves **1.50.0**. This is already the new package name, but an old major. Current npm `latest` and official release independently report **3.3.0**, released November 12. |
| [Cadence session](../../plugins/cadence/server/src/session.ts#L23) | Defaults to `gemini-3-flash-preview`; creates explicit cache containing media and instruction, then uses `models.generateContent`. **Blocking:** when cache creation fails, the fallback sends only conversation text, omitting both media and system instruction ([creation](../../plugins/cadence/server/src/session.ts#L86), [request](../../plugins/cadence/server/src/session.ts#L203)). Gemini 4 and Interactions do not support this cache API. |
| [Cadence history and response](../../plugins/cadence/server/src/session.ts#L195) | Serializes turns, keeps only answer text, collects thought-flagged parts and `usageMetadata`; no finish/status validation before history mutation. Interactions needs steps, status, signatures and new usage fields. Persistence records history length, not resumable conversation ([persistence](../../plugins/cadence/server/src/session.ts#L261)). |
| [Cadence files](../../plugins/cadence/server/src/files.ts#L101) | File identity is path/size/mtime, remote ACTIVE recheck, full-file buffer+Blob upload, unbounded PROCESSING loop, only FAILED rejected. Metadata uses non-null assertions. Preserve reuse but require ACTIVE and complete metadata, deadline, classified errors and expiry recovery. |
| [Cadence file tools](../../plugins/cadence/server/src/files.ts#L165) | SDK pager already handles listing; delete evicts local cache. Orphan purge considers every file absent from this machine's cache an orphan: project-wide files may belong to another workflow. Preserve preview and introduce ownership boundaries before deletion. |
| [Cadence reasoning](../../plugins/cadence/server/src/sensors/reason.ts#L64) | Three schemas use SDK `Type` uppercase values; normalize to standard lowercase JSON Schema for Interactions. Results go directly through JSON.parse and timestamp conversion to artifacts/timeline. Validate shape, finite ranges, beat membership and source bounds before mutation. |
| [Cadence sampling](../../plugins/cadence/server/src/sensors/reason.ts#L143) | `fps=5` appears only in prompt prose; no transport sampling parameter is set. Default video processing is 1 FPS, so millisecond impact precision is not established by the current request. |
| [Cadence MCP contract](../../plugins/cadence/server/index.ts#L53), [skill](../../plugins/cadence/skills/make-montage/SKILL.md#L30) | Tool descriptions/status and skill promise an explicit cached conversation and cache deletion. Update lifecycle wording, keep compact tool responses, expose actual session mode and usage. |
| [Cadence distribution](../../plugins/cadence/.mcp.json#L4), [package scripts](../../plugins/cadence/server/package.json#L15) | Installed plugin launches tracked `dist/index.js`, not TypeScript. Future implementation must rebuild/review the bundle; source-only changes will not upgrade installed execution. |
| [Ecliptic generation](../../plugins/ecliptic/scripts/gemini-edit-plan.sh#L30) | Already calls `/v1beta/interactions`, default `gemini-3.6-flash`, typed video/audio, `store:false`, JSON `response_format`, optional resolution/thinking. This needs no generateContent-to-Interactions rewrite. |
| [Ecliptic response](../../plugins/ecliptic/scripts/gemini-edit-plan.sh#L369) | Extracts last `model_output` text without requiring completed status; valid JSON alone is accepted. `curl -s` lacks HTTP failure classification. With `set -e`, a transport failure exits before file metadata/cleanup, contradicting the adjacent lifecycle comment. Partial upload/processing failures also bypass cleanup. |
| [Ecliptic files](../../plugins/ecliptic/scripts/gemini-edit-plan.sh#L149), [listing](../../plugins/ecliptic/scripts/list-gemini-files.sh#L24), [cleanup](../../plugins/ecliptic/scripts/cleanup-gemini-files.sh#L32) | Resumable REST upload, 60×3-second readiness polling, keep by default, reuse by URI without readiness recheck; list paginates. Add bounded I/O and response checks throughout; deletion warnings currently still end with “Cleanup complete” and success. |
| [Ecliptic skill](../../plugins/ecliptic/skills/beat-sync-video-editing/SKILL.md#L68), [agent](../../plugins/ecliptic/agents/video-editor.md#L51), [command](../../plugins/ecliptic/commands/generate-edit.md#L11) | Retain reuse/cleanup and delegation interface; revise model examples, thinking guidance and retry classification. Agent's `minimal` draft advice is invalid for Hydrogen. Command needs no Gemini request change. |
| [Ecliptic schema reference](../../plugins/ecliptic/skills/beat-sync-video-editing/references/edit-plan-schema.md#L5), [validator](../../plugins/ecliptic/scripts/validate-plan.sh#L16), [filter builder](../../plugins/ecliptic/scripts/build-filter.sh#L23) | Preserve MM:SS and seconds. Reference schema is stricter than generation schema; duration sum remains a local semantic check. Validator/filter accept numeric starts for compatibility. Keep this distinction explicit. FFmpeg reference needs no Gemini migration. |
| Other audited boundaries | Cadence audio/video sensors, Python beat detector, timeline, renderer and bootstrap do not call Gemini; preserve deterministic measurement and render behavior. Plugin manifests, marketplace and key injection require no schema change unless a model/session setting becomes user-configurable. Cadence server README is generic scaffold documentation and should be reconciled with actual plugin startup when updating workflow docs. |

## Verified recommendations

### Models and SDK

Google's [model catalog](https://aistudio.google.com/docs/models) and [lifecycle table](https://aistudio.google.com/docs/deprecations) independently corroborate Hydrogen and Carbon. The lifecycle table lists **no announced shutdown** for the repository's `gemini-3-flash-preview` or `gemini-3.6-flash`; do not label them already shut down. The table recommends 3.6 as the preview's replacement, while Hydrogen is this assessment's newer default recommendation. Deprecated 2.5 endpoints have model-specific routing/shutdown schedules; the installed skills' blanket “never use 2.5” warning is not a complete lifecycle description.

The [npm latest metadata](https://registry.npmjs.org/@google/genai/latest), [official 3.3.0 release](https://github.com/googleapis/js-genai/releases/tag/v3.3.0) and downloaded npm tarball agree on the upgrade candidate. In a later implementation, run `npm install @google/genai@latest` in `plugins/cadence/server`, letting npm write manifest and lockfile; review the resolved release then. Do not hand-edit dependency versions. The installed skill's `>=3.2.0` guidance is a baseline, not the latest verified release.

Hydrogen accepts text/image/audio/video/PDF, has a shared 1,048,576-token input/thinking/output budget, defaults to high thinking and supports low/medium/high/xhigh; it rejects minimal. Carbon defaults to medium and caps thinking at high. Remove sampling overrides if introduced; none exist in current plugin requests. Keep normal synchronous edit planning: background/long decode is unnecessary for these small JSON plans. Start with medium/high evaluation, choose the lowest level meeting measured quality. The [Hydrogen guide](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen) recommends omitting a low output cap or using 65,536; this differs from the installed migration reference's “at least 32,768.” Output cap includes thinking. These are ceilings, not predicted spend. See also [Carbon](https://aistudio.google.com/docs/whats-new-gemini-4-carbon).

### API surface, history and retention

Use explicit `{apiVersion:"v1beta"}` for the first implementation's existing video workflow, retaining Ecliptic's route and avoiding an unrelated route migration. [API versions](https://aistudio.google.com/docs/api-versions) documents SDK 3.x defaulting to v1 and both routes supporting core Interactions. Ecliptic's comment that v1's Content union excludes video should not be treated as a current verified constraint: the downloaded SDK 3.3.0 Content union includes VideoContent and the [v1 reference](https://aistudio.google.com/api-reference/interactions-api?api-version=v1) exposes video. Neither declarations nor docs prove an actual v1 video call works for this account. Validate v1 separately before changing route.

Cadence recommendation: **stateless Interactions (`store:false`) with local complete step history**, preserving the existing local conversation model without silently introducing stored interaction retention. Resend system instruction each turn. For multi-turn `input`, use a homogeneous step array: initial `{type:"user_input",content:[video,audio,text]}`, prior response steps unchanged, then `{type:"user_input",content:[{type:"text",text:message}]}`. The initial media prefix remains in this resent history; do not mix bare content objects with steps in one array. Preserve returned thought/tool signature steps unchanged. Advance history only after successful response and plan validation. Keep turn serialization and protect begin/end against in-flight turns. An alternative stored chain with `previous_interaction_id` is possible but changes retention and cleanup obligations and is not the default recommendation here.

The [Interactions overview](https://aistudio.google.com/docs/interactions-overview) documents default storage, paid retention of 55 days/free retention of 1 day, per-turn system/tools/generation config, and incompatibility of `store:false` with previous-interaction chaining/background execution. Ecliptic should keep `store:false`. Deleting uploaded files and deleting stored interactions are separate operations. [Thinking](https://aistudio.google.com/docs/thinking#stateless-mode) requires preserving signed steps in stateless history; summaries may be absent and are not full private reasoning.

[Caching documentation](https://aistudio.google.com/docs/caching) rules out explicit caches for Interactions and Gemini 4. Remove create/delete/cachedContent paths and their misleading fallback. Stable media/instruction prefixes can benefit from implicit caching, but neither session continuity nor a cache hit guarantees a discount. Record `usage.total_cached_tokens`, not a promise of savings.

### Exact request and response shapes

The following is an **illustrative contract**, not a tested request or a replacement for the existing domain schemas. It matches the fetched [OpenAPI schemas](https://aistudio.google.com/api-reference/interactions.openapi.json) (`CreateModelInteractionParams`, `VideoContent`, `AudioContent`, `TextResponseFormat`, `Usage`) and [video guide](https://aistudio.google.com/docs/video-understanding). Apply each plugin's full schema in `response_format.schema`.

```json
{
  "model": "gemini-4-hydrogen",
  "system_instruction": "Return the requested edit plan.",
  "input": [
    {
      "type": "video", "uri": "<uploaded-file-uri>", "mime_type": "video/mp4",
      "processing": {"type": "static", "fps": 5}, "resolution": "medium"
    },
    {"type": "audio", "uri": "<uploaded-file-uri>", "mime_type": "audio/mpeg"},
    {"type": "text", "text": "<user intent and deterministic beat grid>"}
  ],
  "store": false,
  "generation_config": {"thinking_level": "medium", "thinking_summaries": "auto"},
  "response_format": {
    "type": "text", "mime_type": "application/json",
    "schema": {
      "type": "object", "properties": {"clips": {"type": "array", "items": {"type": "object"}}},
      "required": ["clips"]
    }
  }
}
```

REST: `POST https://generativelanguage.googleapis.com/v1beta/interactions`, with `x-goog-api-key` and JSON content type. JS SDK: `new GoogleGenAI({apiKey,apiVersion:"v1beta"})`, then `await ai.interactions.create(request)`. SDK response helper is `interaction.output_text`; raw REST response uses `steps`, not `candidates`, `outputs`, or a guaranteed `output_text` property. Require `status === "completed"`, then combine the final consecutive `model_output` text content; reject empty, malformed or partial output before parsing and applying it. Illustrative response excerpt:

```json
{
  "id": "<interaction-id>", "status": "completed",
  "steps": [{"type": "model_output", "content": [{"type": "text", "text": "{\"clips\":[]}"}]}],
  "usage": {"total_input_tokens": 100, "total_output_tokens": 10, "total_thought_tokens": 20,
    "total_cached_tokens": 0, "total_tokens": 130}
}
```

Map Cadence prompt/response/thought/cache/total counts to those five usage fields; retain raw usage for audit and do not invent missing measurements as confirmed zeros. Preserve thought steps with their opaque signatures in history; optionally expose text summaries separately. Handle `failed`, `cancelled`, `incomplete`, `requires_action`, and `requires_continuation` explicitly; a text fragment does not mean completion. OpenAPI also lists deprecated `budget_exceeded`. Skill status lists contain `queued`, which the fetched schema does not enumerate: treat any unknown non-completed status as non-success.

Do **not** mechanically add a required `Api-Revision` header based on skill migration checklists. Google's [May breaking-change guide](https://aistudio.google.com/docs/interactions-breaking-changes-may-2026#raw-api-users) says the steps schema became the default May 26 and the header is ignored after June 8. Its absence is not a demonstrated present-day Ecliptic bug.

[Structured output](https://aistudio.google.com/docs/structured-output) accepts a response_format object or list, contrary to the skill migration table's array-only wording. Use the current object form already present in Ecliptic. JSON Schema is a subset: minLength/maxLength, minProperties/maxProperties, uniqueItems and contains-related constraints are not enforced. minItems/maxItems are supported, but complex schemas can fail. Validate domain semantics locally: JSON validity cannot ensure equal durations, actual beats, source bounds or correct clip selection.

### Media and Files lifecycle

Use Files uploads for reused/larger media, not inline base64 for whole videos. [Files](https://aistudio.google.com/docs/files) documents 2 GB per file, 20 GB per project and 48-hour storage, independent of interaction storage. [File input methods](https://aistudio.google.com/docs/file-input-methods) and [video](https://aistudio.google.com/docs/video-understanding) distinguish inline request size limits from file limits. Check model context/duration/resolution limits as well as bytes; 2 GB does not guarantee a file fits an inference request.

Files SDK methods remain `files.upload({file,config:{mimeType,displayName}})`, `files.get({name})`, paginated `files.list()` and `files.delete({name})`. REST upload still starts `/upload/v1beta/files` with resumable headers, finalizes bytes to returned upload URL, reads `.file.name`/`.file.uri`, and uses `/v1beta/files/<id>` for metadata/deletion. The upload response envelope differs from GET metadata. Keep resource name, content URI and display name distinct; URI alone is insufficient for reliable readiness checks/deletion ownership.

Require ACTIVE after polling, reject FAILED/unknown/missing metadata, bound every I/O operation and overall polling duration, respect expiration and only reupload after classified missing/expired-file evidence. An auth or transient GET failure must not trigger a duplicate upload. Register each successful upload immediately for cleanup or explicit reuse reporting, including failures during the second upload, processing, network request or parsing. Never delete files supplied for reuse unless ownership and deletion intent are explicit. Preserve the current keep-by-default policy.

Interactions MIME values differ from Cadence's existing mappings: MOV is `video/mov`, AVI `video/avi`, WMV `video/wmv`, M4A `audio/m4a`; MP3 allows `audio/mp3` and `audio/mpeg`. Matroska is absent from the supported video enum; remux only when compatible with the destination container. Ecliptic already maps these well; its lists omit supported FLV and audio/webm, so describe them as the script's supported subset. Do not mechanically reuse generic OS MIME guesses. See the [OpenAPI](https://aistudio.google.com/api-reference/interactions.openapi.json), [audio](https://aistudio.google.com/docs/audio) and [video](https://aistudio.google.com/docs/video-understanding) guides.

Wire Cadence's fps to `video.processing:{type:"static",fps:...}` rather than prose. Higher fps/resolution raises token use; default 1 FPS cannot establish frame-accurate impact timestamps. Keep deterministic beat measurement and validate anchors against frame evidence. Agentic video inspection is optional future evaluation, not necessary for this upgrade.

At network boundaries distinguish HTTP failure, API error payload, terminal interaction failure and invalid domain output. [Troubleshooting](https://aistudio.google.com/docs/troubleshooting#retry-strategy) supports bounded exponential backoff with jitter for transient 408/429/5xx errors; stop for invalid requests/auth/permission/billing errors. Respect server retry advice, cap total elapsed time and avoid nested caller/SDK retries. A timeout after sending inference has an ambiguous server outcome; retry can incur additional spend. Ecliptic must surface curl exit status and HTTP status while retaining lifecycle cleanup. SDK error handling should use actual release error types/status, not assume every Interactions error is the generateContent `ApiError` class.

### CLI, Omni and Live

The [official gemini-api CLI release](https://github.com/google-gemini/gemini-api-cli/releases/tag/v0.4.6) is **0.4.6**, corroborating the installed CLI skill's warning about older video presets. [CLI docs](https://aistudio.google.com/docs/cli) support `files upload --wait`, `analyze -i`, `--dry-run`, and resource commands. It is distinct from the interactive `@google/gemini-cli`. Do not add a CLI runtime dependency to Cadence. Ecliptic can retain curl/jq; CLI replacement is an optional separate change with stdout, exit-code, pagination and cleanup contract tests. If prototyping later, use explicit model, `store:false`, nonstreaming JSON and status checks; an exit code alone may not indicate completed inference. No CLI inference was run for this report.

[Omni](https://aistudio.google.com/docs/omni) generates/edits video; [Live](https://aistudio.google.com/docs/live) provides real-time streaming sessions. Neither replaces this workflow's offline understanding → deterministic edit plan → FFmpeg execution. They introduce different outputs, costs and lifecycle. Keep both out of the upgrade; assess separately only for generated footage or interactive live editing requirements.

## Per-file implementation checklist and order

1. **Capture contracts and add boundary fixtures.** `server/test/session.test.ts`: preserve turn serialization and recovery after rejected calls; replace cache expectations with media/instruction presence and full signed-step history. Add tests for non-completed/empty/error responses, validation before artifact/history/timeline mutation and begin/end races. Add Files fixtures for expired/failed/unknown states, deadlines and auth-vs-missing behavior. Add Ecliptic fake curl/jq fixtures for request shape, HTTP/transport/partial-upload failures, reuse, pagination and deletion failure exits. No paid calls are needed for these tests.
2. **Upgrade Cadence package through npm and implement session transport.** `server/package.json`, lockfile; `src/files.ts` (typed client/version, MIME, bounded lifecycle), `src/session.ts` (remove caches, media/instruction prefix, stateless signed history, response/status/usage normalization). Keep tool return fields compatible where possible; document any changed status semantics. Do not silently turn a failed API request into an empty plan.
3. **Validate before applying plans.** `src/sensors/reason.ts`: lowercase schema types, typed responses, actual sampling, strict runtime validation of moments/segments/clips, then existing timestamp conversions and timeline operations. `server/index.ts`: update tool descriptions/cache status, file ownership/preview semantics and schema wording. Keep DSP and FFmpeg unchanged; adjust timeline code only if domain validation exposes a necessary issue.
4. **Update Ecliptic in place.** `scripts/gemini-edit-plan.sh`: Hydrogen default, model-aware thinking validation (`minimal` excluded for Hydrogen, optional xhigh only where verified), complete-status gate, robust final text extraction, meaningful HTTP errors, deadline and failure-safe owned-upload reporting/cleanup. `list-gemini-files.sh`: bounded status/JSON checks and pagination token handling. `cleanup-gemini-files.sh`: validate resource names, distinguish already expired files, return nonzero for real deletion failures. `validate-plan.sh`: preserve semantic validation and make accepted compatibility forms explicit; `build-filter.sh` stays unchanged unless a deliberate plan contract change is approved.
5. **Update orchestration docs together.** Cadence `skills/make-montage/SKILL.md`, `README.md`, `server/README.md`: explain implicit cache, local history, expiry, cleanup and actual sampling. Ecliptic `skills/beat-sync-video-editing/SKILL.md`, schema reference and `agents/video-editor.md`: remove minimal-for-Hydrogen advice, clarify retries/retention and validate outputs before rendering. Review `commands/generate-edit.md` and both manifests; no change needed unless interfaces/prerequisites change. Keep the FFmpeg reference unchanged.
6. **Build the distributed artifact and verify actual client behavior.** Run Cadence typecheck/test/build from `plugins/cadence/server`, review tracked `dist/index.js`, `.map` and build metadata, start a real MCP client to discover and exercise representative non-inference/session boundary calls with fixtures. Validate Ecliptic shell syntax and offline fixtures; feed valid/invalid example plans through validator/filter builder. Review the installed plugin launch path, not just tsx development behavior.

## Validation and evidence limits

For a later authorized inference evaluation, use public or synthetic short media with known visual events, deterministic beats and expected source ranges. Compare Hydrogen medium/high with Carbon planning and Flash-Lite drafts on JSON/domain validity, intent fit, anchor error, clip coverage, latency and actual usage. Include MOV/M4A normalization, repeated turns, expired URIs, long processing, malformed/blocked/incomplete responses, cleanup after each failure and false orphan detection across plugins. Verify rendering with ffprobe and actual frame/audio inspection. Report missing integration fixtures separately; Cadence alignment tests skip without an imported plan (`CADENCE_TEST_PLAN`) and rendered output (`CADENCE_TEST_OUTPUT`). A structural/unit pass does not establish edit quality or native plugin execution.

Evidence collected here: hosted Google guides and API references returned HTTP 200; npm latest metadata, release metadata and the published 3.3.0 declaration artifact were retrieved directly. `docs/errors.md` returned 404; the available troubleshooting page was used instead. No secrets were read or printed. The exact downloaded evidence is temporary under `/tmp/gemini-upgrade-evidence`, not committed and not a durable archive.

Source conflicts to retain during implementation: the hosted OpenAPI ThinkingLevel enum omits xhigh while Hydrogen docs and SDK 3.3.0 include it; use medium/high for portable baseline fixtures. The installed skill example `{apiVersion:"v1beta"}` and hosted `{httpOptions:{apiVersion:"v1beta"}}` forms are both present in published SDK options. Hosted Files examples still include an obsolete `.outputs` extraction despite newer steps documentation; use the current schema and SDK helpers. Static docs, package types and model listings establish documented shape, not authenticated runtime support. Recheck releases, model lifecycle and route behavior when implementing.
