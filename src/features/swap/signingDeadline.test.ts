/**
 * The deposit-window gate must be fed the deadline THIS WALLET asked for, not
 * the 72-hour-later one 1Click puts in the response.
 *
 * 2026-10-18, the confirm dialog for ADA to LTC, verbatim:
 *
 *   DEPOSIT BY   05:51 PM (4349 min to sign)
 *
 * The Cardano window is 45 minutes (`INTENTS_DEPOSIT_WINDOWS.cardano`: request
 * 45, landing 15), so the honest figure was about 30. 4349 is 72 h plus the
 * remaining half hour. Measured 2026-10-20 against the live API: the response's
 * `quote.deadline` is the request's `deadline` + exactly 72 h, for ADA to LTC
 * and for LTC to BTC (see `signingDeadline`'s doc comment for the numbers).
 *
 * The earlier check passed `intentsQuote.deadline ?? request.deadline`, so for
 * any real quote it measured against the response and the gate could not fail:
 * the shape CLAUDE.md names, a check that cannot fail for the reason it is run.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertDepositWindowOpen,
  depositWindowMinutesLeft,
  IntentsQuoteExpiredError,
  signingDeadline,
} from "./intents-quote-binding";

// Measured 2026-10-20 (UTC): a Cardano request for 45 minutes and what came back.
const REQUEST_ADA_LTC = "2026-10-20T15:41:22.863Z";
const RESPONSE_ADA_LTC = "2026-10-23T15:41:22.863Z";
const SENT_AT = Date.parse("2026-10-20T14:56:22.863Z");

describe("signingDeadline", () => {
  it("picks the request's deadline over the response's 72-hour-later one", () => {
    expect(signingDeadline(RESPONSE_ADA_LTC, REQUEST_ADA_LTC)).toBe(REQUEST_ADA_LTC);
    expect(signingDeadline(REQUEST_ADA_LTC, RESPONSE_ADA_LTC)).toBe(REQUEST_ADA_LTC);
  });

  it("makes the Cardano window about 30 minutes, not 4349", () => {
    const left = depositWindowMinutesLeft({
      deadline: signingDeadline(RESPONSE_ADA_LTC, REQUEST_ADA_LTC),
      chainKind: "CARDANO",
      nowMs: SENT_AT,
    });
    expect(left).toBeCloseTo(30, 0);
    // The old input, for contrast: what the dialog printed.
    const old = depositWindowMinutesLeft({ deadline: RESPONSE_ADA_LTC, chainKind: "CARDANO", nowMs: SENT_AT });
    expect(Math.floor(old!)).toBe(4350);
  });

  it("refuses to sign a quote past its real window, which the old input never did", () => {
    const lateNow = Date.parse(REQUEST_ADA_LTC) - 5 * 60_000; // 5 min left, 15 needed to land
    expect(() =>
      assertDepositWindowOpen({
        deadline: signingDeadline(RESPONSE_ADA_LTC, REQUEST_ADA_LTC),
        chainKind: "CARDANO",
        nowMs: lateNow,
        ticker: "ADA",
      }),
    ).toThrow(IntentsQuoteExpiredError);
    // The same moment against the response's deadline passes: the gate was blind.
    expect(() =>
      assertDepositWindowOpen({ deadline: RESPONSE_ADA_LTC, chainKind: "CARDANO", nowMs: lateNow, ticker: "ADA" }),
    ).not.toThrow();
  });

  it("falls back to whichever deadline reads, and never invents one", () => {
    expect(signingDeadline(undefined, REQUEST_ADA_LTC)).toBe(REQUEST_ADA_LTC);
    expect(signingDeadline(RESPONSE_ADA_LTC, undefined)).toBe(RESPONSE_ADA_LTC);
    expect(signingDeadline("not a date", REQUEST_ADA_LTC)).toBe(REQUEST_ADA_LTC);
    expect(signingDeadline(undefined, undefined)).toBeUndefined();
    // Neither reads: the raw value goes on, so the gate's own refusal applies.
    expect(signingDeadline("garbage", undefined)).toBe("garbage");
    expect(
      depositWindowMinutesLeft({ deadline: signingDeadline("garbage", undefined), chainKind: "LTC", nowMs: SENT_AT }),
    ).toBeNull();
  });
});

describe("both call sites use it", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  it("the executor's F4 gate is fed signingDeadline, not the bare response value", () => {
    const src = read("./swap-execute.ts");
    expect(src).toContain("signingDeadline(input.intentsQuote.deadline, input.quoteRequest.deadline)");
    expect(src).not.toContain("deadline: input.intentsQuote.deadline ?? input.quoteRequest.deadline");
  });

  it("the confirm dialog's window and 'deposit by' line use it", () => {
    const src = read("./SwapConfirmModal.tsx");
    expect(src).toContain("signingDeadline(q.intentsQuote?.deadline, q.intentsRequest?.deadline)");
    expect(src).toContain("formatDepositWindow(signBy, windowLeft)");
    expect(src).not.toContain("formatDepositWindow(depositDeadline, windowLeft)");
  });
});
