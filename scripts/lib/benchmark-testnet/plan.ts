import { readFile } from "node:fs/promises";
import { getAddress, id } from "ethers";
import { check } from "../deployment-network.js";

export type Method = "individual" | "atomic_batch";
type RecipientState = "fresh" | "existing";

export interface Config {
  schema_version: 1;
  name: string;
  batch_sizes: number[];
  recipient_states: RecipientState[];
  repetitions: number;
  amount_base_units: string;
  existing_balance_base_units: string;
  order_seed: string;
  minimum_remaining_wei: string;
  execution_reference_multipliers: Record<string, number>;
}

export function uint(value: unknown, label: string) {
  check(typeof value === "string" && /^\d+$/.test(value), `${label} must be a non-negative integer string.`);
  return BigInt(value);
}

export async function loadConfig(selection: string) {
  check(selection === "pilot" || selection === "benchmark", "Choose pilot or benchmark with ADAPTIVEPAY_BENCHMARK_CONFIG.");
  const config = JSON.parse(await readFile(`experiments/testnet-${selection}.config.json`, "utf8")) as Config;
  check(config.schema_version === 1 && config.name === selection && typeof config.order_seed === "string"
    && Array.isArray(config.batch_sizes) && config.batch_sizes.length > 0
    && config.batch_sizes.every((n, i) => Number.isSafeInteger(n) && n <= 100 && n > (config.batch_sizes[i - 1] ?? 0))
    && Number.isSafeInteger(config.repetitions) && config.repetitions > 0
    && Array.isArray(config.recipient_states) && config.recipient_states.length > 0
    && new Set(config.recipient_states).size === config.recipient_states.length
    && config.recipient_states.every((s) => s === "fresh" || s === "existing")
    && ["sepolia", "baseSepolia", "hardhat"].every((n) => Number.isSafeInteger(config.execution_reference_multipliers[n])
      && config.execution_reference_multipliers[n] > 0), "Invalid benchmark configuration.");
  check(uint(config.amount_base_units, "payment amount") > 0n
    && uint(config.existing_balance_base_units, "existing balance") > 0n, "Amounts must be positive.");
  uint(config.minimum_remaining_wei, "reserve");
  return config;
}

export function makePlan(config: Config, run: string) {
  check(/^[a-zA-Z0-9_-]{1,64}$/.test(run), "Set ADAPTIVEPAY_BENCHMARK_RUN_ID to 1–64 letters, digits, underscores or hyphens.");
  const experiments = config.recipient_states.flatMap((recipient_state) => config.batch_sizes.flatMap((batch_size) =>
    Array.from({ length: config.repetitions }, (_, index) => {
      const repetition = index + 1;
      const pair = `${recipient_state}-${batch_size}-${repetition}`;
      const methods: Method[] = ["individual", "atomic_batch"];
      // Alternate pair order, with deterministic seed selecting the starting direction.
      const offset = Number(BigInt(id(`${config.order_seed}/${recipient_state}/${batch_size}`)) & 1n);
      if ((index + offset) % 2) methods.reverse();
      return methods.map((method) => {
        const experiment_id = `${pair}-${method}`;
        const prefix = `AdaptivePay/Step5/v1/${run}/${config.name}/${experiment_id}`;
        return {
          experiment_id, method, batch_size, recipient_state, repetition,
          payments: Array.from({ length: batch_size }, (_, i) => ({
            address: getAddress(`0x${id(`${prefix}/recipient/${i}`).slice(-40)}`),
            paymentId: id(`${prefix}/payment/${i}`),
            amount: config.amount_base_units,
          })),
        };
      });
    }).flat()));
  const payments = experiments.flatMap((experiment) => experiment.payments);
  check(new Set(payments.map((p) => p.address)).size === payments.length
    && new Set(payments.map((p) => p.paymentId)).size === payments.length, "Workload collision.");
  return experiments;
}

export type Experiment = ReturnType<typeof makePlan>[number];
