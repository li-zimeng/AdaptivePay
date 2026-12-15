import { command } from "./lib/deployment-network.js";
import { recordDirectory } from "./lib/deployment.js";
import { bind } from "./lib/benchmark-testnet/execution.js";
import { loadConfig, uint } from "./lib/benchmark-testnet/plan.js";
import { quotePlan } from "./lib/benchmark-testnet/runner.js";

await command("benchmark-preflight", async (ctx) => {
  const bound = await bind(ctx, await recordDirectory(ctx));
  const run = process.env.ADAPTIVEPAY_BENCHMARK_RUN_ID ?? "";
  const capVar = ctx.name === "sepolia" ? "ADAPTIVEPAY_SEPOLIA_MAX_FEE_WEI" : "ADAPTIVEPAY_BASE_MAX_FEE_WEI";
  const cap = process.env[capVar] === undefined ? null : uint(process.env[capVar], capVar);
  const selected = process.env.ADAPTIVEPAY_BENCHMARK_CONFIG;
  const configurations = selected ? [selected] : ["pilot", "benchmark"];
  let ready = true;
  for (const selection of configurations) {
    const config = await loadConfig(selection);
    const reserve = uint(process.env.ADAPTIVEPAY_MIN_REMAINING_WEI ?? config.minimum_remaining_wei, "ETH reserve");
    const report = await quotePlan(bound, config, run, cap, reserve);
    console.log(JSON.stringify(report, null, 2));
    ready &&= report.ready;
  }

  if (process.env.ADAPTIVEPAY_BENCHMARK_DIAGNOSE === "1") {
    const optional = (method: string, params: unknown[]) => ctx.provider.send(method, params).catch(() => null);
    const entries = [];
    for (const entry of bound.deployment.contracts) {
      const receipt = entry.step.receipt;
      const blockNumber = receipt ? `0x${BigInt(receipt.block_number).toString(16)}` : null;
      entries.push({
        contract: entry.name,
        runtime_bytecode_keccak256: entry.runtime_bytecode_keccak256,
        raw_receipt: await optional("eth_getTransactionReceipt", [entry.step.transaction_hash]),
        block_header: blockNumber ? await optional("eth_getBlockByNumber", [blockNumber, false]) : null,
      });
    }
    console.log(JSON.stringify({ diagnostic: "read_only_rpc_observations", network: ctx.name,
      chain_id: ctx.config.chainId, client_version: await optional("web3_clientVersion", []),
      protocol_version: await optional("eth_protocolVersion", []), deployments: entries }, null, 2));
  }
  if (!ready) process.exitCode = 1;
});
