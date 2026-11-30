# 164 · Issues #8 / #4 / #3 / #6 — English reply drafts（2026-11-30）

> 用途：可直接贴到对应 GitHub issue 的英文回复草稿。四条结论均为**已在已发布版本修复**。
> 发布前请维护者确认：npm latest 仍是 **2.22.0**（2.8.9 起含四条修复；2.7.2/2.8.4 为更早的首修版本）。
> 建议动作：#8 / #4 / #3 回复后关闭；#6 回复并请作者升级后确认（原帖无版本信息，先不 100% 断言作者环境已修复）。
> 不要承诺任何未发布内容：草稿只引用 2.22.0 及更早的已发布版本。

---

## Issue #8 — 保存 API Key 失败：client inject 缺少 remote.credentials

**Post as a comment, then close.** （可在开头 @Maluslock 致谢。）

Thanks for the very thorough report — the minimal Cordis reproduction and the RPC-level evidence made this one easy to confirm. Sorry it took a release to land: my earlier "fixed" comment was premature, because the fix had not actually reached npm at that point.

You were right on both counts:

1. `remote.credentials` must be declared in the client `inject` list. On DSH 0.2.x every remote namespace is its own service (`remote.<namespace>`), and an undeclared access throws instead of returning `undefined`. The plugin now declares `remote.credentials`, guards both reads and writes (`try { this.remote.credentials } catch {}`), and keeps the legacy `connection.api.credentials` fallback for older hosts.
2. `credentials.set()` resolves with a `{ ok, value } | { ok: false, error }` envelope. The `ok: false` case is now treated as a save failure instead of showing "Saved".

The fix first shipped in **2.8.9**, and the current release is **2.22.0** (published 2026-11-30). To upgrade:

```bash
# upgrade in the profile that hosts the plugin
dsh plugin --profile web add @240xu/dsh-websearch@2.22.0
# or, inside ~/.dsh/profiles/web: pnpm add @240xu/dsh-websearch@2.22.0
# then restart the `dsh web` process
```

How to verify (Tavily as the example):

1. `npm view @240xu/dsh-websearch version --registry=https://registry.npmjs.org` → `2.22.0`.
2. After restarting, open Settings → Web Search → enter a key in the Tavily field → **Save**.
3. The live region shows "Saved ✓", the field's badge switches to "Configured", and `~/.dsh/.credentials.yaml` (or `%USERPROFILE%\.dsh\.credentials.yaml` on Windows) contains the `TAVILY_API_KEY` entry. A configured key also survives a page refresh.

If it still fails on 2.22.0, please reopen with the plugin version, host version (`dsh --version`), and the browser console error — at that point it's a different bug.

Thanks again for the precise diagnosis and for the patch suggestion.

---

## Issue #4 — settingsScope stays in inject / web boot deadlock

**Post as a comment, then close.**（可同时 @lovmov 与 @luachuan。）

Both of you diagnosed this correctly, and the fix is exactly the conservative one lovmov proposed: `settingsScope` is no longer in the client `inject` list, so the fiber activates on hosts that do not register that service, and `apply()` is reached. The legacy path is still feature-detected at runtime (`ctx.get("settingsScope")` inside a `try/catch`), so hosts that still publish it (DSH ≤ 0.1.6 or a shim) keep their old behaviour.

The settings card also came back on 0.2.x: the `settings.section` slot is now registered unconditionally, and the card binds a fenced settings route of its own (`GET/POST /api/unified-search/settings`) when the legacy `settingsScope` service is absent. So `dsh-settings-scope-shim` is not needed any more. On luachuan's `configForms` data point: that is a valid alternative route, but the slot + fenced-route path was the smaller change and restores the same card, so we kept it.

