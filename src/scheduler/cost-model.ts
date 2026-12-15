import { readFileSync } from "node:fs";
import type { FeePoint, PaymentRequest, RecipientState, Route } from "./types.ts";

type Values = Record<string, number>;
interface Profile {
  schema_version: number;
  measurement_source: string;
  supported_measured_batch_sizes: number[];
  recipient_states: Record<RecipientState, {
    individual: { measured_single_payment_gas: number };
    atomic_batch: { measured_total_gas_by_payment_count: Values };
  }>;
}

export interface CostQuote {
  readonly gasUsed: bigint;
  readonly gasSource: "measured_local_lookup" | "interpolated_local_profile" | "mixed_state_approximation";
  readonly executionFeeWei: bigint;
  readonly l1DataFeeWei: bigint | null;
  readonly operatorFeeWei: bigint | null;
}

export interface CostModel {
  quote(route: Route, requests: readonly PaymentRequest[], fee: FeePoint): CostQuote;
}

export function localCostModel(path = "data/gas-profiles/local-gas-profile.json"): CostModel {
  const profile = JSON.parse(readFileSync(path, "utf8")) as Profile;
  if (profile.schema_version !== 1 || profile.measurement_source !== "local_hardhat_receipt") {
    throw new Error("Unsupported gas profile");
  }
  const sizes = profile.supported_measured_batch_sizes;
  if (sizes[0] !== 1 || sizes.at(-1) !== 100 ||
      sizes.some((size, index) => !Number.isSafeInteger(size) || size <= (sizes[index - 1] ?? 0))) {
    throw new Error("Invalid gas profile size range");
  }
  const states = (["fresh", "existing"] as const).map((state) => {
    const row = profile.recipient_states[state];
    const individual = row.individual.measured_single_payment_gas;
    const batch = sizes.map((n) => row.atomic_batch.measured_total_gas_by_payment_count[n]);
    if ([individual, ...batch].some((value) => !Number.isSafeInteger(value) || value <= 0)) {
      throw new Error("Invalid measured gas value");
    }
    return [state, { individual: BigInt(individual), batch: batch.map(BigInt) }] as const;
  });
  const table = Object.fromEntries(states) as Record<RecipientState, (typeof states)[number][1]>;
  const upper = (n: number) => sizes.findIndex((v) => v >= n);
  const homogeneous = (state: RecipientState, n: number): bigint => {
    const index = upper(n);
    const values = table[state].batch;
    if (sizes[index] === n) return values[index];
    const lo = sizes[index - 1];
    const hi = sizes[index];
    const width = BigInt(hi - lo);
    return (values[index - 1] * BigInt(hi - n) + values[index] * BigInt(n - lo) + width - 1n) / width;
  };
  return {
    quote(route, requests, fee) {
      const n = requests.length;
      if (n < 1 || n > 100 || (route === "individual" && n !== 1)) throw new Error("Invalid modeled transaction size");
      if (typeof fee.effectiveGasPriceWei !== "bigint" || fee.effectiveGasPriceWei < 0n) throw new Error("Invalid gas price");
      const fresh = requests.filter((p) => p.recipientState === "fresh").length;
      const state = fresh > 0 ? "fresh" : "existing";
      let gas: bigint;
      let gasSource: CostQuote["gasSource"];
      if (route === "individual") {
        gas = table[state].individual;
        gasSource = "measured_local_lookup";
      } else if (fresh !== 0 && fresh !== n) {
        const t = BigInt(n);
        gas = (homogeneous("fresh", n) * BigInt(fresh) +
          homogeneous("existing", n) * BigInt(n - fresh) + t - 1n) / t;
        gasSource = "mixed_state_approximation";
      } else {
        gas = homogeneous(state, n);
        gasSource = sizes[upper(n)] === n ? "measured_local_lookup" : "interpolated_local_profile";
      }
      return { gasUsed: gas, gasSource, executionFeeWei: gas * fee.effectiveGasPriceWei,
        l1DataFeeWei: null, operatorFeeWei: null };
    },
  };
}
