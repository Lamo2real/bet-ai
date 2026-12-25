#!/usr/bin/env bash
# Invoke an operations action on the API Lambda (deploy.yml): migrate or seed.
#   invoke-api-action.sh <function-name> <json-payload> <label>
# Fails unless the function returns {"ok": true} without a FunctionError.
#
# A paused Aurora cluster can take minutes to resume after a long idle time. While it does, the
# function answers DatabaseWakingError, which is raised before any statement is sent. That answer is
# retried until WAKE_BUDGET_SECONDS have passed. Any other failure is retried once. Both actions are
# idempotent, so a retry never does anything twice.
set -euo pipefail

fn="$1"
payload="$2"
label="$3"
wake_budget="${WAKE_BUDGET_SECONDS:-300}"
retry_delay="${RETRY_DELAY_SECONDS:-20}"
out="$(mktemp)"
meta="$(mktemp)"
trap 'rm -f "$out" "$meta"' EXIT

attempt=0
other_failures=0
SECONDS=0
while true; do
  attempt=$((attempt + 1))
  : > "$out"
  : > "$meta"
  if aws lambda invoke \
      --function-name "$fn" \
      --cli-binary-format raw-in-base64-out \
      --cli-read-timeout 60 \
      --payload "$payload" \
      "$out" > "$meta"; then
    if ! jq -e 'has("FunctionError")' "$meta" > /dev/null && jq -e '.ok == true' "$out" > /dev/null 2>&1; then
      echo "$label succeeded: $(cat "$out")"
      exit 0
    fi
  fi

  if jq -e '.errorType == "DatabaseWakingError"' "$out" > /dev/null 2>&1; then
    if [ "$SECONDS" -ge "$wake_budget" ]; then
      reason="the database did not wake up in $SECONDS s"
      break
    fi
    echo "$label attempt $attempt: the database is still waking up ($SECONDS s so far). Trying again in $retry_delay s."
  else
    other_failures=$((other_failures + 1))
    echo "::warning::$label attempt $attempt failed. Invoke result: $(cat "$meta") Response: $(head -c 2000 "$out")"
    if [ "$other_failures" -ge 2 ]; then
      reason="it failed twice"
      break
    fi
  fi
  sleep "$retry_delay"
done

echo "::error::$label failed on $fn: $reason. The new code is deployed but the web app was not published. See the Lambda logs."
exit 1
