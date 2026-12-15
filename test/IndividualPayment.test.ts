import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { ZeroAddress, ZeroHash } from "ethers";
import { executionEvents, expectError, fixture, paymentId, units } from "./fixtures.js";

const ID = paymentId("individual-1");
const AMOUNT = units("3.000001");
const SUPPLY = units("1000000");

async function setup(t: TestContext) {
  const { connection, executor, ...env } = await fixture("IndividualPayment");
  t.after(() => connection.close());
  assert.ok(executor);
  return { ...env, contract: executor, address: await executor.getAddress() };
}

test("IndividualPayment transfers exact units, records the ID, and emits its event", async (t) => {
  const { token, contract, address, payer, alice } = await setup(t);
  assert.equal(await contract.token(), await token.getAddress());
  await (await token.approve(address, AMOUNT)).wait();
  const receipt = await (await contract.pay(ID, alice.address, AMOUNT)).wait();
  assert.equal(await token.balanceOf(payer.address), SUPPLY - AMOUNT);
  assert.equal(await token.balanceOf(alice.address), AMOUNT);
  assert.equal(await token.balanceOf(address), 0n);
  assert.equal(await token.allowance(payer.address, address), 0n);
  assert.equal(await contract.processedPayments(payer.address, ID), true);
  assert.deepEqual(executionEvents(receipt, address, contract.interface), [
    ["PaymentExecuted", payer.address, ID, alice.address, AMOUNT],
  ]);
});

for (const allowance of [0n, units("1")]) {
  test(`IndividualPayment reverts at allowance ${allowance} and permits a corrected retry`, async (t) => {
    const { token, contract, address, payer, alice } = await setup(t);
    if (allowance > 0n) await (await token.approve(address, allowance)).wait();
    await expectError(() => contract.pay(ID, alice.address, AMOUNT), token.interface,
      "ERC20InsufficientAllowance", [address, allowance, AMOUNT]);
    assert.equal(await contract.processedPayments(payer.address, ID), false);
    assert.equal(await token.balanceOf(payer.address), SUPPLY);
    assert.equal(await token.balanceOf(alice.address), 0n);
    assert.equal(await token.allowance(payer.address, address), allowance);
    await (await token.approve(address, AMOUNT)).wait();
    await (await contract.pay(ID, alice.address, AMOUNT)).wait();
    assert.equal(await contract.processedPayments(payer.address, ID), true);
    assert.equal(await token.balanceOf(alice.address), AMOUNT);
  });
}

test("IndividualPayment rolls back ID and allowance on insufficient balance", async (t) => {
  const { token, contract, address, payer, alice } = await setup(t);
  const amount = SUPPLY + 1n;
  await (await token.approve(address, amount)).wait();
  await expectError(() => contract.pay(ID, alice.address, amount), token.interface,
    "ERC20InsufficientBalance", [payer.address, SUPPLY, amount]);
  assert.equal(await contract.processedPayments(payer.address, ID), false);
  assert.equal(await token.balanceOf(payer.address), SUPPLY);
  assert.equal(await token.balanceOf(alice.address), 0n);
  assert.equal(await token.allowance(payer.address, address), amount);
});

for (const name of ["ZeroPaymentId", "ZeroRecipient", "ZeroAmount"]) {
  test(`IndividualPayment rejects ${name}`, async (t) => {
    const { contract, alice } = await setup(t);
    await expectError(() => contract.pay(
      name === "ZeroPaymentId" ? ZeroHash : ID,
      name === "ZeroRecipient" ? ZeroAddress : alice.address,
      name === "ZeroAmount" ? 0n : AMOUNT,
    ), contract.interface, name);
  });
}

test("IndividualPayment prevents same-payer duplicates and allows the same ID for another payer", async (t) => {
  const { token, contract, address, payer, alice, bob, other } = await setup(t);
  await (await token.approve(address, AMOUNT * 2n)).wait();
  await (await contract.pay(ID, alice.address, AMOUNT)).wait();
  await expectError(() => contract.pay(ID, bob.address, AMOUNT), contract.interface,
    "PaymentAlreadyProcessed", [payer.address, ID]);
  await (await token.transfer(other.address, AMOUNT)).wait();
  await (await token.connect(other).getFunction("approve")(address, AMOUNT)).wait();
  await (await contract.connect(other).getFunction("pay")(ID, bob.address, AMOUNT)).wait();
  assert.equal(await contract.processedPayments(payer.address, ID), true);
  assert.equal(await contract.processedPayments(other.address, ID), true);
  assert.equal(await token.balanceOf(alice.address), AMOUNT);
  assert.equal(await token.balanceOf(bob.address), AMOUNT);
});

test("IndividualPayment cannot spend the approved balance of another payer", async (t) => {
  const { token, contract, address, payer, alice, other } = await setup(t);
  await (await token.approve(address, AMOUNT)).wait();
  await expectError(() => contract.connect(other).getFunction("pay")(ID, alice.address, AMOUNT),
    token.interface, "ERC20InsufficientAllowance", [address, 0n, AMOUNT]);
  assert.equal(await token.balanceOf(payer.address), SUPPLY);
  assert.equal(await token.balanceOf(alice.address), 0n);
  assert.equal(await token.allowance(payer.address, address), AMOUNT);
  assert.equal(await contract.processedPayments(other.address, ID), false);
});

test("IndividualPayment rejects zero and code-free token addresses", async (t) => {
  const { contract, deploy, alice } = await setup(t);
  for (const address of [ZeroAddress, alice.address]) {
    await expectError(() => deploy("IndividualPayment", [address]),
      contract.interface, "InvalidToken", [address]);
  }
});
