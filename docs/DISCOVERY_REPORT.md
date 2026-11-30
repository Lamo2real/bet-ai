# Stage 0 discovery report

> Historical snapshot from before ADR 0013 (`docs/DECISIONS/0013-python-terraform-react-serverless.md`). The stack has since changed to Python, Terraform and React; the facts below describe the project at its start and are kept as they were.

Date: 2026-11-29. Prepared at project start, before design and implementation.

## 1. Repository

| Item | Finding |
|---|---|
| Remote | `git@github.com:Lamo2real/bet-ai.git` (SSH access verified with `git ls-remote`) |
| Branches | `main` only, one commit ("Initial commit") |
| Contents | `README.md` (title only), `LICENSE` (MIT), Python-template `.gitignore` |
| Existing code | None. Nothing to preserve beyond the license and gitignore (extended, not replaced). |
| Git workflow (user rule) | Every task on a `feature/*` branch, merged into `main` automatically, branch deleted locally and on GitHub. Only `main` remains. |

## 2. Development environment

| Tool | Version | Notes |
|---|---|---|
| OS | Windows 11 Home (10.0.26200) | Git Bash and PowerShell available |
| Node.js / npm | 22.14.0 / 11.4.2 | pnpm and yarn not installed, so npm workspaces are used |
| Git | 2.48.1 | |
| AWS CLI | 2.24.20 | Region `eu-north-1` configured. **Credentials are invalid** (`InvalidClientTokenId`), so deployment is blocked until refreshed. |
| AWS CDK CLI | 2.1020.2 global (project pins its own `aws-cdk`) | |
| Terraform | 1.11.1 | Installed but not used (CDK chosen, see ADR 0005) |
| Docker | 28.0.4 client | **Docker daemon not running.** Local dev therefore defaults to PGlite (embedded PostgreSQL), with Docker Compose PostgreSQL as an option. |
| Python | 3.13 | Not needed by the app |
| psql | not installed | Not required (PGlite) |
| gh (GitHub CLI) | not installed | Git over SSH is used instead |
| ffmpeg | not installed | Needed only to export the motion film to MP4 |

## 3. Claude models

| Item | Finding |
|---|---|
| Session model | **Claude Opus 5.5** (`claude-opus-5-5`), used for architecture, coordination and implementation |
| Also listed for this environment | Fable 5.2, Sonnet 5.5, Haiku 5.5 |
| Application code | Does not call any LLM in Stage 1. When it does, the model id is read from configuration and never hardcoded (ADR 0012). |

## 4. Skills

### Required diagram skills

No skill is literally called "diagram drawing". The account-synced skills that match the description are:

| Brief name | Actual skill | What it does | Used for |
|---|---|---|---|
| diagram drawing | `dimensional-drawing` | Apple-style monochrome dimensional drawings (anatomy/spec sheets) of a UI component | Recommendation card sheet, mobile navbar sheet (`docs/diagrams/`) |
| diagram drawing motion | `dimensional-drawing-motion` | Turns a dimensional drawing sheet into a ~10 s motion film | Recommendation card motion film (`docs/diagrams/recommendation-card-motion/`) |

Limitation: these skills are scoped to **UI component anatomy**. They do not draw system architecture, AWS, ER or flow diagrams. Those diagrams are written in Mermaid inside the docs so they stay versioned and editable. If you meant different skills, tell me their names and I will switch.

### Other relevant skills available

| Skill | Relevance |
|---|---|
| `refractive-glass-ui` | Liquid-glass refraction recipe (SVG displacement inside `backdrop-filter`). Directly matches the style reference screenshots. |
| `impeccable` | Frontend design, UX, responsive, accessibility polish |
| `accessibility-review` | WCAG 2.1 AA audit |
| `architecture`, `architecture-doc`, `system-design` | ADRs and architecture docs |
| `testing-strategy`, `code-review`, `security-review`, `debug` | QA and safety |
| `documentation`, `dataviz` | Docs and performance charts |
| `workflow-authoring` | Multi-agent orchestration used to build this stage |

No local skills existed in `~/.claude/skills`. Project skills are created under `.claude/skills/`.

## 5. MCP servers and connectors

| Server | Status | Relevance |
|---|---|---|
| Claude Docs | connected | Document authoring, not needed for the app |
| Claude Data | connected | Certified queries, not relevant |
| scheduled-tasks | connected | Could schedule recurring checks later |
| GitHub plugin | **failed to connect** (authorization header error) | Not required: git over SSH works. Fix it in the app's connector settings if you want PR tooling. |
| Project `.mcp.json` | none | Planned servers are designed in `docs/MCP_INTEGRATIONS.md` |

None of the connected servers provide football data, odds or bookmaker access. Those need licensed providers (see `docs/PROVIDER_CAPABILITY_MATRIX.md`).

## 6. External providers

Researched against official documentation in `docs/PROVIDER_CAPABILITY_MATRIX.md`. Nothing is integrated yet: all data in the app is clearly labelled DEMO.

## 7. Decisions that need your approval

1. **Football data provider and odds feed (paid).** Required for Stage 2 real data. Options and prices are in the capability matrix.
2. **AWS spend and first deploy.** Estimated monthly cost in `docs/COST_ESTIMATE.md`. Needs valid AWS credentials on this machine and your go-ahead.
3. **Bookmaker for live execution (Stage 7).** Depends on official API access and your account eligibility. Real-money mode stays locked until then.
4. **Diagram skills mapping.** Confirm that `dimensional-drawing` and `dimensional-drawing-motion` are the skills you meant.

## 8. Defaults chosen without asking (recorded as ADRs)

npm workspaces monorepo; Vite + React SPA instead of Next.js; Fastify API that runs both locally and on Lambda; PostgreSQL (RDS) with PGlite for local dev; AWS CDK in TypeScript; decimal strings for money; paper-first execution with an explicit state machine; fictional DEMO data; Cognito auth with a dev-only local mode; default time zone Europe/Stockholm; default currency EUR.