The fix first shipped in **2.8.4**, and the current release is **2.22.0** (published 2026-11-30). To upgrade:

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.22.0
# or, inside ~/.dsh/profiles/web: pnpm add @240xu/dsh-websearch@2.22.0
# then restart the `dsh web` process
```

How to verify:

1. Upgrade as above and restart. Web boot should complete without the `1 entry did not activate` / `pending (waiting for service: settingsScope)` line.
2. Open Settings → the "Web Search" section renders its card and Save works (the card is visible even on hosts without `settingsScope`).
3. If you still see a pending-service error, please reopen with the host version (`dsh --version`), the plugin version, and the exact boot log line.

Thanks for the clear repro and for confirming it on the plain web profile as well.

---

## Issue #3 — `installSettingsSection` export removed on newer hosts

**Post as a comment, then close.**（可在开头 @yeungtuzi。）

Thanks for the report, and sorry for the late reply. The stack trace is from `@240xu/dsh-websearch` **2.4.0**, which still imported `installSettingsSection` and `settingsNamespace` from `@deepseek-ai/dsh-settings`. That host API was reworked (the two exports were removed; settings sections are now installed through the `settings` service), so a named import of it fails at module-link time before the plugin can even start.

That import was removed in **2.7.2** (published 2026-09-27), and the current release **2.22.0** has no `@deepseek-ai/dsh-settings` import at all. To upgrade:

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.22.0
# or, inside ~/.dsh/profiles/web: pnpm add @240xu/dsh-websearch@2.22.0
# then restart the `dsh web` process
```

One thing to check on your side: if you are still on a very old host line (the issue title mentions an rc of an older `dsh` release), please also update DeepSeek Harness itself. The current plugin targets the 0.2.x package surface and requires Node.js >= 20.3. Upgrade path: update `dsh` first, then the plugin, then restart.

How to verify:

1. `npm view @240xu/dsh-websearch version --registry=https://registry.npmjs.org` → `2.22.0`; `dsh --version` shows your host version.
2. Start `dsh web` — the module-link `SyntaxError: ... does not provide an export named 'installSettingsSection'` is gone.
3. If it still fails, please reopen with `dsh --version`, `node -v`, the installed plugin version, and the full stack trace; we'll take it from there.

Thanks for flagging it — this one was a hard API break on the host side, not a configuration problem.

---

## Issue #6 — "Where is the Save button?"

**Post as a comment; keep open until the reporter confirms, or close with a "please reply if it still reproduces" note.**

Thanks for the screenshot — it was actually very useful. It turns out the Save button was not missing: it was rendered but invisible. In the versions around 2.8.x the primary button used a theme token (`--dsw-alias-accent-primary`) that the DSH design system no longer defines. An undefined custom property makes the whole `background` declaration invalid, while the text colour was hard-coded white — so the button painted as white text on a transparent/white surface, while the sibling "Discard" button (which used a still-valid token) stayed visible. That empty gap to the left of "Discard" in your screenshot is the Save button's layout box.

This was fixed in **2.8.9** (the card stylesheet was rewritten to use only the defined DSH theme tokens), and the current release is **2.22.0** (published 2026-11-30). In 2.22.0 the Save button is always rendered in the card's action row; it is only *disabled* while a save is in flight or while the settings scope is read-only, never hidden.

To upgrade and verify:

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.22.0
# or, inside ~/.dsh/profiles/web: pnpm add @240xu/dsh-websearch@2.22.0
# then restart the `dsh web` process and reload the page
```

1. `npm view @240xu/dsh-websearch version --registry=https://registry.npmjs.org` → `2.22.0`.
2. Open Settings → Web Search. At the bottom of the card you should now see a solid primary **Save** button (next to **Discard** when you have unsaved changes; it also responds with "Saved ✓" when there is nothing to write).
3. The API-key rows also changed shape in newer versions (one card per backend instead of the old flat grid), so the page will look different from your screenshot.

If the button is still missing after upgrading to 2.22.0, please reply with: the installed plugin version, the host version (`dsh --version`), a fresh screenshot of the same section, and any browser console errors — that would be a new bug (a loading/mount path rather than the old styling one) and we'll investigate. Thanks!
