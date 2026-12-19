# Research skill loading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development (recommended) or superpower-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load `websearch-deep-research` successfully on the current web profile.

**Architecture:** Set the missing source during runtime registration. Exercise the real DSH registry when the installation is available and retain a standalone metadata check.

**Tech Stack:** Node.js, node:test, Cordis, DSH 0.3.0-rc.3.

**Spec:** [Research skill design](../specs/2026-12-20-research-skill-design.md)

## Global Constraints

Local install only. No changes to the host, skill body, search providers or settings.

## Review Focus

- Standalone tests must catch a missing source.
- Discovery must lead to the exact skill body.
- Disposing must invalidate the catalog.
- A host without skills must still allow search.
- Installing must not silently leave an old registration active.

---

### Task 1: Runtime registration

**Files:** `lib/research-skill.js`, `tests/research-skill.test.js`, `README.md`, `README.zh-CN.md`.

**Interfaces:** `registerResearchSkill(skills)` returns the registry disposer or undefined. Resolve `SkillRegistry` and `Context` from `DSH_INSTALL_DIR` for the integration test.

- [ ] Assert `assert.equal(skill.source, 'runtime')`; list then get by name, assert `assert.equal(loaded.content, DEEP_RESEARCH_SKILL)` and `assert.equal(await registry.get(name), undefined)` after disposal. Keep the missing-service test.
- [ ] Run `node --test tests/research-skill.test.js`; expect a missing source failure.
- [ ] Supply `source: 'runtime'` and document the runtime source in both READMEs.
- [ ] Run `node --test tests/research-skill.test.js` and `npm test`; expect zero failures on the installed host.
- [ ] Check `git diff --check`, review and commit the scoped change locally.

### Task 2: Local deployment

**Files:** local tarball and private backup of the web profile manifests.

**Interfaces:** consume Task 1 via `npm pack`; deploy through `dsh plugin --profile web add`.

- [ ] Compare packed code with tested code. Save original package and profile metadata before installing.
- [ ] Install the local tarball without removing the plugin first. Verify the bundle, active row and live skill body; restore the original package if installation fails.
- [ ] Run `web_search` then `web_fetch` on one returned source and confirm a usable response.
