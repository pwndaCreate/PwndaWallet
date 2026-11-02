/**
 * The MIN button's failure toast must say what NEAR said, not the proxy
 * envelope around it.
 *
 * 2026-10-18, AVAX to POL, verbatim from the operator's screenshot:
 *
 *   NEAR Intents did not quote AVAX → POL at any size up to 4.01421604 AVAX.
 *   NEAR said: proxy returned 400: {"error":"UPSTREAM","message":"Upstream API
 *   request failed","upstreamStatus":400,"upstreamMessage":"Quoting for this
 *   pair is not available","requestId":"30c4c9b8543fa5de8c2e8e0af6d3e"}
 *
 * `SwapForm.handleProbeMin` strips a "Quote request rejected by upstream: "
 * prefix, which only `humanizeError` adds. The probe's own error text
 * (`lastError`) never went through it, so the envelope reached the user. The
 * 2026-09-09 fix taught `humanizeError` the shape; this path was missed.
 */
import { describe, expect, it } from "vitest";
import { probeDetailText } from "./useSwapQuote";

const AVAX_POL_ENVELOPE =
  'proxy returned 400: {"error":"UPSTREAM","message":"Upstream API request failed","upstreamStatus":400,"upstreamMessage":"Quoting for this pair is not available","requestId":"30c4c9b8543fa5de8c2e8e0af6d3e"}';

describe("probeDetailText", () => {
  it("unwraps the verbatim 2026-10-18 AVAX to POL envelope to NEAR's own sentence", () => {
    expect(probeDetailText(AVAX_POL_ENVELOPE)).toBe("Quoting for this pair is not available");
  });

  it("never lets the envelope's bookkeeping through", () => {
    const out = probeDetailText(AVAX_POL_ENVELOPE);
    for (const noise of ["proxy returned", "UPSTREAM", "requestId", "{"]) {
      expect(out).not.toContain(noise);
    }
  });

  it("leaves a message that has no envelope exactly as it was", () => {
    expect(probeDetailText("no size to search from — enter an amount or fund the wallet")).toBe(
      "no size to search from — enter an amount or fund the wallet",
    );
    expect(probeDetailText("Amount is too low for bridge, try at least 6400")).toBe(
      "Amount is too low for bridge, try at least 6400",
    );
  });
});
