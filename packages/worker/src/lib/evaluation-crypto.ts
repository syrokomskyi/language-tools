const ENVELOPE_SCHEMA = "language-tools/encrypted-input@1";
export const INPUT_BUNDLE_ENVELOPE_SCHEMA = "language-tools/encrypted-input-bundle@1";
const KEY_WRAP_AAD = "language-tools/input-key-wrap@1";
const EPHEMERAL_PAYLOAD_AAD_SCHEMA = "language-tools/ephemeral-payload-aad@1";
const INPUT_BUNDLE_PAYLOAD_AAD_SCHEMA = "language-tools/input-bundle-payload-aad@1";
const KEY_VERSION = "v1";

export type EncryptedInputEnvelope = {
  schema: typeof ENVELOPE_SCHEMA;
  kekVersion: typeof KEY_VERSION;
  keyWrap: {
    nonce: string;
    wrappedDek: string;
  };
  payload: {
    nonce: string;
    ciphertext: string;
  };
};

export type WrappedInputKey = {
  nonce: string;
  wrappedDek: string;
};

export type EncryptedInputBundleEnvelope = {
  schema: typeof INPUT_BUNDLE_ENVELOPE_SCHEMA;
  kekVersion: typeof KEY_VERSION;
  artifactId: string;
  keyWrap: {
    nonce: string;
    wrappedDek: string;
  };
  payload: {
    nonce: string;
    ciphertext: string;
  };
};

export type EncryptedPayload = {
  schema: "language-tools/encrypted-payload@1";
  nonce: string;
  ciphertext: string;
};

export type EvaluationPayloadPurpose = "input-control" | "input-chunk" | "chunk-result";

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function parseVersionedKeyBytes(material: string, keyName: string): Uint8Array<ArrayBuffer> {
  const [version, encoded] = material.split(".", 2);
  if (version !== KEY_VERSION || !encoded) {
    throw new Error(`${keyName} must use versioned v1.<base64> material`);
  }
  const bytes = base64ToBytes(encoded);
  if (bytes.byteLength !== 32) {
    throw new Error(`${keyName} must decode to 32 bytes`);
  }
  return bytes;
}

export async function deriveHkdfSha256Bytes(options: {
  keyBytes: Uint8Array<ArrayBuffer>;
  salt: string;
  info: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", options.keyBytes, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new TextEncoder().encode(options.salt) as BufferSource,
        info: new TextEncoder().encode(options.info) as BufferSource,
      },
      key,
      256,
    ),
  );
}

export async function hmacSha256Bytes(
  keyBytes: Uint8Array<ArrayBuffer>,
  value: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value) as BufferSource),
  );
}

export async function hmacSha256Hex(
  keyBytes: Uint8Array<ArrayBuffer>,
  value: string,
): Promise<string> {
  const signature = await hmacSha256Bytes(keyBytes, value);
  return [...signature].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createWrappedInputKey(kekMaterial: string): Promise<{
  dekBytes: Uint8Array<ArrayBuffer>;
  keyWrap: WrappedInputKey;
}> {
  const kek = await importKek(kekMaterial);
  const dekBytes = crypto.getRandomValues(new Uint8Array(32));
  const wrapNonce = crypto.getRandomValues(new Uint8Array(12));
  const wrappedDek = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: wrapNonce,
        additionalData: new TextEncoder().encode(KEY_WRAP_AAD),
      },
      kek,
      dekBytes,
    ),
  );
  return {
    dekBytes,
    keyWrap: {
      nonce: bytesToBase64(wrapNonce),
      wrappedDek: bytesToBase64(wrappedDek),
    },
  };
}

export async function unwrapInputKey(options: {
  keyWrap: WrappedInputKey;
  kekMaterial: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  const kek = await importKek(options.kekMaterial);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: base64ToBytes(options.keyWrap.nonce),
        additionalData: new TextEncoder().encode(KEY_WRAP_AAD),
      },
      kek,
      base64ToBytes(options.keyWrap.wrappedDek),
    ),
  );
}

export function evaluationPayloadAad(options: {
  purpose: EvaluationPayloadPurpose;
  evaluationId: string;
  inputDigest: string;
  chunkIndex?: number;
}): string {
  return [
    EPHEMERAL_PAYLOAD_AAD_SCHEMA,
    options.purpose,
    options.evaluationId,
    options.inputDigest,
    options.chunkIndex === undefined ? "-" : String(options.chunkIndex),
  ].join("\u001f");
}

export function inputBundlePayloadAad(options: {
  artifactId: string;
  bundleDigest: string;
}): string {
  return [INPUT_BUNDLE_PAYLOAD_AAD_SCHEMA, options.artifactId, options.bundleDigest].join("\u001f");
}

export async function encryptPayloadWithDek(options: {
  plaintext: string;
  dekBytes: Uint8Array<ArrayBuffer>;
  aad: string;
}): Promise<EncryptedPayload> {
  const dek = await crypto.subtle.importKey("raw", options.dekBytes, { name: "AES-GCM" }, false, [
    "encrypt",
  ]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: new TextEncoder().encode(options.aad),
      },
      dek,
      new TextEncoder().encode(options.plaintext),
    ),
  );
  return {
    schema: "language-tools/encrypted-payload@1",
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(ciphertext),
  };
}

export async function decryptPayloadWithDek(options: {
  payload: unknown;
  dekBytes: Uint8Array<ArrayBuffer>;
  aad: string;
}): Promise<string> {
  const payload = parseEncryptedPayload(options.payload);
  const dek = await crypto.subtle.importKey("raw", options.dekBytes, { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: base64ToBytes(payload.nonce),
      additionalData: new TextEncoder().encode(options.aad),
    },
    dek,
    base64ToBytes(payload.ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}

function parseEncryptedPayload(value: unknown): EncryptedPayload {
  const payload = value as Partial<EncryptedPayload> | undefined;
  if (
    !payload ||
    payload.schema !== "language-tools/encrypted-payload@1" ||
    typeof payload.nonce !== "string" ||
    typeof payload.ciphertext !== "string"
  ) {
    throw new Error("encrypted payload envelope is invalid or unsupported");
  }
  return payload as EncryptedPayload;
}

async function importKek(material: string): Promise<CryptoKey> {
  const bytes = parseVersionedKeyBytes(material, "input KEK");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
