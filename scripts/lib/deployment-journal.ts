import { open, readFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Transaction, keccak256 } from "ethers";
import { assertChain, check, getSigner } from "./deployment-network.js";
import type { DeploymentContext } from "./deployment-network.js";
import { feeOptions, receiptDetails } from "./deployment-fees.js";
import type { Intent, ReceiptDetails } from "./deployment-fees.js";

export interface JournalStep {
  name: string;
  nonce: number;
  to: string | null;
  data_hash: string;
  transaction_hash: string | null;
  receipt: ReceiptDetails | null;
  submission_started_at_utc: string;
  receipt_observed_at_utc: string | null;
  broadcast_acknowledged_at_utc?: string | null;
}

export async function readRecord<T>(file: string): Promise<T | null> {
  try {
    const data: unknown = JSON.parse(await readFile(file, "utf8"));
    check(data && typeof data === "object" && !Array.isArray(data), "Invalid record structure.");
    return data as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    check(false, "A deployment or smoke record cannot be read. Preserve it for recovery.");
  }
}

export async function saveRecord(file: string, data: unknown) {
  const staging = `${file}.${randomUUID()}.tmp`;
  const handle = await open(staging, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(data, null, 2) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(staging, file);
  } catch (error) {
    await unlink(staging).catch(() => {});
    throw error;
  }
}

export async function withLock<T>(file: string, action: () => Promise<T>) {
  const lock = await open(file, "wx", 0o600).catch(() => null);
  check(lock, "Record lock unavailable. Check for an active process or review the stale-lock recovery instructions.");
  try {
    await lock.writeFile(`PID ${process.pid}\n`);
    return await action();
  } finally {
    await lock.close();
    await unlink(file);
  }
}

export async function idleNonce(ctx: DeploymentContext) {
  const { address } = getSigner(ctx);
  const [latest, pending] = await Promise.all([
    ctx.provider.getTransactionCount(address, "latest"),
    ctx.provider.getTransactionCount(address, "pending"),
  ]);
  check(latest === pending, "Signer has pending transactions. Wait for resolution before starting a new transaction.");
  return pending;
}

export async function verifyStep(
  ctx: DeploymentContext,
  expectedSender: string,
  step: JournalStep,
  expected: Pick<Intent, "name" | "to" | "data" | "nonce">,
) {
  check(step.name === expected.name && step.nonce === expected.nonce && step.to === expected.to
    && step.data_hash === keccak256(expected.data), "The saved intent does not match the expected operation.");
  check(step.transaction_hash, "No transaction hash was saved. Do not repeat the operation until the journal is reconciled.");
  const [tx, receipt] = await Promise.all([
    ctx.provider.getTransaction(step.transaction_hash),
    receiptDetails(ctx, step.transaction_hash),
  ]);
  check(tx && tx.nonce === expected.nonce && tx.from === expectedSender && tx.to === expected.to
    && tx.data === expected.data && tx.value === 0n && tx.chainId === BigInt(ctx.config.chainId),
  "The recorded on-chain transaction does not match the saved intent.");
  if (step.receipt) {
    check(step.receipt.status === receipt.status && step.receipt.block_hash === receipt.block_hash
      && step.receipt.block_number === receipt.block_number && step.receipt.gas_used === receipt.gas_used
      && step.receipt.execution_fee_wei === receipt.execution_fee_wei,
    "The on-chain receipt differs from the saved confirmation. Investigate a possible reorganization.");
  }
  step.receipt_observed_at_utc ??= new Date().toISOString();
  return receipt;
}

export async function broadcastStep(
  ctx: DeploymentContext,
  intent: Intent,
  report: Parameters<typeof feeOptions>[0],
  persist: (step: JournalStep) => Promise<void>,
) {
  const { signer } = getSigner(ctx);
  const tx = { ...feeOptions(report), chainId: ctx.config.chainId,
    to: intent.to, data: intent.data, nonce: intent.nonce, value: 0n };
  await assertChain(ctx);
  check(await idleNonce(ctx) === tx.nonce, "Signer nonce changed since fee estimation. No transaction submitted.");
  const step: JournalStep = {
    name: intent.name, nonce: tx.nonce, to: tx.to, data_hash: keccak256(tx.data),
    transaction_hash: null, receipt: null,
    submission_started_at_utc: new Date().toISOString(), receipt_observed_at_utc: null,
  };
  if (ctx.wallet) {
    // Signing locally lets us durably record the hash before any RPC submission.
    const signed = await ctx.wallet.signTransaction(tx);
    const hash = Transaction.from(signed).hash;
    check(hash, "Could not determine the signed transaction hash.");
    step.transaction_hash = hash;
    await persist(step);
    try {
      const submitted = await ctx.provider.broadcastTransaction(signed);
      check(submitted.hash === hash, "RPC returned an unexpected transaction hash.");
      step.broadcast_acknowledged_at_utc = new Date().toISOString();
      await persist(step);
      const mined = await ctx.provider.waitForTransaction(hash, 1, 60_000);
      check(mined, "No confirmation received. Resolve the saved hash before retrying.");
    } catch {
      check(false, "Submission or confirmation could not be established. Resolve the saved hash before retrying.");
    }
  } else {
    await persist(step);
    const submitted = await signer.sendTransaction(tx);
    step.transaction_hash = submitted.hash;
    step.broadcast_acknowledged_at_utc = new Date().toISOString();
    await persist(step);
    await submitted.wait(1, 60_000).catch(() => null);
  }
  check(step.transaction_hash, "Transaction hash is unavailable. Preserve the journal.");
  step.receipt = await receiptDetails(ctx, step.transaction_hash);
  step.receipt_observed_at_utc = new Date().toISOString();
  await persist(step);
  return step;
}
