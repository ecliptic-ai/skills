# Independent Gemini SDK verification

Verified **2026-11-14** against fresh npm metadata, the published tarball and Google's tagged source. This checks [the earlier assessment](gemini-upgrade.md); it does not implement the upgrade.

**Both APIs are in the same real library. `generateContent` remains supported, including Hydrogen.** Interactions is Google's recommendation for new development, not a mandatory replacement imposed by that model. An API migration and a model/dependency upgrade are separate decisions. [Official migration guide](https://aistudio.google.com/docs/migrate-to-interactions), [Hydrogen compatibility](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen).

## Artifact identity and limits

- Cadence declares `^1.49.0` and locks **1.50.0** ([manifest](../../plugins/cadence/server/package.json#L25), [lockfile](../../plugins/cadence/server/package-lock.json#L501)). There is **no installed `server/node_modules/@google/genai`** in this checkout. Therefore “installed 1.50.0” would overstate the evidence. Its separately fetched published declarations already expose both `models` and `interactions` (`genai-1.50.0.tgz`, `package/dist/genai.d.ts:5344-5364`).
- Fresh [npm latest](https://registry.npmjs.org/@google/genai/latest) is **3.3.0**. [Exact tarball](https://registry.npmjs.org/@google/genai/-/genai-3.3.0.tgz): SHA-1 `96f58338d6383489e82be15628b9c15fad6294f4`; npm SHA-512 integrity `sha512-XLjXedj0X8UrULZz1GnlTMSQxBDFdr+NCKZkOBaSVVYqmK30C6FCnKW31Ppn0ItO9DpNspCHFui257kPNpumKQ==`. Official [tag v3.3.0](https://github.com/googleapis/js-genai/releases/tag/v3.3.0) resolves to commit `91efe93e4aedee4b086d0b9dc825f96753f50252` ([tag API](https://api.github.com/repos/googleapis/js-genai/git/ref/tags/v3.3.0)).
- Published `package/package.json:9-40` maps Node imports to `dist/node/index.mjs` and Node declarations to `dist/node/node.d.ts`; `dist/genai.d.ts` is the consolidated declarations artifact. Node **>=22** is required (`package/package.json:85-87`; [package.json:85-87](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/package.json#L85-L87)). SDK 1.50.0 requires Node >=20, so the runtime requirement also changes.
- No authenticated requests, uploads, remote deletions, inference, secrets, plugin/dependency changes or pushes. Types and mocked transport establish client behavior, not server/model availability, generated-plan quality, latency or cost. Public docs are mutable; tagged source and artifact identifiers pin the library evidence.

## Where both APIs actually live

Paths and line numbers refer to the exact 3.3.0 npm artifact. Source links below pin the corresponding implementation to the commit above. [Selected declaration excerpts](gemini-sdk-excerpts.md) make the surface inspectable without downloading the whole SDK.

| Surface | Published library | Pinned official implementation and REST route |
| --- | --- | --- |
| Shared client | `dist/genai.d.ts:7827-7861`: exported `GoogleGenAI`, `readonly models: Models`, getter `interactions: GeminiNextGenInteractions` | [src/node/node_client.ts:130-181](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/node/node_client.ts#L130-L181). Models constructed at lines 382ff; Interactions lazily wraps the generated client. |
| `ai.interactions.create(params)` | `dist/node/index.mjs:26179ff`: public wrapper `GeminiNextGenInteractions`; `dist/genai.d.ts:6442ff`: overloads return `Promise<GoogleGenAIInteraction>` or SSE `Stream` | [src/gaos/google-genai.ts:308-405](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/google-genai.ts#L308-L405), [src/gaos/funcs/interactions-create.ts:148-195](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/funcs/interactions-create.ts#L148-L195). `POST /{api_version}/interactions`. |
| `ai.interactions.get(id)` / `.delete(id)` | `dist/genai.d.ts:6474-6479` (public wrapper; generated lower-level declarations at 10219ff) | [src/gaos/funcs/interactions-get.ts:175-228](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/funcs/interactions-get.ts#L175-L228), [src/gaos/funcs/interactions-delete.ts:92-144](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/funcs/interactions-delete.ts#L92-L144). `GET` / `DELETE /{api_version}/interactions/{id}`. These operate on stored interactions, not uploaded Files. |
| `ai.models.generateContent(params)` | Exported `Models`, `dist/genai.d.ts:12478,12548`; implementation `dist/node/index.mjs:15980,16571` | [src/models.ts:195-215](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/models.ts#L195-L215), [src/models.ts:834-875](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/models.ts#L834-L875). `POST /{api_version}/models/{model}:generateContent`. |
| `ai.models.generateContentStream(params)` | Same `Models`, `dist/genai.d.ts:12600`; `dist/node/index.mjs:16079,16650` | [src/models.ts:337-350](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/models.ts#L337-L350), [src/models.ts:928-960](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/models.ts#L928-L960). `POST /{api_version}/models/{model}:streamGenerateContent?alt=sse`; yields `AsyncGenerator<GenerateContentResponse>`. |

Routes above use the Gemini Developer API host `https://generativelanguage.googleapis.com`, not Vertex project/location routes. The SDK defaults to **v1** ([src/_api_client.ts:20-22](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/_api_client.ts#L20-L22)); explicit `apiVersion:"v1beta"` preserves Ecliptic's existing route. Both versions support core Interactions, structured output and thinking; public docs say all models are available in both versions. Audio generation/transcription features have separate beta restrictions. Neither version selection nor a TypeScript union proves account availability. [API versions](https://aistudio.google.com/docs/api-versions).

## Requests and responses are different contracts

| Contract | generateContent | Interactions |
| --- | --- | --- |
| Exported request type | `GenerateContentParameters`: `model`, `contents`, `config`; `dist/genai.d.ts:6747ff` | `Interactions.CreateModelInteractionParamsNonStreaming`; public namespace `dist/genai.d.ts:9736-9754`. Generated underlying `CreateModelInteraction` has `model`, `input`, `system_instruction`, `generation_config`, `response_format`, `store`, `previous_interaction_id` (`3207ff`). |
| Media and history | `Content {role,parts}`; `Part.fileData {fileUri,mimeType}`, `Part.videoMetadata.fps`; preserve returned model parts including `thoughtSignature` | `input: string | Content | Content[] | Step[]`. Video/audio/text blocks use `type`, `uri`/`data`, `mime_type`; video supports `processing:{type:"static",fps}`, `resolution`. Stateless history uses homogeneous `Step[]` with `user_input`/`model_output`/`thought`/tool steps. |
| Result | Exported runtime class `GenerateContentResponse`: `candidates[].content.parts`, `finishReason`, `usageMetadata`, `.text` helper (`6760ff`) | `GoogleGenAIInteraction` is an exported **type**, not a public response constructor: `id`, `status`, `steps`, `usage`, SDK helpers such as `output_text` (`7883ff`). Underlying `Interaction` is a type alias in generated models. |
| JSON | `config.responseMimeType`, `config.responseJsonSchema` | `response_format:{type:"text",mime_type:"application/json",schema}`; object **or array** accepted. |
| Thinking | `config.thinkingConfig:{thinkingLevel,includeThoughts}`; signatures on parts | `generation_config:{thinking_level,thinking_summaries}`; signed thought/tool steps. |

Pinned type definitions: [src/types.ts:3330-3344](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/types.ts#L3330-L3344); [src/types.ts:2152-2201](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/types.ts#L2152-L2201); [src/types.ts:3843-3884](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/types.ts#L3843-L3884); [src/gaos/models/interactions/create-model-interaction.ts:37-144](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/create-model-interaction.ts#L37-L144); [src/gaos/models/interactions/interactions-input.ts:13-19](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/interactions-input.ts#L13-L19); [src/gaos/models/interactions/interaction.ts:62-205](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/interaction.ts#L62-L205); [src/gaos/models/interactions/video-content.ts:18-67](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/video-content.ts#L18-L67); [src/gaos/models/interactions/audio-content.ts:18-57](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/audio-content.ts#L18-L57); [src/gaos/models/interactions/text-response-format.ts:23-43](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/text-response-format.ts#L23-L43). `dist/genai.d.ts:13530ff,19616ff` expose the generateContent media types; the Interactions namespace exports the corresponding media/step/config types. The public entry points export `Models`, response/types, and the **type namespace `Interactions`** ([src/node/index.ts:8-48](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/node/index.ts#L8-L48), [src/gaos/resources.ts:807-829](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/resources.ts#L807-L829)). Import types from `@google/genai`; generated internal paths are not package subpath exports.

`output_text` is added by the SDK's helper, not guaranteed raw REST output. It scans backward, skips thoughts, and combines the trailing run of text in model output until a boundary; when empty the property is absent (`undefined`), **not `null`**. The installed skill's `string | null` table is inaccurate for 3.3.0. Preserve complete steps rather than reconstructing history from this convenience text. [src/gaos/google-genai.ts:1210-1278](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/google-genai.ts#L1210-L1278). [Thinking/stateless history](https://aistudio.google.com/docs/thinking#stateless-mode).

### Comparable TypeScript usage

The following two functions are **typechecked**, illustrative calls with placeholder key/URIs and a reduced schema. They were **not executed against Google**. The common setup and both request/response forms compiled against the independently installed published tarball; the `stream:false` literal makes non-streaming overload selection explicit. Use the full plugin schema and semantic validation in implementation.

```typescript
import { GoogleGenAI, ThinkingLevel, type GenerateContentParameters,
  type GenerateContentResponse, type GoogleGenAIInteraction, type Interactions } from "@google/genai";
const ai = new GoogleGenAI({ apiKey: "EXAMPLE_ONLY", apiVersion: "v1beta" });
const model = "gemini-4-hydrogen";
const videoUri = "https://generativelanguage.googleapis.com/v1beta/files/EXAMPLE_VIDEO";
const audioUri = "https://generativelanguage.googleapis.com/v1beta/files/EXAMPLE_AUDIO";
const schema = { type: "object", properties: { clips: { type: "array",
  items: { type: "object" } } }, required: ["clips"] };

// generateContent: caller manages Content[] history.
const contentRequest: GenerateContentParameters = {
  model, contents: [{ role: "user", parts: [
    { fileData: { fileUri: videoUri, mimeType: "video/mp4" }, videoMetadata: { fps: 5 } },
    { fileData: { fileUri: audioUri, mimeType: "audio/mpeg" } },
    { text: "Return an edit plan." }
  ] }], config: { systemInstruction: "Return JSON.",
    responseMimeType: "application/json", responseJsonSchema: schema,
    thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM, includeThoughts: true } }
};
async function generateContentExample() {
  const response: GenerateContentResponse = await ai.models.generateContent(contentRequest);
  return { text: response.text, parts: response.candidates?.[0]?.content?.parts,
    usage: response.usageMetadata }; // Validate finishReason and domain semantics before use.
}

// Interactions: step history when stateless; different request and response shapes.
const interactionRequest: Interactions.CreateModelInteractionParamsNonStreaming = {
  model, store: false, system_instruction: "Return JSON.", input: [
    { type: "video", uri: videoUri, mime_type: "video/mp4",
      processing: { type: "static", fps: 5 }, resolution: "medium" },
    { type: "audio", uri: audioUri, mime_type: "audio/mpeg" },
    { type: "text", text: "Return an edit plan." }
  ], generation_config: { thinking_level: "medium", thinking_summaries: "auto" },
  response_format: { type: "text", mime_type: "application/json", schema }
};
async function interactionsExample() {
  const response: GoogleGenAIInteraction = await ai.interactions.create({
    ...interactionRequest, stream: false, automatic_continuation: false
  });
  if (response.status !== "completed") throw new Error(`Status: ${response.status}`);
  return { text: response.output_text, steps: response.steps, usage: response.usage };
}
```

Files and streaming signatures were also typechecked in uninvoked functions: `files.upload({file,config:{mimeType,displayName}})`, `files.get({name})`, async iteration over `files.list()`, `files.delete({name})`; `models.generateContentStream(contentRequest)` and `interactions.create({...interactionRequest,stream:true})`. Retrieval/deletion signatures were compiled as `interactions.get(id)` / `.delete(id)`, never called remotely.

## Feature checks relevant to Cadence and Ecliptic

| Topic | Independently verified consequence | Library and official reference |
| --- | --- | --- |
| Explicit caching | Interactions and Gemini 4 do **not** support explicit caches. generateContent retains explicit caching for supported Gemini 3/2.5 models. Interactions still declares deprecated `cached_content`; its presence is not a support guarantee. A Hydrogen upgrade must remove/rework Cadence's cache dependency whichever API is chosen. | [src/caches.ts:99-139](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/caches.ts#L99-L139); [src/gaos/models/interactions/create-model-interaction.ts:37-144](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/create-model-interaction.ts#L37-L144); [caching](https://aistudio.google.com/docs/caching). |
| Implicit caching | Stable prefixes can help; discount requires an actual cache hit. Record optional `usage.total_cached_tokens`. Gemini 4 also has a 2,050-token incremental-turn rule; repeated media alone is not proof that an entire turn is discounted. | [src/gaos/models/interactions/usage.ts:43-70](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/usage.ts#L43-L70); [caching](https://aistudio.google.com/docs/caching). |
| Thinking/signatures | Hydrogen supports low/medium/high/xhigh, defaults high and rejects minimal. Carbon defaults medium and caps at high. Resend complete signed steps in stateless mode and prior model parts in generateContent. SDK `ThoughtStep.signature` is optional in declarations: do not demand that every thought has a nonempty signature or discard a signature-only thought. | [src/gaos/models/interactions/thought-step.ts:15-28](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/thought-step.ts#L15-L28); [src/types.ts:2152-2201](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/types.ts#L2152-L2201); [thinking](https://aistudio.google.com/docs/thinking), [Hydrogen](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen), [Carbon](https://aistudio.google.com/docs/whats-new-gemini-4-carbon). |
| Structured output | Object response_format is valid; minItems/maxItems enforced, several other JSON Schema constraints ignored. Schema validity does not validate beats, duration sums or source ranges. Cadence's SDK `Type.OBJECT` values need normalization if transported directly as Interactions JSON Schema. | [src/gaos/models/interactions/text-response-format.ts:23-43](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/text-response-format.ts#L23-L43); [src/types.ts:3220-3295](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/types.ts#L3220-L3295); [structured output](https://aistudio.google.com/docs/structured-output). |
| Video/audio understanding | Both API surfaces represent uploaded video and audio. Static video defaults 1 FPS; an instruction saying “5 FPS” does not configure processing. Interactions sets `processing.fps`; generateContent sets `videoMetadata.fps`. Neither establishes millisecond temporal accuracy. | [src/gaos/models/interactions/video-content.ts:18-67](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/video-content.ts#L18-L67); [src/gaos/models/interactions/static-media-processing.ts:13-34](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/static-media-processing.ts#L13-L34); [src/gaos/models/interactions/audio-content.ts:18-57](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/audio-content.ts#L18-L57); [src/types.ts:2152-2201](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/types.ts#L2152-L2201); [video](https://aistudio.google.com/docs/video-understanding), [audio](https://aistudio.google.com/docs/audio). |
| MIME support | Interactions names MOV/AVI/WMV as video/mov, video/avi, video/wmv and M4A as audio/m4a; both audio/mp3 and audio/mpeg appear. These unions also permit arbitrary strings, so compile acceptance cannot prove MIME support. Matroska's absence from the documented supported list warrants remuxing rather than claiming the TypeScript union rejects it. | [src/gaos/models/interactions/video-content.ts:18-67](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/video-content.ts#L18-L67); [src/gaos/models/interactions/audio-content.ts:18-57](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/audio-content.ts#L18-L57); [video](https://aistudio.google.com/docs/video-understanding), [audio](https://aistudio.google.com/docs/audio). |
| Shared Files service | Same `ai.files` for either inference API. Resumable start `/upload/{api_version}/files`; metadata/list/delete `/{api_version}/files[/id]`. Upload completion has a `.file` envelope, whereas get returns File metadata. Require ACTIVE and complete name/URI/MIME, bounded polling, expiration handling and ownership-aware deletion. Docs specify 2 GB/file, 20 GB/project, 48-hour storage; none proves a model context can fit that file. | [src/files.ts:89-326](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/files.ts#L89-L326); [Files](https://aistudio.google.com/docs/files), [file input](https://aistudio.google.com/docs/file-input-methods). |
| State and retention | `store:false` permits client-managed step history but cannot chain by previous_interaction_id or use background mode. Stored interactions default to 55 days paid / 1 day free; system instruction/tools/generation config are per-turn. File lifetime and interaction retention are separate. | [src/gaos/models/interactions/create-model-interaction.ts:37-144](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/models/interactions/create-model-interaction.ts#L37-L144); [Interactions overview](https://aistudio.google.com/docs/interactions-overview). |
| Continuation and status | Public wrapper automatically continues by default; can generate multiple requests, concatenate steps and sum usage. `continuation_ids` records hops; get/delete(id) touches only the final hop. Set `automatic_continuation:false` for single-hop control and handle requires_continuation explicitly, or deliberately budget whole-call time and spend. Raw Ecliptic REST has no SDK continuation loop. | [src/gaos/google-genai.ts:240-302](https://github.com/googleapis/js-genai/blob/91efe93e4aedee4b086d0b9dc825f96753f50252/src/gaos/google-genai.ts#L240-L302); `dist/genai.d.ts:10340` includes queued and an open-string fallback. |

## Verdict and corrections to the earlier assessment

| Finding | Verdict |
| --- | --- |
| Latest SDK 3.3.0; real Interactions and generateContent methods coexist | Confirmed independently in npm runtime bundle, declarations and tagged implementation. Both were already exposed in the lockfile's published 1.50.0 package. |
| “Move Cadence to Interactions” | Reasonable design recommendation, **not required by Hydrogen support**. Google calls generateContent fully supported; Hydrogen explicitly works with both. A smaller generateContent upgrade with complete media/history and no explicit caches is also technically supported. |
| Missing media/instruction when Cadence cache creation fails | Confirmed by source inspection: cache-only media/instruction at [session.ts:86](../../plugins/cadence/server/src/session.ts#L86), text-only request/history at [session.ts:195](../../plugins/cadence/server/src/session.ts#L195). This is a defect independent of API choice. |
| Ecliptic already uses Interactions | Confirmed [request](../../plugins/ecliptic/scripts/gemini-edit-plan.sh#L300); its missing completed-status validation and curl transport failure before lifecycle bookkeeping remain real [response/lifecycle](../../plugins/ecliptic/scripts/gemini-edit-plan.sh#L369). |
| queued absent from fetched OpenAPI | Keep this as an artifact disagreement, not a claim that queued is invalid: published 3.3.0 explicitly includes it. Unknown or non-completed statuses remain non-success for plan application. |
| Thinking signature “required” / output_text “string or null” in installed skill | Published types mark thought signature optional; output_text is optional string, and implementation omits empty output. Preserve what was returned. |
| Ordinary synchronous API request assumed to be a single SDK request | Add the automatic-continuation caveat above. New 3.3.0 wrapper defaults matter even when background is false. |
| v1 “cannot accept video” comment | Not supported by current types or official version/video docs. Retaining v1beta is a compatibility choice, not proof v1 lacks video. |
| Required Api-Revision / explicit caching / object response_format | Earlier report's corrections stand: the [May migration guide](https://aistudio.google.com/docs/interactions-breaking-changes-may-2026#raw-api-users) says the header is ignored after June 8; deprecated declaration fields do not restore explicit cache support; object response_format is accepted. |

## Validation record

Fresh artifacts and public documentation were saved under `/tmp/gemini-sdk-verification` (temporary, not a durable archive). The only repository additions are this verification and its small excerpt file; the original assessment remains unchanged.

1. Installed the exact freshly downloaded tarball plus TypeScript 7.0.2/@types/node under `/tmp/gemini-sdk-verification/check` with scripts disabled. `tsc --noEmit --strict --skipLibCheck --module NodeNext --moduleResolution NodeNext --target ES2022 compare.mts` passed. `skipLibCheck` skips dependency declaration internals; both example request/response assignments and method calls were checked.
2. Ran the actual published SDK with an injected fake fetch and placeholder key, with continuation disabled. Assertions passed for `POST /v1beta/interactions`, `POST /v1beta/models/gemini-4-hydrogen:generateContent`, and distinct `output_text` / `text` helpers. **Mocked transport only**: no Google connection, authentication or model execution. Streaming and Files were compile-only checks.
3. Checked the new Markdown's local links and SDK source/line anchors against fetched files; ran `git diff --check`. No plugin tests were needed for documentation-only changes.
