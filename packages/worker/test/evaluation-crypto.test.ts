import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  decryptInputText,
  encryptInputText,
  sha256Hex,
} from "../src/lib/evaluation-crypto.js";

const kek = "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

describe("evaluation input encryption", () => {
  it("round-trips plaintext through the versioned envelope", async () => {
    const plaintext = canonicalJson({ secret: "checked text", nested: [1, 2] });
    const inputDigest = `sha256:${await sha256Hex(plaintext)}`;
    const envelope = await encryptInputText({
      plaintext,
      evaluationId: "eval_test",
      inputDigest,
      kekMaterial: kek,
    });

    expect(envelope.schema).toBe("language-tools/encrypted-input@1");
    expect(envelope.payload.ciphertext).not.toContain("checked text");
    await expect(
      decryptInputText({
        envelope,
        evaluationId: "eval_test",
        inputDigest,
        kekMaterial: kek,
      }),
    ).resolves.toBe(plaintext);
  });

  it("fails closed when the evaluation identity is swapped", async () => {
    const plaintext = "sensitive input";
    const inputDigest = `sha256:${await sha256Hex(plaintext)}`;
    const envelope = await encryptInputText({
      plaintext,
      evaluationId: "eval_test",
      inputDigest,
      kekMaterial: kek,
    });

    await expect(
      decryptInputText({
        envelope,
        evaluationId: "eval_other",
        inputDigest,
        kekMaterial: kek,
      }),
    ).rejects.toThrow();
  });
});
