import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, makePlan } from "../scripts/lib/benchmark-testnet/plan.js";
import { afterAction } from "../scripts/lib/benchmark-testnet/execution.js";
import { funding, receiptDetails } from "../scripts/lib/deployment-fees.js";
import type { DeploymentContext } from "../scripts/lib/deployment-network.js";

for (const [name, runs, transactions] of [["pilot", 8, 10], ["benchmark", 96, 264]] as const) {
  test(`Step 5 ${name} matrix counts, amounts, and deterministic unique recipients and IDs`, async () => {
    const cfg = await loadConfig(name);
    const plan = makePlan(cfg, "validation");
    assert.equal(plan.length * 2, runs);
    assert.equal(plan.reduce((n, e) => n + (e.method === "individual" ? e.batch_size : 1), 0) * 2, transactions);
    const payments = plan.flatMap((e) => e.payments);
    assert.equal(new Set(payments.map((p) => p.address)).size, payments.length);
    assert.equal(new Set(payments.map((p) => p.paymentId)).size, payments.length);
    assert.ok(payments.every((p) => p.amount === "10000000"));
    assert.deepEqual(makePlan(cfg, "validation"), plan);
    assert.notEqual(makePlan(cfg, "new-run")[0].payments[0].paymentId, plan[0].payments[0].paymentId);
  });
}

test("Step 5 exact balance arithmetic preserves one base unit of allowance", () => {
  const before = { payer: "30000000", allowance: "20000001",
    recipients: { first: "1000000", second: "1000000" }, processed: { p1: false, p2: false } };
  const output = afterAction(before, {
    name: "batch", type: "payment", to: "executor", data: "0x", count: 2, amount: "10000000",
    recipients: ["first", "second"], payment_ids: ["p1", "p2"],
  });
  assert.deepEqual(output, { payer: "10000000", allowance: "1",
    recipients: { first: "11000000", second: "11000000" }, processed: { p1: true, p2: true } });
});

test("Step 5 Base fee absence blocks funding and keeps incomplete totals null", async () => {
  const hash = "0x" + "12".repeat(32);
  const context = {
    name: "baseSepolia", config: { chainId: 84532, explorer: "https://sepolia.basescan.org" },
    signer: {}, address: "0x0000000000000000000000000000000000000001",
    provider: {
      getFeeData: async () => ({ maxFeePerGas: 10n, maxPriorityFeePerGas: 1n }),
      estimateGas: async () => 100n,
      call: async () => { throw new Error("unavailable"); },
      send: async (method: string) => {
        if (method === "eth_call") throw new Error("unavailable");
        return { transactionHash: hash, blockHash: hash, blockNumber: "0x1", status: "0x1",
          gasUsed: "0x64", effectiveGasPrice: "0x9", l1Fee: "0x5" };
      },
    },
  } as unknown as DeploymentContext;
  const quote = await funding(context, 99999n, [{ name: "test", to: null, data: "0x00", nonce: 0 }]);
  assert.equal(quote.ready, false);
  assert.equal(quote.required_funding_wei, null);
  const receipt = await receiptDetails(context, hash);
  assert.equal(receipt.known_fee_subtotal_wei, "905");
  assert.equal(receipt.operator_fee_wei, null);
  assert.equal(receipt.total_fee_wei, null);
});
