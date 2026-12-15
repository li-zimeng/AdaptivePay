import { Interface, Transaction, getCreateAddress } from "ethers";
import { check, getSigner } from "./deployment-network.js";
import type { DeploymentContext } from "./deployment-network.js";

const ORACLE = "0x420000000000000000000000000000000000000F";
const oracleAbi = new Interface([
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
]);
const FEE_FIELDS = [
  "l1Fee", "l1GasUsed", "l1GasPrice", "l1FeeScalar", "l1BlobBaseFee",
  "l1BlobBaseFeeScalar", "l1BaseFeeScalar", "operatorFee", "operatorFeeScalar",
  "operatorFeeConstant", "totalFee", "gasUsedForL1", "daFootprintGasScalar",
] as const;

export interface Intent {
  name: string;
  to: string | null;
  data: string;
  nonce: number;
  fallbackGas?: bigint;
  // A dependent constructor cannot see a token predicted for a later block.
  useFallback?: boolean;
}

export interface TxQuote {
  name: string;
  nonce: number;
  predicted_contract_address: string | null;
  estimated_gas: string | null;
  gas_estimate_source: "rpc" | "local_reference" | "conservative_limit" | "unavailable";
  gas_limit: string | null;
  execution_budget_wei: string | null;
  l1_data_estimate_wei: string | null;
  operator_estimate_wei: string | null;
  total_budget_wei: string | null;
}

const margin = (n: bigint) => (n * 130n + 99n) / 100n;

async function oracleQuote(ctx: DeploymentContext, fn: string, arg: string | bigint) {
  try {
    const result = await ctx.provider.call({ to: ORACLE, data: oracleAbi.encodeFunctionData(fn, [arg]) });
    return oracleAbi.decodeFunctionResult(fn, result)[0] as bigint;
  } catch {
    return null;
  }
}

export async function funding(ctx: DeploymentContext, balance: bigint, intents: Intent[]) {
  const { address } = getSigner(ctx);
  const fee = await ctx.provider.getFeeData().catch(() => null);
  const maxFee = fee?.maxFeePerGas ?? null;
  const priority = fee?.maxPriorityFeePerGas ?? null;
  const quotes: TxQuote[] = [];
  for (const intent of intents) {
    const { to, data, nonce, name, fallbackGas, useFallback } = intent;
    let gas = useFallback ? fallbackGas ?? null : null;
    let gasSource: TxQuote["gas_estimate_source"] = useFallback && fallbackGas
      ? (to === null ? "local_reference" : "conservative_limit") : "unavailable";
    if (!useFallback) {
      try {
        gas = await ctx.provider.estimateGas({ from: address, to, data, value: 0n });
        gasSource = "rpc";
      } catch {
        // A failed live estimate is a readiness failure.
      }
    }
    const gasLimit = gas === null ? null : margin(gas);
    const execution = gasLimit === null || maxFee === null ? null : gasLimit * maxFee;
    let l1: bigint | null = null;
    let operator: bigint | null = null;
    const isBase = ctx.name === "baseSepolia";
    if (isBase && gasLimit !== null && maxFee !== null && priority !== null) {
      const unsigned = Transaction.from({
        type: 2, chainId: ctx.config.chainId, to, data, nonce, value: 0n,
        gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: priority,
      }).unsignedSerialized;
      [l1, operator] = await Promise.all([
        oracleQuote(ctx, "getL1Fee", unsigned), oracleQuote(ctx, "getOperatorFee", gasLimit),
      ]);
    }
    const total = execution === null || (isBase && (l1 === null || operator === null))
      ? null : execution + margin(l1 ?? 0n) + margin(operator ?? 0n);
    quotes.push({
      name, nonce, predicted_contract_address: to === null ? getCreateAddress({ from: address, nonce }) : null,
      estimated_gas: gas?.toString() ?? null, gas_estimate_source: gasSource,
      gas_limit: gasLimit?.toString() ?? null, execution_budget_wei: execution?.toString() ?? null,
      l1_data_estimate_wei: l1?.toString() ?? null, operator_estimate_wei: operator?.toString() ?? null,
      total_budget_wei: total?.toString() ?? null,
    });
  }
  const complete = maxFee !== null && maxFee > 0n && priority !== null && priority <= maxFee
    && quotes.every((quote) => quote.total_budget_wei !== null);
  const total = complete ? quotes.reduce((sum, quote) => sum + BigInt(quote.total_budget_wei!), 0n) : null;
  return {
    network: ctx.name, chain_id: ctx.config.chainId, signer_address: address,
    rpc_chain_id_verified: true, balance_wei: balance.toString(), quote_time_utc: new Date().toISOString(),
    gas_price_wei: fee?.gasPrice?.toString() ?? null, max_fee_per_gas_wei: maxFee?.toString() ?? null,
    max_priority_fee_per_gas_wei: priority?.toString() ?? null, safety_margin_percent: 30,
    quotes, required_funding_wei: total?.toString() ?? null,
    ready: total !== null && balance >= total,
    readiness: total === null ? "estimate_unavailable" : balance < total ? "insufficient_balance" : "ready",
  };
}

