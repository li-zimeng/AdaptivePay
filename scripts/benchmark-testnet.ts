import { join } from "node:path";
import { command, check } from "./lib/deployment-network.js";
import { buildIdentity, deploy, recordDirectory } from "./lib/deployment.js";
import { bind } from "./lib/benchmark-testnet/execution.js";
import { loadConfig, uint } from "./lib/benchmark-testnet/plan.js";
import { execute, withBenchmarkLock } from "./lib/benchmark-testnet/runner.js";
import { readRecord, saveRecord } from "./lib/deployment-journal.js";

await command("benchmark", async (ctx) => {
  check(ctx.name !== "localhost", "Use hardhat for local integration, or select one of the two public testnets.");
  const directory = await recordDirectory(ctx, ctx.name === "hardhat");
  if (ctx.name === "hardhat") await deploy(ctx, directory, await buildIdentity());
  const bound = await bind(ctx, directory);
  const config = await loadConfig(process.env.ADAPTIVEPAY_BENCHMARK_CONFIG ?? (ctx.name === "hardhat" ? "benchmark" : "pilot"));
  const run = process.env.ADAPTIVEPAY_BENCHMARK_RUN_ID ?? (ctx.name === "hardhat" ? "local-integration" : "");
  check(/^[a-zA-Z0-9_-]{1,64}$/.test(run), "Set a unique ADAPTIVEPAY_BENCHMARK_RUN_ID.");
  const capVar = ctx.name === "sepolia" ? "ADAPTIVEPAY_SEPOLIA_MAX_FEE_WEI" : "ADAPTIVEPAY_BASE_MAX_FEE_WEI";
  const cap = uint(ctx.config.explorer ? process.env[capVar] : "100000000000000000000", capVar);
  const reserve = uint(process.env.ADAPTIVEPAY_MIN_REMAINING_WEI ?? config.minimum_remaining_wei, "ETH reserve");
  const folder = ctx.config.explorer ? join("results", "testnet-benchmark", run, ctx.config.slug) : join(directory, run);
  await withBenchmarkLock(directory, ctx.config.slug, async () => {
    const nonce = await ctx.provider.getTransactionCount(bound.payer);
    if (!ctx.config.explorer) {
      let rejected = false;
      try {
        await execute(bound, config, run, join(directory, "budget-rejection"), 1n, reserve);
      } catch (error) {
        rejected = error instanceof Error && /fee cap or ETH reserve/.test(error.message);
      }
      check(rejected && await ctx.provider.getTransactionCount(bound.payer) === nonce,
        "Local budget guard did not block all benchmark transactions.");
    }
    const result = await execute(bound, config, run, folder, cap, reserve);
    if (!ctx.config.explorer) {
      const after = await ctx.provider.getTransactionCount(bound.payer);
      await execute(bound, config, run, folder, cap, reserve);
      check(await ctx.provider.getTransactionCount(bound.payer) === after, "Local resume repeated a transaction.");

      // Simulate disturbance of a copied checkpoint without changing raw evidence.
      const journalFile = join(folder, "journal.json");
      const journal = await readRecord<typeof result>(journalFile);
      check(journal, "Local journal missing.");
      const first = journal.experiments[0].steps[0];
      first.step.transaction_hash = "0x" + "ab".repeat(32);
      first.step.receipt = null;
      await saveRecord(journalFile, journal);
      let stopped = false;
      try {
        await execute(bound, config, run, folder, cap, reserve);
      } catch (error) {
        stopped = error instanceof Error && /Receipt unavailable/.test(error.message);
      } finally {
        await saveRecord(journalFile, result);
      }
      check(stopped && await ctx.provider.getTransactionCount(bound.payer) === after,
        "Local unresolved receipt did not block all new transactions.");
      console.log("Local guards passed: budget rejection, completed resume, unknown receipt.");
    }
    console.log(JSON.stringify({ folder, network: ctx.name, run_id: run,
      completed: result.experiments.filter((e) => e.status === "complete").length,
      receipts: result.experiments.reduce((sum, item) => sum + item.steps.length, 0) }));
  });
});
