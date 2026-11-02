/**
 * 2026-10-09 incident: "dogecoin account scan incomplete (20 probed)".
 * Blockchair (430) and BlockCypher (429) both refused the operator's IP, and
 * they were the only DOGE address-probe sources, so every probe threw.
 * These pin that a Bitcore-only world still yields a complete probe, and that
 * a failed gate probe no longer starts a ~40-request walk.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/tauri", () => ({
  invoke: (cmd: string, args: unknown) => (globalThis as any).__utxoFakeInvoke(cmd, args),
}));

import { dogeUtxoAccounts } from "./doge-wallet";

const ADDR = "D8RBirexN99xm2qNxApiC7rBQS5U6CZrj3";

/** Stub the proxy; `handler` returns [status, body] per requested URL. */
function stubProxy(handler: (url: string) => [number, unknown]) {
  const urls: string[] = [];
  vi.stubGlobal("__utxoFakeInvoke", async (_cmd: string, args: { url: string }) => {
    urls.push(args.url);
    const [status, body] = handler(args.url);
    return { status, body: JSON.stringify(body), headers: [] };
  });
  return urls;
}

afterEach(() => vi.unstubAllGlobals());

describe("DOGE address probe with Blockchair + BlockCypher refusing", () => {
  it("an address with no coins is unused/0 from ONE bitcore request", async () => {
    const urls = stubProxy((u) =>
      u.includes("bitcore.io") ? [200, []] : [u.includes("blockchair") ? 430 : 429, { error: "refused" }],
    );
    const r = await dogeUtxoAccounts[0].probe(ADDR);
    expect(r).toEqual({ balanceSat: 0, used: false });
    expect(urls.filter((u) => u.includes("bitcore.io"))).toHaveLength(1);
  });

  it("an address with coins is used, with bitcore's balance", async () => {
    stubProxy((u) =>
      u.includes("/txs") ? [200, [{ mintTxid: "aa", value: 4600000000 }]]
      : u.includes("bitcore.io") ? [200, { confirmed: 4600000000, unconfirmed: 0, balance: 4600000000 }]
      : [429, { error: "refused" }],
    );
    expect(await dogeUtxoAccounts[0].probe(ADDR)).toEqual({ balanceSat: 4600000000, used: true });
  });

  it("every source refusing still THROWS — an outage is never a zero", async () => {
    stubProxy(() => [429, { error: "refused" }]);
    await expect(dogeUtxoAccounts[0].probe(ADDR)).rejects.toThrow();
  });
});
