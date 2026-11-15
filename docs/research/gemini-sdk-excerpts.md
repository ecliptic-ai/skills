# Published SDK excerpts

Fetched independently on 2026-11-14 from `@google/genai@3.3.0`, `package/dist/genai.d.ts`. Line numbers below are from the unpacked npm artifact, not this file. These are declarations, not proof of server acceptance. Source license: Apache-2.0.

[Exact npm tarball](https://registry.npmjs.org/@google/genai/-/genai-3.3.0.tgz). Source tag `v3.3.0` resolves to [91efe93e4aedee4b086d0b9dc825f96753f50252](https://github.com/googleapis/js-genai/tree/91efe93e4aedee4b086d0b9dc825f96753f50252).

`package/dist/genai.d.ts:7827-7834`

```typescript
7827: export declare class GoogleGenAI {
7828:     protected readonly apiClient: ApiClient;
7829:     private readonly apiKey?;
7830:     readonly vertexai: boolean;
7831:     private readonly apiVersion?;
7832:     private readonly httpOptions?;
7833:     readonly models: Models;
7834:     readonly live: Live;
```

`package/dist/genai.d.ts:7845-7861`

```typescript
7845:     private _agents;
7846:     private _environments;
7847:     private _credentials;
7848:     private _voices;
7849:     private _decisions;
7850:     private _nextGenClient;
7851:     private _triggers;
7852:     private getNextGenClient;
7853:     get interactions(): GeminiNextGenInteractions;
7854:     get webhooks(): GeminiNextGenWebhooks;
7855:     get agents(): GeminiNextGenAgents;
7856:     get triggers(): GeminiNextGenTriggers;
7857:     get environments(): GeminiNextGenEnvironments;
7858:     get credentials(): GeminiNextGenCredentials;
7859:     get voices(): GeminiNextGenVoices;
7860:     get decisions(): GeminiNextGenDecisions;
7861:     constructor(options?: GoogleGenAIOptions);
```

`package/dist/genai.d.ts:7883-7887`

```typescript
7883: export declare type GoogleGenAIInteraction = GoogleGenAIResponseWithSdkHttpResponse<Omit<Interactions.Interaction, "steps"> & {
7884:     steps: Interactions.Step[];
7885: }>;
7886: 
7887: /**
```

`package/dist/genai.d.ts:9736-9754`

```typescript
9736: export declare namespace Interactions {
9737:     export type AllowedTools = AllowedTools$;
9738:     export type Annotation = Annotation$;
9739:     export type AntigravityAgentConfig = AntigravityAgentConfig$;
9740:     export type AudioContent = AudioContent$;
9741:     export type AudioResponseFormat = AudioResponseFormat$;
9742:     export type CodeExecutionCallArguments = CodeExecutionCallArguments$;
9743:     export interface CodeExecutionCallStep extends CodeExecutionCallStep$ {
9744:     }
9745:     export type CodeExecutionResultStep = CodeExecutionResultStep$;
9746:     export interface CodeMenderAgentConfig extends CodeMenderAgentConfig$ {
9747:     }
9748:     export type Content = Content$;
9749:     export type CreateAgentInteractionParamsNonStreaming = CreateAgentInteractionParamsNonStreaming$;
9750:     export type CreateAgentInteractionParamsStreaming = CreateAgentInteractionParamsStreaming$;
9751:     export type CreateModelInteractionParamsNonStreaming = CreateModelInteractionParamsNonStreaming$;
9752:     export type CreateModelInteractionParamsStreaming = CreateModelInteractionParamsStreaming$;
9753:     export type DeepResearchAgentConfig = DeepResearchAgentConfig$;
9754:     export type DocumentContent = DocumentContent$;
```

`package/dist/genai.d.ts:10340-10340`

```typescript
10340: declare type InteractionStatus_2 = "in_progress" | "requires_action" | "completed" | "failed" | "cancelled" | "incomplete" | "budget_exceeded" | "queued" | "requires_continuation" | (string & {});
```

`package/dist/genai.d.ts:16774-16786`

```typescript
16774: declare type ThoughtStep = {
16775:     /**
16776:      * A signature hash for backend validation.
16777:      */
16778:     signature?: string | undefined;
16779:     /**
16780:      * A summary of the thought.
16781:      */
16782:     summary?: Array<ThoughtSummaryContent> | undefined;
16783:     type: "thought";
16784: };
16785: 
16786: declare type ThoughtSummary$ = ThoughtSummaryDelta;
```

`package/dist/genai.d.ts:19511-19540`

```typescript
19511: declare type VideoContent = {
19512:     /**
19513:      * The video content.
19514:      */
19515:     data?: string | undefined;
19516:     /**
19517:      * The mime type of the video.
19518:      */
19519:     mime_type?: VideoContentMimeType | undefined;
19520:     /**
19521:      * A user-defined name for this content block. Can be referenced by the model
19522:      *
19523:      * @remarks
19524:      * in the final response.
19525:      */
19526:     name?: string | undefined;
19527:     /**
19528:      * How the model processes this video for understanding.
19529:      */
19530:     processing?: MediaProcessing_2 | ProcessingEnum | undefined;
19531:     resolution?: MediaResolution_2 | undefined;
19532:     type: "video";
19533:     /**
19534:      * The URI of the video.
19535:      */
19536:     uri?: string | undefined;
19537: };
19538: 
19539: /**
19540:  * The mime type of the video.
```

`package/dist/genai.d.ts:16205-16228`

```typescript
16205: declare type StaticMediaProcessing = {
16206:     /**
16207:      * Optional. Segment end time. Specified as a decimal number of seconds followed
16208:      *
16209:      * @remarks
16210:      * by an 's' suffix, e.g., "30s". Must be non-negative and greater than
16211:      * `start_offset` if `start_offset` is set.
16212:      */
16213:     end_offset?: string | undefined;
16214:     /**
16215:      * Optional. Video frame-rate sampling density.
16216:      */
16217:     fps?: number | undefined;
16218:     /**
16219:      * Optional. Segment start time. Specified as a decimal number of seconds followed
16220:      *
16221:      * @remarks
16222:      * by an 's' suffix, e.g., "10.5s". Must be non-negative.
16223:      */
16224:     start_offset?: string | undefined;
16225:     type: "static";
16226: };
16227: 
16228: /**
```

`package/dist/genai.d.ts:16656-16686`

```typescript
16656: declare type TextResponseFormat_2 = {
16657:     /**
16658:      * The MIME type of the text output.
16659:      */
16660:     mime_type?: TextResponseFormatMimeType | undefined;
16661:     /**
16662:      * The JSON schema that the output should conform to. Only applicable when
16663:      *
16664:      * @remarks
16665:      * mime_type is application/json.
16666:      *
16667:      * Supports a subset of JSON Schema. `minLength`, `maxLength`,
16668:      * `minProperties`, `maxProperties`, `uniqueItems`, `contains`,
16669:      * `minContains`, and `maxContains` are ignored and not enforced; validate
16670:      * these in your application. `minItems` and `maxItems` are enforced. Schemas
16671:      * that are too complex to enforce (for example, large `maxItems` on nested
16672:      * arrays) return a 400 INVALID_ARGUMENT error.
16673:      */
16674:     schema?: {
16675:         [k: string]: any;
16676:     } | undefined;
16677:     type: "text";
16678: };
16679: 
16680: /**
16681:  * @license
16682:  * Copyright 2026 Google LLC
16683:  * SPDX-License-Identifier: Apache-2.0
16684:  *
16685:  * g3-prettier-ignore-file
16686:  */
```

## Actual method declarations

`package/dist/genai.d.ts:6442-6442`

```typescript
6442:     create(params: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming & AutomaticContinuationOption, options?: GoogleGenAIRequestOptions): Promise<GoogleGenAIInteraction>;
```

`package/dist/genai.d.ts:6455-6455`

```typescript
6455:     create(params: Interactions.InteractionCreateParams.CreateModelInteractionParamsStreaming & AutomaticContinuationOption, options?: GoogleGenAIRequestOptions): Promise<Stream<Interactions.InteractionSSEEvent>>;
```

`package/dist/genai.d.ts:6474-6479`

```typescript
6474:     get(id: string, params?: Interactions.InteractionGetParamsNonStreaming | null, options?: GoogleGenAIRequestOptions): Promise<GoogleGenAIInteraction>;
6475:     get(id: string, params: Interactions.InteractionGetParamsStreaming, options?: GoogleGenAIRequestOptions): Promise<Stream<Interactions.InteractionSSEEvent>>;
6476:     get(id: string, params?: Interactions.InteractionGetParams | null, options?: GoogleGenAIRequestOptions): Promise<GoogleGenAIInteraction | Stream<Interactions.InteractionSSEEvent>>;
6477:     delete(id: string, params?: {
6478:         api_version?: string;
6479:     } | null | undefined, options?: GoogleGenAIRequestOptions): Promise<unknown>;
```

`package/dist/genai.d.ts:12548-12548`

```typescript
12548:     generateContent: (params: types.GenerateContentParameters) => Promise<types.GenerateContentResponse>;
```

`package/dist/genai.d.ts:12600-12600`

```typescript
12600:     generateContentStream: (params: types.GenerateContentParameters) => Promise<AsyncGenerator<types.GenerateContentResponse>>;
```

