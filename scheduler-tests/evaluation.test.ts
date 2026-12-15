import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ablations, calibrationCandidates, cfg, core, encode, input, parameterSettings, reference,
  representative, sensitivityScenarios, strategies } from "../experiments/scheduler-evaluation/protocol.ts";
import { runOnce } from "../experiments/scheduler-evaluation/storage.ts";

test("frozen formal experiment counts and disjoint evaluation and calibration seeds", () => {
  assert.equal(core.length, 27);
  assert.equal(core.length * cfg.evaluationSeeds.length * strategies.length, 2160);
  assert.equal(cfg.requestsPerWorkload, 500);
  assert.equal(calibrationCandidates.length * representative.length * cfg.calibrationSeeds.length, 320);
  assert.equal(sensitivityScenarios.length * 10 * strategies.length, 720);
  assert.equal(representative.length * 20 * ablations.length, 320);
  assert.equal(parameterSettings.length * 10, 180);
  assert.equal(new Set([...cfg.evaluationSeeds, ...cfg.calibrationSeeds]).size, 25);
  assert.equal(new Set(core.map((s) => s.name)).size, core.length);
});

test("Poisson workload and published fees are reproducible on the second scale", () => {
  const scenario = { ...reference, rate: 0.1, deadlineMs: 5000 };
  const sample = input(scenario, 1, 500);
  const repeat = input(scenario, 1, 500);
  assert.equal(sample.hash, repeat.hash);
  assert.equal(encode(sample.workload), encode(repeat.workload));
  assert.equal(encode(sample.fees), encode(repeat.fees));
  assert.notEqual(sample.hash, input(scenario, 2, 500).hash);
  const { requests } = sample.workload;
  assert.ok(requests.every((row) => row.deadlineTimeMs - row.arrivalTimeMs === 5000));
  const meanGap = (requests.at(-1)!.arrivalTimeMs - requests[0].arrivalTimeMs) / 499;
  assert.ok(meanGap > 8000 && meanGap < 12000);
  assert.equal(new Set(requests.map((r) => r.recipient)).size, 500);
  assert.equal(sample.fees.points[0].timeMs, 0);
  assert.ok(sample.fees.points.every((f) => typeof f.effectiveGasPriceWei === "bigint"));
});

test("public service environment keys on epoch and size without shared mutable draw state", () => {
  const slow = input(reference, 3, 10);
  const independentlyRegenerated = input({ ...reference, capacity: 1 }, 3, 10);
  assert.equal(slow.execution.serviceDelayMs!(999, 1), independentlyRegenerated.execution.serviceDelayMs!(4999, 1));
  assert.equal(slow.execution.serviceDelayMs!(999, 100) - slow.execution.serviceDelayMs!(999, 1), 99 * 5);
  assert.equal(slow.execution.serviceDelayMs!(6000, 17), independentlyRegenerated.execution.serviceDelayMs!(6000, 17));
});

test("checkpoint replay skips completed work and rejects a changed key or fingerprint", () => {
  const directory = mkdtempSync(join(tmpdir(), "adaptive-step81-test-"));
  try {
    const path = join(directory, "partial", "first.json.gz");
    const first = runOnce(path, "first", "frozen", () => ({ key: "first", fingerprint: "frozen", value: 11 }));
    const replay = runOnce(path, "first", "frozen", () => { throw new Error("executed twice"); });
    assert.deepEqual(replay, first);
    assert.throws(() => runOnce(path, "second", "frozen", () => first), /Incompatible/);
    assert.throws(() => runOnce(path, "first", "changed", () => first), /Incompatible/);
    const second = runOnce(join(directory, "partial", "second.json.gz"), "second", "frozen",
      () => ({ key: "second", fingerprint: "frozen", value: 22 }));
    assert.equal(second.value, 22);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
