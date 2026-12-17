#!/usr/bin/env bash
# Invoke an operations action on the API Lambda (deploy.yml): migrate or seed.
#   invoke-api-action.sh <function-name> <json-payload> <label>
# Fails unless the function returns {"ok": true} without a FunctionError. Retries once after a short
# wait, because the first call can time out while a paused Aurora cluster resumes. Both actions are
# idempotent, so a retry never does anything twice.
set -euo pipefail

fn="$1"
payload="$2"
label="$3"
out="$(mktemp)"
meta="$(mktemp)"
trap 'rm -f "$out" "$meta"' EXIT

for attempt in 1 2; do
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
  echo "::warning::$label attempt $attempt failed. Invoke result: $(cat "$meta") Response: $(head -c 2000 "$out")"
  if [ "$attempt" = 1 ]; then
    sleep 20
  fi
done

echo "::error::$label failed twice on $fn. The new code is deployed but the web app was not published. See the Lambda logs."
exit 1
