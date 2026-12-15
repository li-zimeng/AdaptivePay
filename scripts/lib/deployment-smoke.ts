import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Contract, getAddress, id, ZeroAddress } from "ethers";
import { buildIdentity, matchingEvents, verifyDeployment } from "./deployment.js";
import { check, getSigner } from "./deployment-network.js";
import type { DeploymentContext } from "./deployment-network.js";
import { funding } from "./deployment-fees.js";
import { broadcastStep, idleNonce, readRecord, saveRecord, verifyStep, withLock } from "./deployment-journal.js";
import type { JournalStep } from "./deployment-journal.js";

const UNIT = 1_000_000n;
const AMOUNTS = [UNIT, UNIT, 2n * UNIT];

interface SmokeRecord {
  schema_version: 1;
  status: "in_progress" | "complete";
  network: string;
  chain_id: number;
  run_id: string;
  payer: string;
  token: string;
  individual: string;
  atomic_batch: string;
  recipients: [string, string];
  created_at_utc: string;
  completed_at_utc: string | null;
  payment_ids: string[];
  amounts_base_units: string[];
  initial_balances_base_units: string[];
  final_balances_base_units: string[] | null;
  steps: JournalStep[];
}

function configuredRecipient(variable: string) {
  const value = process.env[variable];
  check(value, `Set ${variable} to a recipient address you control.`);
  try {
    return getAddress(value);
  } catch {
    check(false, `${variable} must be a valid Ethereum address.`);
  }
}

