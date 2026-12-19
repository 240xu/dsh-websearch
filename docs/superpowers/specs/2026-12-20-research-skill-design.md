# Restore loading of the research skill

In DSH 0.3.0-rc.3, `@240xu/dsh-websearch` 2.45.11 lists `websearch-deep-research` but `get()` rejects its missing `source`. Normal search and fetch work independently.

## Approaches

Supply `source: "runtime"` in the plugin's `ctx.skills.register` call. This preserves the skill body, default provider, invocation policy and search settings. Weakening host validation would affect other plugins; hiding the skill would remove the requested capability. Neither is needed.

## Acceptance

Test discovery, loading the exact body, and disposal with the installed registry. Install a local build in the web profile with a rollback option, then exercise the skill, search and fetch. No public release, host edit or backend change.
