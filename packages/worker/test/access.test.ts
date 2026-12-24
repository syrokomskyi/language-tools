import { describe, expect, it } from "vitest";
import { authenticateServiceConsumer } from "../src/lib/access.js";

function localAccessContext(identity?: Record<string, unknown>): ExecutionContext {
  return {
    access: {
      aud: "local-language-tools-dev",
      getIdentity: async () => identity,
    },
  } as unknown as ExecutionContext;
}

describe("authenticateServiceConsumer local simulation", () => {
  it("accepts the configured local service-token identity", async () => {
    const consumer = await authenticateServiceConsumer(
      new Request("https://local.test/v1/health"),
      {} as Env,
      localAccessContext({
        service_token_id: "local-service-token.access",
        service_token_status: true,
      }),
    );

    expect(consumer.accessConsumerId).toBe("local-service-token.access");
  });

  it("rejects a missing Access context without a JWT header", async () => {
    await expect(
      authenticateServiceConsumer(
        new Request("https://local.test/v1/health"),
        {} as Env,
        {} as ExecutionContext,
      ),
    ).rejects.toMatchObject({
      status: 401,
      code: "unauthenticated",
    });
  });

  it("rejects a local browser-like identity", async () => {
    await expect(
      authenticateServiceConsumer(
        new Request("https://local.test/v1/health"),
        {} as Env,
        localAccessContext({ email: "person@example.com" }),
      ),
    ).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
  });

  it("fails closed when a JWT is present but validation is not configured", async () => {
    await expect(
      authenticateServiceConsumer(
        new Request("https://local.test/v1/health", {
          headers: { "cf-access-jwt-assertion": "header.payload.signature" },
        }),
        { LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN: "", LANGUAGE_TOOLS_ACCESS_POLICY_AUD: "" } as Env,
        localAccessContext({
          service_token_id: "token.access",
          service_token_status: true,
        }),
      ),
    ).rejects.toMatchObject({
      status: 500,
      code: "access_misconfigured",
    });
  });
});
