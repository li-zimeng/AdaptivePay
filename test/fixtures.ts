import assert from "node:assert/strict";
import { id, parseUnits } from "ethers";
import type { Interface, TransactionReceipt } from "ethers";
import { network } from "hardhat";

export const units = (amount: string) => parseUnits(amount, 6);
export const paymentId = id;

export async function fixture(execution?: "IndividualPayment" | "AtomicBatchPayment") {
  const connection = await network.create("hardhat");
  try {
    const { ethers } = connection;
    const [payer, alice, bob, other] = await ethers.getSigners();
    const token = await ethers.deployContract("MockUSDC", [payer.address], payer);
    await token.waitForDeployment();
    const deploy = (name: string, args: unknown[]) => ethers.deployContract(name, args, payer);
    const executor = execution ? await deploy(execution, [await token.getAddress()]) : undefined;
    await executor?.waitForDeployment();
    return { connection, deploy, provider: ethers.provider, token, executor, payer, alice, bob, other };
  } catch (error) {
    await connection.close();
    throw error;
  }
}

export async function expectError(
  action: () => Promise<unknown>,
  abi: Interface,
  name: string,
  args: readonly unknown[] = [],
) {
  const expected = abi.encodeErrorResult(name, args);
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error && typeof error === "object" && "data" in error, String(error));
    assert.equal(error.data, expected);
    return true;
  });
}

export function executionEvents(
  receipt: TransactionReceipt | null,
  address: string,
  abi: Interface,
) {
  assert.ok(receipt);
  assert.equal(receipt.status, 1);
  return receipt.logs
    .filter((log) => log.address === address)
    .map((log) => {
      const event = abi.parseLog(log);
      assert.ok(event);
      return [event.name, ...event.args];
    });
}