export async function smoke(
  ctx: DeploymentContext, dir: string, build: Awaited<ReturnType<typeof buildIdentity>>,
) {
  const { address: payer } = getSigner(ctx);
  const { record: deployment } = await verifyDeployment(ctx, dir, build);
  const [tokenEntry, individualEntry, batchEntry] = deployment.contracts;
  const addresses = { token: tokenEntry.address, individual: individualEntry.address, atomic_batch: batchEntry.address };

  const runId = process.env.ADAPTIVEPAY_SMOKE_RUN_ID ?? (ctx.config.explorer ? null : "local-demo");
  check(runId && /^[a-zA-Z0-9_-]{1,64}$/.test(runId), "Set ADAPTIVEPAY_SMOKE_RUN_ID to a unique run label (1–64 letters, digits, hyphens or underscores).");
  const recipients: [string, string] | null = ctx.config.explorer || ctx.name === "localhost"
    ? [configuredRecipient("ADAPTIVEPAY_SMOKE_RECIPIENT_1"), configuredRecipient("ADAPTIVEPAY_SMOKE_RECIPIENT_2")]
    : ctx.localRecipients;
  check(recipients, "The local smoke test needs two local recipient accounts.");
  check(new Set(recipients).size === 2 && recipients.every((r) =>
    ![payer, addresses.token, addresses.individual, addresses.atomic_batch, ZeroAddress].includes(r)),
  "Recipients must be distinct from each other, the payer, and deployment addresses.");

  const token = new Contract(addresses.token, build.compiled.MockUSDC.abi, ctx.provider);
  const individual = new Contract(addresses.individual, build.compiled.IndividualPayment.abi, ctx.provider);
  const batch = new Contract(addresses.atomic_batch, build.compiled.AtomicBatchPayment.abi, ctx.provider);
  const ids = AMOUNTS.map((_, index) => id(
    `AdaptivePay/smoke/v1/${ctx.config.chainId}/${addresses.individual}/${addresses.atomic_batch}/${payer}/${runId}/${index}`,
  ));
  const [a, b, c] = AMOUNTS;
  const [first, second] = recipients;
  const plans = [
    { name: "approve_individual", to: addresses.token, data: token.interface.encodeFunctionData("approve", [addresses.individual, a]), fallbackGas: 100_000n },
    { name: "individual_payment", to: addresses.individual, data: individual.interface.encodeFunctionData("pay", [ids[0], first, a]), fallbackGas: 160_000n },
    { name: "approve_atomic_batch", to: addresses.token, data: token.interface.encodeFunctionData("approve", [addresses.atomic_batch, b + c]), fallbackGas: 100_000n },
    { name: "atomic_batch_payment", to: addresses.atomic_batch, data: batch.interface.encodeFunctionData("batchPay", [
      [[ids[1], first, b], [ids[2], second, c]],
    ]), fallbackGas: 300_000n },
  ];
  const smokeDir = join(dir, "smoke");
  await mkdir(smokeDir, { recursive: true });
  const file = join(smokeDir, `${ctx.config.slug}-${runId}.json`);
  const balances = async (): Promise<bigint[]> => Promise.all([payer, ...recipients].map((who) => token.balanceOf(who)));
  const settings = { network: ctx.name, chain_id: ctx.config.chainId, run_id: runId,
    payer, ...addresses, recipients, payment_ids: ids, amounts_base_units: AMOUNTS.map(String) };
  const recordsMatch = (actual: unknown, expected: unknown) => JSON.stringify(actual) === JSON.stringify(expected);

  return withLock(join(dir, `${ctx.config.slug}.lock`), async () => {
    const saved = await readRecord<SmokeRecord>(file);
    const record: SmokeRecord = saved ?? {
      schema_version: 1, status: "in_progress", ...settings, created_at_utc: new Date().toISOString(),
      completed_at_utc: null, initial_balances_base_units: (await balances()).map(String),
      final_balances_base_units: null, steps: [],
    };
    check(record.schema_version === 1 && (record.status === "in_progress" || record.status === "complete")
      && Object.entries(settings).every(([key, value]) => recordsMatch(record[key as keyof SmokeRecord], value))
      && Array.isArray(record.steps) && record.steps.length <= plans.length
      && record.initial_balances_base_units.length === 3
      && record.initial_balances_base_units.every((value) => /^\d+$/.test(value)),
    "Smoke record settings do not match the selected deployment, payer, or recipients.");

    async function verifyPaymentStep(index: number) {
      const step = record.steps[index];
      const observed = await verifyStep(ctx, payer, step, { ...plans[index], nonce: step.nonce });
      step.receipt = observed;
      check(observed.status === "success", "A recorded smoke transaction reverted. Review the record before starting another run.");
      const receipt = await ctx.provider.getTransactionReceipt(observed.transaction_hash);
      check(receipt, "Smoke receipt missing during event verification.");
      const tokenEvents = matchingEvents(receipt, addresses.token, token.interface);
      if (index === 0 || index === 2) {
        const approved = index === 0 ? addresses.individual : addresses.atomic_batch;
        const amount = index === 0 ? a : b + c;
        check(tokenEvents.length === 1 && tokenEvents[0][0] === "Approval"
          && tokenEvents[0][1] === payer && tokenEvents[0][2] === approved && tokenEvents[0][3] === amount,
        "Smoke approval event mismatch.");
      } else {
        const isIndividual = index === 1;
        const expected = isIndividual ? [[ids[0], first, a]] : [[ids[1], first, b], [ids[2], second, c]];
        const paymentEvents = isIndividual
          ? matchingEvents(receipt, addresses.individual, individual.interface)
          : matchingEvents(receipt, addresses.atomic_batch, batch.interface);
        check(tokenEvents.length === expected.length && paymentEvents.length === expected.length + (isIndividual ? 0 : 1),
          "Smoke payment event counts mismatch.");
        expected.forEach(([paymentId, recipient, amount], i) => {
          const [transfer, from, to, value] = tokenEvents[i];
          const [payment, sender, observedId, observedRecipient, observedAmount] = paymentEvents[i];
          check(transfer === "Transfer" && from === payer && to === recipient && value === amount
            && payment === "PaymentExecuted" && sender === payer && observedId === paymentId
            && observedRecipient === recipient && observedAmount === amount, "Smoke payment event content mismatch.");
        });
        if (!isIndividual) {
          const [event, sender, count, total] = paymentEvents[2];
          check(event === "BatchExecuted" && sender === payer && count === 2n && total === b + c,
            "Smoke batch summary mismatch.");
        }
      }
    }

    async function validateCurrentState() {
      const finished = record.steps.length;
      const [payerBefore, firstBefore, secondBefore] = record.initial_balances_base_units.map(BigInt);
      const individualPaid = finished >= 2 ? a : 0n;
      const batchPaid = finished >= 4 ? b + c : 0n;
      const actual = await balances();
      check(recordsMatch(actual.map(String), [
        payerBefore - individualPaid - batchPaid,
        firstBefore + individualPaid + (batchPaid ? b : 0n),
        secondBefore + (batchPaid ? c : 0n),
      ].map(String)), "Smoke token balances differ from the expected state.");
      check(actual[0] >= a + b + c - individualPaid - batchPaid, "Insufficient MockUSDC for the remaining smoke payments.");
      check(await token.allowance(payer, addresses.individual) === (finished === 1 ? a : 0n)
        && await token.allowance(payer, addresses.atomic_batch) === (finished === 3 ? b + c : 0n),
      "Smoke allowance differs from the expected state. Use a wallet with zero initial executor allowances.");
      check(await individual.processedPayments(payer, ids[0]) === (finished >= 2)
        && await batch.processedPayments(payer, ids[1]) === (finished >= 4)
        && await batch.processedPayments(payer, ids[2]) === (finished >= 4),
      "Smoke payment ID state mismatch.");
      return actual.map(String);
    }

    for (const index of record.steps.keys()) await verifyPaymentStep(index);
    if (record.status === "complete") {
      check(record.steps.length === plans.length, "Completed smoke record is incomplete.");
      return { file, record, reused: true };
    }

    await validateCurrentState();
    for (let index = record.steps.length; index < plans.length; index++) {
      const nonce = await idleNonce(ctx);
      const intents = plans.slice(index).map((plan, offset) => ({
        ...plan, nonce: nonce + offset, useFallback: offset > 0,
      }));
      const quote = await funding(ctx, await ctx.provider.getBalance(payer), intents);
      check(quote.ready, "Smoke funding readiness failed. Check testnet ETH balance and fee availability.");
      const step = await broadcastStep(ctx, intents[0], quote, async (savedStep) => {
        record.steps[index] = savedStep;
        await saveRecord(file, record);
      });
      check(step.receipt?.status === "success", "Smoke transaction reverted. Its receipt was saved.");
      await verifyPaymentStep(index);
      await validateCurrentState();
    }

    record.final_balances_base_units = await validateCurrentState();
    record.status = "complete";
    record.completed_at_utc = new Date().toISOString();
    await saveRecord(file, record);
    return { file, record, reused: false };
  });
}
