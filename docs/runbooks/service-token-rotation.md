# Cloudflare Access service-token rotation runbook

Status: operational runbook. It distinguishes the product-owned bootstrap/provisioning token from consumer runtime tokens. Rotation procedure must be verified in the intended environment before authoritative consumer cutover.

## Credential classes

- Bootstrap/provisioning token: `language-tools-consumer` in production and `language-tools-dev-consumer` in development. The provisioning flow owns create/reconcile/rotate behavior for this token.
- Consumer runtime tokens: distinct per consumer, initially `language-tools-prod-werkstatt`. These are runtime credentials for exactly one consumer.
- Cloudflare API tokens used by provisioning are control-plane inputs only and are never runtime consumer credentials.
- Development, probe, measurement, and provisioning tokens must never be reused as production runtime credentials.

## Automated bootstrap-token rotation

The provisioning flow supports bounded-overlap rotation for the environment bootstrap token:

```sh
pnpm provision:prod -- --apply --rotate-secret
```

For development use `pnpm provision:dev -- --apply --rotate-secret`.

Expected behavior:

1. Cloudflare rotates the token secret;
2. the previous secret remains valid for a bounded overlap of at most one hour;
3. the new secret is written only to the gitignored mode-`0600` environment artifact;
4. the flow deploys/verifies the environment as part of normal provisioning;
5. if authenticated verification passes, the previous secret is revoked promptly;
6. if verification does not pass, the overlap is intentionally retained and the structured result says so.

Do not hide an `applied-with-verification-gap` result. Treat it as incomplete rotation evidence.

## Consumer-token rotation

Rotate a consumer token when its expiry policy requires it, when compromise is suspected, or when the consumer secret store was exposed. The exact rotation must be rehearsed before cutover.

1. Identify the token id and current consumer from privacy-safe provisioning/control-plane facts. Do not print client secrets.
2. Choose a bounded overlap expiry, normally one hour, and rotate:

   ```sh
   pnpm --dir packages/worker exec cf zero-trust access service-tokens rotate <service-token-id> \
     --body '{"previous_client_secret_expires_at":"<rfc3339-overlap-expiry>"}'
   ```

   The response contains the new client secret. Treat it as secret material immediately.

3. Install the new client id/secret pair in the consumer's existing secret convention. For Werkstatt this is the existing `.env`/`sourceDotenv` convention using `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.
4. Reload or restart the consumer exactly according to that consumer's secret-loading behavior. Verify which process start time picked up the new values.
5. Verify the new credential:

   - authenticated `GET /v1/health` returns HTTP 200;
   - authenticated `GET /v1/capabilities` returns the typed contract;
   - any consumer-specific smoke probe permitted by the current phase succeeds.

6. If verification fails, do not revoke the previous secret. Restore or repair the consumer secret installation first. The previous secret remains valid only until the bounded overlap expiry.
7. After verification passes, revoke the previous secret by setting its expiry to a past timestamp:

   ```sh
   pnpm --dir packages/worker exec cf zero-trust access service-tokens update <service-token-id> \
     --body '{"name":"<existing-token-name>","tags":{"product":"language-tools","environment":"production","consumer":"<consumer>"},"previous_client_secret_expires_at":"<rfc3339-past-timestamp>"}'
   ```

   Preserve the existing name and complete tag set exactly. Do not drop `product`, `environment`, or `consumer` tags: those tags are part of the onboarding/provisioning preservation convention.

8. Verify final state:

   - the new credential still succeeds;
   - the previous credential fails with an Access authentication failure;
   - unrelated consumer/bootstrap credentials are unchanged.

9. Record evidence containing token id, client id if needed, timestamps, status codes, and verification outcome. Never record either secret value.

## Emergency compromise posture

If compromise is active or the secret may already be in use by an unauthorized party, do not wait for the normal overlap. Disable or rotate-and-immediately-revoke the affected credential under explicit operator direction, then verify consumer impact honestly. A short consumer outage is preferable to silent unauthorized use.

## Rotation prohibitions

- Never commit token secrets or local secret artifacts.
- Never place secrets in shell command arguments, runbook examples, issue text, observability evidence, or npm/package artifacts.
- Never rotate worker encryption keys through this runbook. `LANGUAGE_TOOLS_INPUT_KEK` and `LANGUAGE_TOOLS_CACHE_KEY` are a separate protected-state migration topic.
- Never use rotation as a pretext to weaken Access policy scope or add broad identity rules.
