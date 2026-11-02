/**
 * Koios `/submittx` must receive the transaction as BYTES.
 *
 * 2026-10-18, ADA to LTC through NEAR Intents, verbatim from the confirm
 * dialog:
 *
 *   Koios submit failed (HTTP 400): {"contents":["DecoderErrorDeserialiseFailure
 *   \"Shelley Tx\" (DeserialiseFailure 0 \"expected list len or indef\")", ...
 *
 * `submitTx` put the transaction's HEX TEXT in `body` with
 * `Content-Type: application/cbor`. The proxy sent it as a UTF-8 string, so the
 * first byte on the wire was 0x38 ('8') instead of 0x84 (CBOR array(4)), and
 * the decoder failed at offset 0. Posting a dummy transaction both ways
 * against the live endpoint showed the split: raw bytes reached ledger
 * validation, hex text died in the decoder. The code's own comment claimed
 * Koios "decodes either way" and nothing exercised the claim.
 *
 * The mock below stands in for the proxy, so what this pins is what
 * `submitTx` ASKS the proxy to send: the bytes' hex in `bodyHex` (which the
 * backend decodes, see `http_proxy.rs::body_hex_tests`) and nothing in `body`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<Record<string, unknown>> = [];
vi.mock("./_proxy", () => ({
  proxyGetJson: vi.fn(),
  proxyPostJson: vi.fn(),
  httpProxyCall: vi.fn(async (opts: Record<string, unknown>) => {
    calls.push(opts);
    return { status: 202, body: '"abc123"', headers: [] };
  }),
}));

import { submitTx } from "./cardano-koios";

beforeEach(() => {
  calls.length = 0;
});

describe("Koios submitTx", () => {
  it("hands the proxy the transaction as bodyHex, never as text in body", async () => {
    const tx = new Uint8Array([0x84, 0xa3, 0x00, 0x81, 0xff]);
    await submitTx(tx);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.method).toBe("POST");
    expect(call.bodyHex).toBe("84a30081ff");
    // A string `body` is sent as text; hex there is what Koios rejected.
    expect(call.body).toBeUndefined();
    expect((call.headers as Record<string, string>)["Content-Type"]).toBe("application/cbor");
  });

  it("zero-pads every byte, so the hex decodes to the same bytes", async () => {
    await submitTx(new Uint8Array([0x00, 0x01, 0x0a]));
    expect(calls[0].bodyHex).toBe("00010a");
  });
});
