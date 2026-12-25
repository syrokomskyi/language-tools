const ENVELOPE_SCHEMA = "language-tools/encrypted-input@1";
const KEY_WRAP_AAD = "language-tools/input-key-wrap@1";
const PAYLOAD_AAD_SCHEMA = "language-tools/input-payload-aad@1";
const KEK_VERSION = "v1";

export type EncryptedInputEnvelope = {
  schema: typeof ENVELOPE_SCHEMA;
  kekVersion: typeof KEK_VERSION;
  keyWrap: {
    nonce: string;
    wrappedDek: string;
  };
  payload: {
    nonce: string;
    ciphertext: string;
  };
};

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

export async function encryptInputText(options: {
  plaintext: string;
  evaluationId: string;
  inputDigest: string;
  kekMaterial: string;
}): Promise<EncryptedInputEnvelope> {
  const kek = await importKek(options.kekMaterial);
  const dekBytes = crypto.getRandomValues(new Uint8Array(32));
  const dek = await crypto.subtle.importKey("raw", dekBytes, { name: "AES-GCM" }, false, [
    "encrypt",
  ]);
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

  const payloadNonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: payloadNonce,
        additionalData: new TextEncoder().encode(
          payloadAad(options.evaluationId, options.inputDigest),
        ),
      },
      dek,
      new TextEncoder().encode(options.plaintext),
    ),
  );

  return {
    schema: ENVELOPE_SCHEMA,
    kekVersion: KEK_VERSION,
    keyWrap: {
      nonce: bytesToBase64(wrapNonce),
      wrappedDek: bytesToBase64(wrappedDek),
    },
    payload: {
      nonce: bytesToBase64(payloadNonce),
      ciphertext: bytesToBase64(ciphertext),
    },
  };
}

export async function decryptInputText(options: {
  envelope: unknown;
  evaluationId: string;
  inputDigest: string;
  kekMaterial: string;
}): Promise<string> {
  const envelope = parseEnvelope(options.envelope);
  const kek = await importKek(options.kekMaterial);
  const wrappedDek = base64ToBytes(envelope.keyWrap.wrappedDek);
  const wrapNonce = base64ToBytes(envelope.keyWrap.nonce);
  const dekBytes = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: wrapNonce,
        additionalData: new TextEncoder().encode(KEY_WRAP_AAD),
      },
      kek,
      wrappedDek,
    ),
  );
  const dek = await crypto.subtle.importKey("raw", dekBytes, { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: base64ToBytes(envelope.payload.nonce),
      additionalData: new TextEncoder().encode(
        payloadAad(options.evaluationId, options.inputDigest),
      ),
    },
    dek,
    base64ToBytes(envelope.payload.ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}

function parseEnvelope(value: unknown): EncryptedInputEnvelope {
  const envelope = value as Partial<EncryptedInputEnvelope> | undefined;
  if (
    !envelope ||
    envelope.schema !== ENVELOPE_SCHEMA ||
    envelope.kekVersion !== KEK_VERSION ||
    typeof envelope.keyWrap?.nonce !== "string" ||
    typeof envelope.keyWrap.wrappedDek !== "string" ||
    typeof envelope.payload?.nonce !== "string" ||
    typeof envelope.payload.ciphertext !== "string"
  ) {
    throw new Error("encrypted input envelope is invalid or unsupported");
  }
  return envelope as EncryptedInputEnvelope;
}

async function importKek(material: string): Promise<CryptoKey> {
  const [version, encoded] = material.split(".", 2);
  if (version !== KEK_VERSION || !encoded) {
    throw new Error("input KEK must use versioned v1.<base64> material");
  }
  const bytes = base64ToBytes(encoded);
  if (bytes.byteLength !== 32) {
    throw new Error("input KEK must decode to 32 bytes");
  }
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function payloadAad(evaluationId: string, inputDigest: string): string {
  return [PAYLOAD_AAD_SCHEMA, evaluationId, inputDigest].join("\u001f");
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
