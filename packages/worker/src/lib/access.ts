import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { serviceError } from "./service-error.js";

const LOCAL_SIMULATED_ACCESS_AUD = "local-language-tools-dev";
const jwksByTeamDomain = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export type AccessConsumer = {
  accessConsumerId: string;
  aud?: string;
};

export async function authenticateServiceConsumer(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<AccessConsumer> {
  const token = request.headers.get("cf-access-jwt-assertion");

  if (!token) {
    return authenticateLocalSimulation(ctx);
  }

  const teamDomain = normalizeTeamDomain(env.LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN);
  const policyAud = env.LANGUAGE_TOOLS_ACCESS_POLICY_AUD;
  if (!teamDomain || !policyAud) {
    throw serviceError(
      500,
      "access_misconfigured",
      "Access JWT validation is required but LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN or LANGUAGE_TOOLS_ACCESS_POLICY_AUD is not configured.",
    );
  }

  const payload = await verifyAccessJwt(token, teamDomain, policyAud);
  const commonName = serviceTokenCommonName(payload);
  if (!commonName) {
    throw serviceError(
      403,
      "forbidden",
      "Language Tools requires Cloudflare Access service-token authentication.",
      false,
      { reason: "service_token_claims_missing" },
    );
  }

  const identity = await readAccessIdentity(ctx);
  if (identity) {
    const identityTokenId =
      stringValue(identity.service_token_id) ?? stringValue(identity.common_name);
    if (identityTokenId && identityTokenId !== commonName) {
      throw serviceError(
        403,
        "forbidden",
        "Cloudflare Access identity does not match the verified service-token JWT.",
        false,
        { reason: "service_token_identity_mismatch" },
      );
    }
    if (identity.service_token_status === false) {
      throw serviceError(
        403,
        "forbidden",
        "Language Tools requires Cloudflare Access service-token authentication.",
        false,
        { reason: "service_token_status_false" },
      );
    }
  }

  if (ctx.access?.aud && !audienceMatches(payload.aud, ctx.access.aud)) {
    throw serviceError(
      403,
      "forbidden",
      "Cloudflare Access application audience does not match the verified JWT.",
      false,
      { reason: "access_audience_mismatch" },
    );
  }

  return {
    accessConsumerId: commonName,
    aud: ctx.access?.aud,
  };
}

async function authenticateLocalSimulation(ctx: ExecutionContext): Promise<AccessConsumer> {
  if (!ctx.access || ctx.access.aud !== LOCAL_SIMULATED_ACCESS_AUD) {
    throw serviceError(
      401,
      "unauthenticated",
      "Cloudflare Access service authentication and a Cf-Access-Jwt-Assertion header are required.",
    );
  }

  const identity = await readAccessIdentity(ctx);
  const serviceTokenId = identity
    ? (stringValue(identity.service_token_id) ?? stringValue(identity.common_name))
    : undefined;
  if (!serviceTokenId || identity?.service_token_status !== true) {
    throw serviceError(
      403,
      "forbidden",
      "Language Tools requires a simulated service-token identity in local development.",
      false,
      { reason: "local_service_token_identity_missing" },
    );
  }

  return {
    accessConsumerId: serviceTokenId,
    aud: ctx.access?.aud,
  };
}

async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  policyAud: string,
): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(token, remoteJwks(teamDomain), {
      issuer: teamDomain,
      audience: policyAud,
      algorithms: ["RS256"],
    });
    return payload;
  } catch {
    throw serviceError(401, "unauthenticated", "Cloudflare Access JWT validation failed.");
  }
}

function remoteJwks(teamDomain: string) {
  let jwks = jwksByTeamDomain.get(teamDomain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    jwksByTeamDomain.set(teamDomain, jwks);
  }
  return jwks;
}

export function serviceTokenCommonName(payload: JWTPayload): string | undefined {
  if (
    payload.type !== "app" ||
    (payload.sub !== undefined && payload.sub !== "") ||
    payload.email !== undefined
  ) {
    return undefined;
  }
  return typeof payload.common_name === "string" &&
    payload.common_name.length > 0 &&
    payload.common_name.length <= 256
    ? payload.common_name
    : undefined;
}

async function readAccessIdentity(
  ctx: ExecutionContext,
): Promise<Record<string, unknown> | undefined> {
  try {
    const identity = await ctx.access?.getIdentity();
    return isRecord(identity) ? identity : undefined;
  } catch {
    return undefined;
  }
}

function normalizeTeamDomain(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.endsWith("/") ? value.slice(0, -1) : value;
  return /^https:\/\/[a-z0-9][a-z0-9.-]*\.cloudflareaccess\.com$/.test(normalized)
    ? normalized
    : undefined;
}

function audienceMatches(aud: JWTPayload["aud"], expected: string): boolean {
  return Array.isArray(aud) ? aud.includes(expected) : aud === expected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
