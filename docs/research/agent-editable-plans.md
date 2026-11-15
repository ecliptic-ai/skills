# Agent-editable plans

Approved design: Gemini supplies editing judgment; the agent inspects evidence,
edits a standalone seconds-based proposal, and explicitly loads it before render.
Planning does not replace an existing timeline.

Every actual Gemini inference call appends a request and response or bounded
error record to one session JSONL. This includes warm-up, conversation turns,
and parallel anchor refinements and their retries. Writes serialize per file;
requests precede network calls and responses precede parsing. Raw records are
append-only evidence. API keys are not inference request parameters and are
not serialized. Error records contain name, message, status, and code only.

The editable file retains the existing AppliedPlan shape, separate from raw
records and derived summary logs. Invalid output can prevent proposal creation;
its raw journal remains inspectable. Loader validation runs before mutation,
using the same geometry validation as the timeline. Errors reject import;
existing warning policies remain unchanged. No editorial auto-repair is added.

Implementation checklist:

- [x] Establish failing journal/proposal/import tests before implementation.
- [x] Journal all inference call sites and expose evidence paths.
- [x] Save an editable proposal without changing timeline state.
- [x] Preflight domain, finite numbers, bounds, and geometry before import.
- [x] Update tool descriptions and propose → inspect/edit → load → render workflow.
- [x] Run full tests and typecheck; rebuild tracked dist.
- [x] Commit scoped changes locally.

Scope: installed @google/genai 2.16 contracts, models, and dependencies stay as
configured. Tests fake only external Gemini/media boundaries; no paid API calls.
