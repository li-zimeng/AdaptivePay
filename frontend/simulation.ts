import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import { compareStrategies } from "../src/scheduler/experiment.ts";
import { dcab } from "../src/scheduler/strategies/dcab.ts";
import type { DcabTrace } from "../src/scheduler/strategies/dcab.ts";
import { cfg, input, reference } from "../experiments/scheduler-evaluation/protocol.ts";

const cost = localCostModel();
export class InputError extends Error {}
export function runSimulation(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InputError("Simulation settings are required.");
  const fields = value as Record<string, unknown>;
  const scope = (key: string, from: number, to: number, integer: boolean) => {
    const n = fields[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < from || n > to || (integer && !Number.isSafeInteger(n))) {
      throw new InputError(`${key} must be ${integer ? "an integer" : "a number"} from ${from} to ${to}.`);
    }
    return n;
  };
  const count = scope("payments", 0, 120, true);
  const rate = scope("arrivalRate", 0.1, 10, false);
  const deadlineMs = scope("deadlineSeconds", 1, 180, true) * 1000;
  const capacity = scope("capacity", 1, 8, true);
  const fresh = scope("freshPercent", 0, 100, true) / 100;
  const payers = scope("payers", 1, 8, true);
  const seed = scope("seed", 0, 2147483647, true);
  const fee = fields.fee;
  if (fee !== "constant" && fee !== "periodic" && fee !== "spike") throw new InputError("Choose Constant, Periodic, or Spikes.");
  if (typeof fields.mixed !== "boolean") throw new InputError("Mixed deadlines must be enabled or disabled.");
  const scenario: Parameters<typeof input>[0] = { ...reference, name: "interactive", rate, deadlineMs, capacity, fresh, payers, fee, mixed: fields.mixed };
  const sample = input(scenario, seed, count);
  const decisions: DcabTrace[] = [];
  const runs = compareStrategies(sample.workload, sample.fees, sample.execution, cost,
    [immediate, fixedSize(cfg.fixedSize.target, cfg.fixedSize.maxWaitMs, 100), fixedWindow(cfg.fixedWindowMs, 100, 0),
      dcab(cfg.dcab, cost, (entry) => decisions.push(entry))]);
  return {
    scenario, seed, source: "synthetic_discrete_event_simulation", version: cfg.version, inputHash: sample.hash,
    feeTrace: sample.fees.points, inputClosedAtMs: sample.workload.inputClosedAtMs,
    runs, decisions,
  };
}

export const stringify = (value: unknown) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v);