export function feeOptions(report: Awaited<ReturnType<typeof funding>>, quote = report.quotes[0]) {
  check(report.ready && quote?.gas_limit && report.max_fee_per_gas_wei && report.max_priority_fee_per_gas_wei,
    "Funding readiness failed. Run read-only preflight and inspect the estimates.");
  return {
    type: 2, gasLimit: BigInt(quote.gas_limit), maxFeePerGas: BigInt(report.max_fee_per_gas_wei),
    maxPriorityFeePerGas: BigInt(report.max_priority_fee_per_gas_wei),
  };
}

function qty(value: unknown) {
  return typeof value === "string" && /^(?:0x[\da-f]+|[0-9]+)$/i.test(value) ? BigInt(value) : null;
}

export async function receiptDetails(ctx: DeploymentContext, hash: string) {
  check(/^0x[\da-f]{64}$/i.test(hash), "A recorded transaction hash is invalid.");
  const raw = await ctx.provider.send("eth_getTransactionReceipt", [hash]);
  check(raw && typeof raw === "object", "Receipt unavailable. Preserve the journal and investigate the recorded hash.");
  const r = raw as Record<string, unknown>;
  const gas = qty(r.gasUsed);
  const price = qty(r.effectiveGasPrice);
  const status = qty(r.status);
  const block = qty(r.blockNumber);
  check(gas !== null && price !== null && block !== null && (status === 0n || status === 1n)
    && r.transactionHash === hash && typeof r.blockHash === "string"
    && /^0x[\da-f]{64}$/i.test(r.blockHash), "RPC omitted required receipt fields.");
  const execution = gas * price;
  const extras = Object.fromEntries(FEE_FIELDS.flatMap((field) => {
    const value = r[field];
    return typeof value === "string" && /^(?:0x[\da-f]+|[0-9]+(?:\.[0-9]+)?)$/i.test(value)
      ? [[field, value]] : [];
  }));
  const isBase = ctx.name === "baseSepolia";
  const l1 = isBase ? qty(extras.l1Fee) : null;
  const operator = isBase ? qty(extras.operatorFee) : null;
  const total = !isBase ? execution : l1 !== null && operator !== null ? execution + l1 + operator : null;
  // Some clients expose only fee parameters. Keep the historical oracle result
  // separate from actual receipt components and leave it null if unsupported.
  let historicalOperator: bigint | null = null;
  if (isBase && operator === null) {
    try {
      const result = await ctx.provider.send("eth_call", [
        { to: ORACLE, data: oracleAbi.encodeFunctionData("getOperatorFee", [gas]) },
        { blockHash: r.blockHash, requireCanonical: true },
      ]);
      if (typeof result === "string") {
        historicalOperator = oracleAbi.decodeFunctionResult("getOperatorFee", result)[0] as bigint;
      }
    } catch {
      // Historical state or block-hash-tagged calls may be unavailable.
    }
  }
  return {
    transaction_hash: hash, block_number: block.toString(), block_hash: r.blockHash,
    status: status === 1n ? "success" as const : "reverted" as const,
    gas_used: gas.toString(), effective_gas_price_wei: price.toString(), execution_fee_wei: execution.toString(),
    l1_data_fee_wei: l1?.toString() ?? null, operator_fee_wei: operator?.toString() ?? null,
    operator_fee_historical_estimate_wei: historicalOperator?.toString() ?? null,
    known_fee_subtotal_wei: (execution + (l1 ?? 0n) + (operator ?? 0n)).toString(),
    total_fee_wei: total?.toString() ?? null, raw_rpc_fee_fields: extras,
    explorer_transaction_url: ctx.config.explorer ? `${ctx.config.explorer}/tx/${hash}` : null,
  };
}

export type ReceiptDetails = Awaited<ReturnType<typeof receiptDetails>>;
