# AGENTS.md — canvas-drop

> Canonical agent instructions for this repo. `CLAUDE.md` is a symlink to this file, so Claude Code and Codex read the **same** contract. Edit this file, never the symlink.

canvas-drop is an open-source (MIT), self-hostable platform where authenticated org members deploy and share small web artifacts ("canvases"). The locked product spec is **`BUILD_BRIEF.md`**; it wins any conflict.

What has shipped and what is open is in **`docs/project-status.md`**. Record status there, not in this file. `BUILD_BRIEF.md` §16 is a roadmap and the status headers in `docs/plans/` are often stale.

---

## How we work

Features come from a plan in `docs/plans/`; don't add ones that aren't in a plan. Each plan has a GitHub issue with its units as a checklist. Small fixes and dependency bumps need only a PR.

**Once Mark approves a plan, carry it through to merged PRs without check-ins.** This is the default for plan-driven work unless he says otherwise.

1. **Set up.** `git pull`, open the tracking issue, and work in a worktree, never the shared checkout: `git worktree add ../canvas-drop-u<N> -b feat/u<N>-<slug> --no-track origin/main`.
2. **Build one unit at a time**, in dependency order, with the test scenarios from the plan. Include the `docs/project-status.md` update in the unit PR.
3. **Review before opening the PR.** Have independent reviewers look for bugs, then fix every P0 and P1 and the high-value P2s, with regression tests. Weigh findings against the trust model ("Calibrate to the trust model" in `docs/solutions/2026-06-13-auth-invariant-checklist.md`): a broken §12.0 invariant is P0, while hostile-internet findings elsewhere are right-sized.
4. **Open one PR per unit**, titled `U<N>: <what> (#<issue>)`.
5. **Merge when CI is green** (squash, delete the branch). A finished unit, a completed review and green CI authorize the merge.
6. **Close out.** Tick the unit's box and leave `main` green. Close the tracking issue once all units have merged.

If the compound-engineering commands (`/ce-code-review`, `/ce-compound`, `/ce-worktree`) are installed, use them for these steps. If not, do the same work directly.

### Other agents may be running

Before starting a unit, check its issue for an assignee, a `status:claimed` label or a recent "taking U<N>" comment. If it is free, claim it the same way. Any unit whose dependencies are merged is open to any agent.

### Learnings go in git

Write anything non-obvious (a gotcha, a decision, a pattern) to `docs/solutions/`. Private agent memory isn't shared between Claude, Codex or machines, so don't keep project knowledge there.

[docs/agent-workflow.md](docs/agent-workflow.md) has more on worktrees, branch names and claiming.

---

## Project rules (load-bearing — from BUILD_BRIEF.md)

