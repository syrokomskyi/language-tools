import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  createWrappedInputKey,
  decryptPayloadWithDek,
  encryptPayloadWithDek,
  evaluationPayloadAad,
  sha256Hex,
  unwrapInputKey,
} from "../src/lib/evaluation-crypto.js";

const kek = "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

describe("evaluation payload encryption", () => {
  it("wraps a random input key and round-trips an authenticated payload", async () => {
    const plaintext = canonicalJson({ secret: "checked text", nested: [1, 2] });
    const inputDigest = `sha256:${await sha256Hex(plaintext)}`;
    const { dekBytes, keyWrap } = await createWrappedInputKey(kek);
    const aad = evaluationPayloadAad({
      purpose: "input-chunk",
      evaluationId: "eval_test",
      inputDigest,
      chunkIndex: 0,
    });
    const payload = await encryptPayloadWithDek({ plaintext, dekBytes, aad });

    expect(payload.schema).toBe("language-tools/encrypted-payload@1");
    expect(payload.ciphertext).not.toContain("checked text");
    const unwrappedDek = await unwrapInputKey({ keyWrap, kekMaterial: kek });
    await expect(decryptPayloadWithDek({ payload, dekBytes: unwrappedDek, aad })).resolves.toBe(
      plaintext,
    );
  });

  it("fails closed when the evaluation identity or chunk identity is swapped", async () => {
    const plaintext = "sensitive input";
    const inputDigest = `sha256:${await sha256Hex(plaintext)}`;
    const { dekBytes } = await createWrappedInputKey(kek);
    const payload = await encryptPayloadWithDek({
      plaintext,
      dekBytes,
      aad: evaluationPayloadAad({
        purpose: "input-chunk",
        evaluationId: "eval_test",
        inputDigest,
        chunkIndex: 0,
      }),
    });

    await expect(
      decryptPayloadWithDek({
        payload,
        dekBytes,
        aad: evaluationPayloadAad({
          purpose: "input-chunk",
          evaluationId: "eval_other",
          inputDigest,
          chunkIndex: 0,
        }),
      }),
    ).rejects.toThrow();
    await expect(
      decryptPayloadWithDek({
        payload,
        dekBytes,
        aad: evaluationPayloadAad({
          purpose: "input-chunk",
          evaluationId: "eval_test",
          inputDigest,
          chunkIndex: 1,
        }),
      }),
    ).rejects.toThrow();
  });

  it("rejects malformed versioned key material instead of rotating silently", async () => {
    await expect(createWrappedInputKey("v1.not-a-key")).rejects.toThrow();
    await expect(
      createWrappedInputKey("v2.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="),
    ).rejects.toThrow();
  });
});
