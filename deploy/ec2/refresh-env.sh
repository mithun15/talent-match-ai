#!/usr/bin/env bash
# Run ON THE SERVER. Builds ~/tm/.env from env.base (plain settings) plus the two
# API keys read from Secrets Manager with the server's IAM role. The keys never
# pass through your laptop. Run it again after changing a secret or env.base.
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./env.base; set +a
get() {
  aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$1" \
    --query SecretString --output text
}
umask 077
{
  cat env.base
  echo "OPENAI_API_KEY=$(get talent-match/openai-api-key)"
  echo "QDRANT_API_KEY=$(get talent-match/qdrant-api-key)"
} > .env
echo ".env written ($(wc -l < .env) lines)"