- **Config is the only `process.env` reader.** Everything else takes typed config (§8.1). No scattered env access.
- **Everything behind an interface**: DB (SQLite↔Postgres), storage (local↔S3), URL mode (path↔subdomain), auth (proxy↔oidc↔dev). Swapping a driver is a config change, never a code change.
- **Dual-dialect is sacred** (Risk #2). `pgTable` and `sqliteTable` are separate compile-time builders — keep `schema.pg.ts`/`schema.sqlite.ts` in lockstep via shared column helpers; code against shared inferred types; the schema-parity test + CI matrix must stay green on **both** dialects.
- **Auth is invariant-critical** (§12.0, §12.5). Identity always comes from the server-side auth context, never the client. In `proxy` mode, only the trusted proxy may assert identity (verify JWT, or trust headers solely from `CANVAS_DROP_TRUSTED_PROXY_IPS`). Test the spoofing-rejection paths first.
- **No secrets in the browser, ever.** AI provider keys and canvas API keys are server-side only.
- **Static-first.** Canvases are static files; no build step and no canvas-supplied server-side code. Backend capability only via the six fixed primitives (KV, files, AI, identity, realtime, admin-granted outbound Connections).
- **Agent-native parity.** Anything a user can do in the dashboard UI, an agent must be able to do over the **MCP**. A new owner-facing capability is not "done" until its MCP tool ships alongside the UI. MCP tools **wrap the same service layer** the HTTP/management routes use — never a parallel implementation — and carry the same role gate (`loadManagementGrant` + `classifyMutability`, owner **or editor**, with each tool's minimum role declared once in `apps/server/src/mcp/tool-roles.ts`; a canvas the caller holds no role on reads as *not found*, an owner-only act by an editor reads `OWNER_ONLY`, §12.0) and the same audit events. The inventory and role-matrix tests fail on any tool registered without a table entry. (Admin-only cross-owner actions are the exception: they live on the dedicated admin routes, not the per-account MCP surface.)
- **Org-agnostic.** No organization-specific naming, branding, or telemetry/phone-home. MIT, 12-factor.
- **One permission model.** Policies are settings on named resources: collections group authored KV records, file groups organize Files uploads, and channels group Realtime messages and presence. Use those terms in code, UI and docs.

---

## Key paths

- `BUILD_BRIEF.md` — the spec (authoritative).
- `docs/project-status.md` — what has shipped and what is open.
- `docs/plans/` — implementation plans.
- `docs/solutions/` — learnings, indexed in its `README.md`.
- `docs/testing.md` — running the suites and writing dual-dialect tests.
- `docs/site/` — the published docs. `pnpm docs:build` compiles them into the server; CI fails if that output is stale.
- `apps/server`, `apps/dashboard`, `packages/shared`, `packages/sdk` — the workspace.

## Commands

```
pnpm install        # resolve workspace (approves native builds via pnpm-workspace.yaml)
cp .env.example .env && pnpm dev   # logged-in instance on localhost (path+sqlite+local+dev)
pnpm test           # vitest via scripts/test-runner.mjs — BOTH dialects in-process (sqlite + pglite) + the dashboard suite
pnpm test:sqlite    # sqlite leg only (sets CANVAS_DROP_DB)
pnpm test:pg        # postgres leg only
pnpm test:dashboard # dashboard suite only
pnpm test:file <path>   # one file
pnpm lint           # biome check
pnpm format         # biome check --write . (fixes + sorts imports); `pnpm lint` (biome check .) only reports
pnpm typecheck      # tsc --noEmit (root + sdk + dashboard)
pnpm build          # build all workspace packages (sdk, dashboard, server) via `pnpm -r build`
pnpm backup | restore | purge   # ops CLI (apps/server/src/ops/cli.ts); procedures in docs/ops.md
```

`package.json` specifies the Node range and pins pnpm. Check `node --version` first.

## Before pushing / merging

- **CI must be green on both dialects before merge.** The matrix (`.github/workflows/ci.yml`)
  runs lint + typecheck (and asserts the generated docs and the bundled Mermaid renderer
  are current), test-sqlite, test-dashboard, test-postgres (+ real Postgres/MinIO), and
  build, plus an advisory (non-blocking) dependency audit.
  CI is the **explicit, authoritative gate** — there is no local pre-push hook.
- **Gate yourself explicitly before pushing:** run `pnpm lint && pnpm typecheck && pnpm test`
  yourself (don't rely on an implicit hook). CI re-runs the full matrix on the PR, in a
  clean environment, and that green is what authorizes the merge. **Server-side branch
  protection is enabled (v1):** `main` is push-protected and the CI matrix is a required
  status check, so every change lands through a green PR — never a direct push.
- **Schema changes need a migration (v1: the production DB is NOT wiped at deploy).** The
  service runs pending migrations at boot (`runMigrations` → `client.migrate()`), so a
  change to `schema.pg.ts`/`schema.sqlite.ts` only reaches an existing DB via a generated
  migration. After editing the schema, generate one for **both** dialects:
  `npx drizzle-kit generate --config=drizzle.pg.config.ts --name=<slug>` and the same with
  `drizzle.sqlite.config.ts`, then commit `drizzle/pg/*` and `drizzle/sqlite/*`. Tests run
  the real migrations on a fresh DB, so a schema-only change (no migration) silently never
  reaches the DB. Design migrations to be **additive / backward-compatible** — no destructive
  rewrites of live data.

## Read first when working in these areas

Institutional learnings live in `docs/solutions/` — skim the index, and especially:

- **Any auth / permissions / proxy / session / config-guard work** → read
  `docs/solutions/2026-06-13-auth-invariant-checklist.md` first. It lists the §12 failure
  modes a review caught past green tests, with a reusable checklist. Get an
  independent code review before opening a PR on auth- or migration-shaped changes.
- **Anything touching the DB / dual-dialect schema** → `…dual-dialect-drizzle-seam.md`.
- **CI / test infra changes** → `…ci-and-test-infra-gotchas.md`.
