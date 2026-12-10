# Diagrams

Two kinds of diagrams exist in this repository.

## Mermaid diagrams (inside the documents)

Most diagrams are Mermaid code blocks that GitHub renders in place. They live next to the text they explain, so they are updated with it:

| Diagram | Where |
|---|---|
| AWS runtime architecture, local development, backend layers, ACCEPT BET sequence, bet intent state machine | `docs/ARCHITECTURE.md` |
| AWS resources and IAM boundaries | `docs/AWS_ARCHITECTURE.md` |
| Pipelines | `docs/CICD.md` |
| Entity relationships | `docs/DATA_MODEL.md` |
| User journeys and sitemap | `docs/USER_JOURNEYS.md` |
| Settings tree | `docs/PRD.md` |
| Test pyramid | `docs/TEST_PLAN.md` |
| Threat model and trust boundaries | `docs/SECURITY.md` |
| Stages | `docs/ROADMAP.md` |
| MCP servers | `docs/MCP_INTEGRATIONS.md` |

## Design drawings (this folder)

| Path | What it is |
|---|---|
| `recommendation-card-design-intent.html` | Dimensional drawing of the recommendation card (UI-CARD-001, rev A): measurements, layers, states. Self-contained, open it in a browser |
| `recommendation-card-design-intent.png` | The same drawing as an image |
| `recommendation-card-design-intent-motion/` | An animated version of the drawing (about 11 s, monochrome, unbranded) with its own `README.md` describing the files and how to render a video |

The measured drawings of every main screen (UI-SCR-001 to 011), with their motion films, are in `docs/design/dimensional/` (see its `README.md`).

These drawings describe design intent. The implemented card is in `apps/web/src`, and the rules are in `docs/DESIGN_SYSTEM.md`.
