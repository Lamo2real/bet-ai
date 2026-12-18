# ADR 0012: Model selection and configuration

- Status: Accepted, amended by ADR 0020 (the app now has a model registry and a per-person choice)
- Date: 2026-11-29

## Context

The brief asks to use the strongest available Claude model for architecture and security-sensitive work, lighter models for routine work, and never to hardcode a model identifier in application code because names and availability change.

## Decision

- **Development sessions:** the current Claude Code session runs on Claude Opus 5.5. Lighter models may be used for well-scoped implementation, tests and documentation when appropriate.
- **Application code never hardcodes a Claude model id.** Any LLM use in the app (for example writing plain-language explanations of evidence) reads the model id from configuration (`LLM_MODEL_ID` environment variable or a Secrets Manager parameter), with no default compiled into the code. If it is unset, the LLM feature is disabled and the app still works.
- Statistical models used for probability estimates are versioned separately (`modelVersion` on every recommendation) and are not LLMs.
- LLM output is never used as a probability, never triggers execution and is labelled as generated text.

## Alternatives

- **Hardcode a model id:** breaks when models are renamed or retired.
- **Always use the largest model:** unnecessary cost for simple text tasks.

## Consequences

- Switching models is a configuration change, not a code change.
- Tests must pass with the LLM feature disabled.
- Cost and availability of LLM calls are tracked as an operational concern.
