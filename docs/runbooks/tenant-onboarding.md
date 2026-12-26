# Tenant and consumer onboarding runbook

Status: binding onboarding doctrine for the first production consumer lane. It does not by itself authorize consumer cutover.

## Binding first-consumer facts

- First consumer: Werkstatt.
- First production site tenant namespace: `warpgogol.com`.
- Tenant model: one tenant namespace per site.
- dp7 onboarding is deferred and must not be added as a hidden side effect.
- Production Werkstatt must use a distinct Cloudflare Access service token.
- Development, probe, measurement, and provisioning credentials are forbidden as production runtime consumer credentials.

## Tenant namespace rules

`tenantNamespace` is explicit typed input and part of the Language Tools isolation key together with the authenticated Access consumer identity.

Rules:

1. Use the lowercase canonical site hostname as the namespace when one exists, for example `warpgogol.com`.
2. Use one namespace per site. Never combine multiple sites into one evaluation merely to batch work.
3. Do not use measurement/probe namespaces for production editorial traffic.
4. Do not treat namespace alone as an authorization boundary. The service derives tenant scope from both the verified Access consumer identity and the supplied namespace.
5. A consumer must not reuse another consumer's service token to workaround missing onboarding.
6. Namespace changes are a cache/evidence partition change, not a cosmetic rename.

## Service-token naming and tags

The product bootstrap/provisioning token is environment-scoped:

- development: `language-tools-dev-consumer`;
- production: `language-tools-consumer`.

Consumer runtime tokens must be distinct. The first intended production consumer token is:

```text
name: language-tools-prod-werkstatt
tags:
  product: language-tools
  environment: production
  consumer: werkstatt
```

Correctly named/tagged consumer tokens are preserved in the exact Service Auth policy once they have been explicitly authorized. A consumer token without these tags is not part of the supported onboarding convention and may be treated as drift. Tagging a token alone never authorizes it: first authorization requires an explicit token id input.

## Secret storage convention

Werkstatt must reuse its existing `.env`/`sourceDotenv` secret convention for:

```text
CF_ACCESS_CLIENT_ID
CF_ACCESS_CLIENT_SECRET
```

Do not invent a second secret store in the consumer. Do not commit these values. Do not copy provisioning artifacts into the consumer repository.

## Production onboarding procedure

Perform this only in the explicitly authorized Werkstatt shadow/production lane, not as a side effect of Language Tools development.

1. Confirm the production Worker refresh and migration prerequisites in the adoption program are complete.
2. Confirm the exact tenant namespace for the site, initially `warpgogol.com`.
3. Create the distinct consumer service token. Mechanical command shape:

   ```sh
   umask 077
   pnpm --dir packages/worker exec cf zero-trust access service-tokens create \
     --body '{"name":"language-tools-prod-werkstatt","duration":"8760h","tags":{"product":"language-tools","environment":"production","consumer":"werkstatt"}}' \
     > artifacts/provisioning/prod-werkstatt-service-token.create.json
   chmod 600 artifacts/provisioning/prod-werkstatt-service-token.create.json
   ```

   The response contains the client secret and must be treated as a secret artifact. Copy the values into the consumer secret convention and then handle the local artifact according to the operator-approved secret-retention procedure. Never print or commit the secret.

4. Add the token to the exact production Service Auth policy. The supported product-owned path is to review drift and run the provisioning apply flow deliberately with the new token's UUID `id` (not its `client_id`) as an explicit authorization input, normally with `--no-deploy` when no Worker redeploy is intended:

   ```sh
   pnpm provision:prod -- --apply --reconcile --no-deploy \
     --consumer-token-id <service-token-uuid>
   ```

   `--reconcile` is not a routine flag. Review the reported remote drift first. `--no-deploy` still checks/applies pending D1 migrations; use it only when that migration behavior is appropriate for the current authorized phase. The implementation authorizes the explicitly passed token only if it is enabled, uses the `language-tools-prod-*` naming convention, and carries the exact `product`/`environment`/`consumer` tag convention. Once present in the policy, compliant consumer tokens are preserved by later reconciliation.

5. Install `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in Werkstatt through its existing secret convention.
6. Verify negative authentication: an unauthenticated request to `https://language.warpgogol.com/v1/health` must not return application health.
7. Verify positive authentication: the new token must return HTTP 200 for `/v1/health` and a typed `/v1/capabilities` document.
8. Verify consumer isolation with a small synthetic check or shadow evaluation in the correct tenant namespace. Do not use production editorial plaintext for the first smoke.
9. Record only ids, timestamps, status codes, schema facts, digests, and counts in evidence. Never record client secrets, checked plaintext, or raw observability payloads.
10. Only then proceed to the separately authorized shadow evaluation/cutover steps.

## Offboarding or credential compromise

If a consumer credential is compromised or onboarding is rolled back:

1. disable or delete only the affected consumer token under explicit operator direction;
2. verify that it no longer authenticates;
3. verify that unrelated tokens still authenticate;
4. preserve audit facts without secrets;
5. do not disable the product bootstrap/provisioning token unless the entire environment is being deliberately decommissioned under a separate approval.
