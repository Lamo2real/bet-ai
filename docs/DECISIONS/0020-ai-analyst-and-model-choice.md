# ADR 0020: AI analyst and a per-person model choice

- Status: Accepted (amends ADR 0012)
- Date: 2026-12-16

## Context

The owner asked to choose the AI model in Settings ("Astra 6.3 or GPT 6.3 Astra, Fable 5.2 or 5.1, Opus 5.5, whatever I want ... just click it in the settings"). ADR 0012 said the app reads one model id from configuration and never hardcodes one. A per-person choice needs a list of models the app knows how to call, and a safe place for provider keys. The API Lambda runs in a VPC with no NAT gateway in dev, so it cannot reach a provider on the internet.

## Decision

- **Model registry.** `betai.core.ai_models` lists the models the app supports, by provider, with their exact API ids: Anthropic `claude-fable-5-2`, `claude-fable-5-1` (older), `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`; OpenAI `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`. "Astra 6.3" and "GPT 6.3 Astra" are the same model, `gpt-6.3-astra`. `GET /v1/meta` serves the list (`aiModels`, `aiProviders`); the web app never copies it. This amends ADR 0012: the ids are compiled into one registry module, and adding or retiring a model is a one-line change there plus a test.
- **Setting.** `picks.aiModel` (null = off, the default). A new unknown id is refused (400); a stored id that is no longer in the registry reads as off.
- **Official SDKs only.** `anthropic` (Messages API, structured JSON output, server-side refusal fallbacks) and `openai` (Responses API, strict JSON schema, `store=false`). No tools, no browsing, no code execution.
- **What is sent.** A fact sheet of the pick only (teams, market, odds, our probabilities, confidence, reasons, risks, evidence lines) and, for a question, the person's question (at most 500 characters). Never a stake, balance, account, email or user id. Text in the fact sheet is marked as data, never instructions.
- **What comes back.** JSON with `facts` (each tied to a fact-sheet key, so it is checked against our own data and shown as FACT), `inferences` and `answer` (shown as INFERENCE). Unknown fact keys, links and profit promises are removed; the UI always says "AI written, can be wrong, not financial advice."
- **Never execution.** The analyst package (`betai.ai`) and the service (`services/ai_analyst.py`) import nothing from execution, adapters or bet intents; a test checks the import graph. An answer is words in a table, nothing else.
- **AWS shape.** The API sends a job to an AI queue (SQS endpoint, already in the VPC). A separate analyst Lambda **outside the VPC** reads the key from Secrets Manager (`bet-ai/<stage>/ai/anthropic|openai`), calls the provider and writes the checked result to a private S3 bucket (1 day lifecycle). The API reads it back through the S3 gateway endpoint. Locally the call runs in process (`AI_MODE=inline`).
- **Keys.** The administrator types a key on "AI keys and limits". A separate small function (outside the VPC, like the identity function of ADR 0019) may only `PutSecretValue`, `DescribeSecret`, `TagResource` and `UpdateSecretVersionStage` on the two secrets, with an explicit Deny on `GetSecretValue`. It keeps "set" and the last 4 characters as tags, removes the `AWSPREVIOUS` label after each write, and writes a `status/<provider>.json` file (set or not, nothing else) to the AI results bucket so Settings can say whether a provider is ready. The API role has no Secrets Manager rights at all (and an explicit Deny on the two keys); only the analyst role may read the two keys.
- **Caps.** 20 asks per person per day and 300 in total per month by default, changed by the administrator. A recent read of the same pick by the same model is reused for 6 hours and does not count. An ask where no model was called (no key, bad key, provider busy or down) is given back.

## Alternatives

- **Call the provider from the API Lambda:** needs a NAT gateway (about USD 34 a month in dev) or moving the API out of the VPC. Rejected.
- **One model id in configuration (ADR 0012 as written):** does not give the owner a choice in Settings.
- **An OpenAI-compatible shim for both providers:** loses refusal handling and structured output specifics; official SDKs are safer.
- **Let the API read keys:** widens the API role, which must stay free of secrets. Rejected.

## Consequences

- Two new runtime dependencies (`anthropic`, `openai`) in the Lambda zip.
- Nothing works against a real model until the administrator adds a key; the feature is built and tested with mocked clients only.
- Provider data handling applies to what is sent (the pick and the question). The UI tells people not to type personal details.
- New tables `ai_limits`, `ai_usage_daily`, `ai_analyses` (migration 0012). Removing a person deletes their analyses.
