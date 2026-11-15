# Gemini Usage Research Plan

**Goal:** Research and document how to upgrade this repository's Gemini usage to current supported APIs and models.
**Spec:** The user's request in this session: use subagent-driven-development and Gemini skills, produce a local research report toward upgrading Gemini usage.

## Global Constraints

- Research and documentation only; do not change plugin code or dependencies.
- Audit both Cadence and Ecliptic, including skill/agent/command instructions and scripts.
- Use installed Gemini skills as research guidance, verify current claims against live Google documentation and SDK primary sources, and distinguish conflicts or unavailable evidence.
- Cite repository paths with line numbers and direct official source URLs; record the research date and evidence limits.
- Do not expose credentials, upload private media, make paid inference calls, push, merge, or publish.

## Review Focus

Stale model names; old/new API schema mismatch; media upload/lifecycle; structured output and response parsing; documentation/SDK discrepancies.

### Task 1: Research and write the Gemini upgrade report

**Files:** Create `docs/research/gemini-upgrade.md`.
**Interfaces:** Consumes existing plugin files and installed Gemini skill guidance; produces a self-contained implementation-ready upgrade assessment.

- [ ] Read Gemini API development and CLI skills, and relevant referenced documentation; inspect both plugins' Gemini code and instructions.
- [ ] Verify current SDK release/package information, model choices/lifecycle, API surface, structured output, thinking, multimodal input, file processing/polling/expiry/deletion, response/error handling, and REST/SDK migration details against primary sources. Treat skill examples as claims to verify.
- [ ] Write a concise summary followed by an inventory table, verified current recommendations, per-file migration checklist, implementation order, meaningful validation plan, and sources/evidence limits. Include exact supported request/response shapes where verified; keep unavailable facts explicit. Explain whether Omni or Live belongs in this workflow.
- [ ] Check citations, file references, completeness, and absence of credentials; record checks in the task report. No runtime tests required for a documentation-only change.
- [ ] Commit only the plan and report with a scoped documentation commit; self-review and write the task report.
