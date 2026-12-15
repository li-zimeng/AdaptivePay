import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { ZeroAddress, ZeroHash } from "ethers";
import { executionEvents, expectError, fixture, paymentId, units } from "./fixtures.js";

const SUPPLY = units("1000000");
const FIRST = units("3.000001");
const SECOND = units("2.000002");
const THIRD = units("1.000003");
const TOTAL = FIRST + SECOND + THIRD;

async function setup(t: TestContext) {
  const { connection, executor, ...env } = await fixture("AtomicBatchPayment");
  t.after(() => connection.close());
  assert.ok(executor);
  const address = await executor.getAddress();
  const { alice, bob, other, token, payer } = env;
  const payments = [
    { paymentId: paymentId("first"), recipient: alice.address, amount: FIRST },
    { paymentId: paymentId("second"), recipient: bob.address, amount: SECOND },
    { paymentId: paymentId("third"), recipient: other.address, amount: THIRD },
  ];
  const balances = () => Promise.all(
    [payer.address, alice.address, bob.address, other.address, address]
      .map((account) => token.balanceOf(account)),
  );
  return { ...env, contract: executor, address, payments, balances };
}

type BatchFixture = Awaited<ReturnType<typeof setup>>;

async function assertRollback(
  env: BatchFixture,
  action: () => Promise<unknown>,
  source: "token" | "contract",
  error: string,
  args: readonly unknown[] = [],
) {
  const { contract, token, address, payer, payments, balances, provider } = env;
  const initialBalances = await balances();
  const allowance = await token.allowance(payer.address, address);
  const processed = () => Promise.all(
    payments.map(({ paymentId }) => contract.processedPayments(payer.address, paymentId)),
  );
  const initialIds = await processed();
  const before = await provider.getBlock("latest");
  assert.ok(before);
  const fromBlock = before.number + 1;

  await expectError(action, env[source].interface, error, args);

  assert.deepEqual(await balances(), initialBalances);
  assert.equal(await token.allowance(payer.address, address), allowance);
  assert.deepEqual(await processed(), initialIds);
  const after = await provider.getBlock("latest");
  assert.ok(after);
  const latest = after.number;
  assert.ok(latest >= fromBlock, "expected a mined local revert");
  assert.deepEqual(await contract.queryFilter("*", fromBlock, latest), []);
  assert.deepEqual(await token.queryFilter("*", fromBlock, latest), []);
}

test("AtomicBatchPayment transfers exact amounts and emits ordered payment and summary events", async (t) => {
  const { contract, address, token, payer, payments, balances } = await setup(t);
  assert.equal(await contract.token(), await token.getAddress());
  await (await token.approve(address, TOTAL)).wait();
  const receipt = await (await contract.batchPay(payments)).wait();
  assert.deepEqual(await balances(), [SUPPLY - TOTAL, FIRST, SECOND, THIRD, 0n]);
  assert.equal(await token.allowance(payer.address, address), 0n);
  assert.deepEqual(executionEvents(receipt, address, contract.interface), [
    ...payments.map(({ paymentId, recipient, amount }) =>
      ["PaymentExecuted", payer.address, paymentId, recipient, amount]),
    ["BatchExecuted", payer.address, 3n, TOTAL],
  ]);
  for (const { paymentId } of payments) {
    assert.equal(await contract.processedPayments(payer.address, paymentId), true);
  }
});

test("AtomicBatchPayment accepts a single payment", async (t) => {
  const { contract, address, token, payer, payments, balances } = await setup(t);
  await (await token.approve(address, FIRST)).wait();
  const receipt = await (await contract.batchPay([payments[0]])).wait();
  assert.deepEqual(await balances(), [SUPPLY - FIRST, FIRST, 0n, 0n, 0n]);
  assert.equal(await contract.processedPayments(payer.address, payments[0].paymentId), true);
  assert.deepEqual(executionEvents(receipt, address, contract.interface), [
    ["PaymentExecuted", payer.address, payments[0].paymentId, payments[0].recipient, FIRST],
    ["BatchExecuted", payer.address, 1n, FIRST],
  ]);
});

test("AtomicBatchPayment rejects empty and oversized batches", async (t) => {
  const { contract, payments } = await setup(t);
  for (const count of [0, 101]) {
    await expectError(() => contract.batchPay(Array(count).fill(payments[0])),
      contract.interface, "InvalidBatchSize", [BigInt(count)]);
  }
});

test("AtomicBatchPayment accepts exactly MAX_BATCH_SIZE payments", async (t) => {
  const { contract, address, token, payer, alice } = await setup(t);
  assert.equal(await contract.MAX_BATCH_SIZE(), 100n);
  const payments = Array.from({ length: 100 }, (_, index) => ({
    paymentId: paymentId(`limit-${index}`),
    recipient: alice.address,
    amount: units("0.000001"),
  }));
  const total = units("0.000100");
  await (await token.approve(address, total)).wait();
  const receipt = await (await contract.batchPay(payments)).wait();
  const events = executionEvents(receipt, address, contract.interface);
  assert.equal(events.length, 101);
  assert.deepEqual(events.at(-1), ["BatchExecuted", payer.address, 100n, total]);
  assert.equal(await token.balanceOf(alice.address), total);
  assert.equal(await token.balanceOf(payer.address), SUPPLY - total);
  for (const { paymentId } of payments) {
    assert.equal(await contract.processedPayments(payer.address, paymentId), true);
  }
});

test("AtomicBatchPayment rolls back duplicate IDs within a batch", async (t) => {
  const env = await setup(t);
  const { contract, address, token, payer, payments } = env;
  await (await token.approve(address, TOTAL)).wait();
  const [first, second, third] = payments;
  await assertRollback(env, () => contract.batchPay([
    first, { ...second, paymentId: first.paymentId }, third,
  ], { gasLimit: 1_000_000n }), "contract", "PaymentAlreadyProcessed", [
    payer.address, first.paymentId,
  ]);
});

test("AtomicBatchPayment rejects previously processed IDs and preserves existing state", async (t) => {
  const env = await setup(t);
  const { contract, address, token, payer, payments } = env;
  const [first, second, third] = payments;
  await (await token.approve(address, FIRST + TOTAL)).wait();
  await (await contract.batchPay([first])).wait();
  await assertRollback(env, () => contract.batchPay([second, first, third], { gasLimit: 1_000_000n }),
    "contract", "PaymentAlreadyProcessed", [payer.address, first.paymentId]);
  assert.equal(await contract.processedPayments(payer.address, first.paymentId), true);
});

for (const [error, invalid] of [
  ["ZeroPaymentId", { paymentId: ZeroHash }],
  ["ZeroRecipient", { recipient: ZeroAddress }],
  ["ZeroAmount", { amount: 0n }],
] as const) {
  test(`AtomicBatchPayment rolls back for a middle payment with ${error}`, async (t) => {
    const env = await setup(t);
    const { contract, address, token, payments } = env;
    const [first, second, third] = payments;
    await (await token.approve(address, TOTAL)).wait();
    await assertRollback(env, () => contract.batchPay([
      first, { ...second, ...invalid }, third,
    ], { gasLimit: 1_000_000n }), "contract", error);
  });
}

test("AtomicBatchPayment rolls back an earlier transfer on insufficient allowance and permits a retry", async (t) => {
  const env = await setup(t);
  const { contract, address, token, payer, payments, balances } = env;
  await (await token.approve(address, FIRST)).wait();
  await assertRollback(env, () => contract.batchPay(payments, { gasLimit: 1_000_000n }),
    "token", "ERC20InsufficientAllowance", [address, 0n, SECOND]);

  await (await token.approve(address, TOTAL)).wait();
  await (await contract.batchPay(payments)).wait();
  assert.deepEqual(await balances(), [SUPPLY - TOTAL, FIRST, SECOND, THIRD, 0n]);
  for (const { paymentId } of payments) {
    assert.equal(await contract.processedPayments(payer.address, paymentId), true);
  }
});

test("AtomicBatchPayment rolls back an earlier transfer on insufficient balance", async (t) => {
  const env = await setup(t);
  const { contract, address, token, payer, payments } = env;
  const [first, second, third] = payments;
  await (await token.approve(address, FIRST + SUPPLY + THIRD)).wait();
  await assertRollback(env, () => contract.batchPay([
    first, { ...second, amount: SUPPLY }, third,
  ], { gasLimit: 1_000_000n }), "token", "ERC20InsufficientBalance", [
    payer.address, SUPPLY - FIRST, SUPPLY,
  ]);
});

test("AtomicBatchPayment maintains independent ID namespaces for distinct payers", async (t) => {
  const { contract, address, token, payer, other, bob, payments } = await setup(t);
  const [first] = payments;
  await (await token.approve(address, FIRST)).wait();
  await (await contract.batchPay([first])).wait();
  await (await token.transfer(other.address, FIRST)).wait();
  await (await token.connect(other).getFunction("approve")(address, FIRST)).wait();
  await (await contract.connect(other).getFunction("batchPay")([
    { ...first, recipient: bob.address },
  ])).wait();
  assert.equal(await contract.processedPayments(payer.address, first.paymentId), true);
  assert.equal(await contract.processedPayments(other.address, first.paymentId), true);
  assert.equal(await token.balanceOf(bob.address), FIRST);
  assert.equal(await token.balanceOf(first.recipient), FIRST);
});

test("AtomicBatchPayment cannot spend the approved balance of another payer", async (t) => {
  const env = await setup(t);
  const { contract, address, token, other, payments } = env;
  await (await token.approve(address, TOTAL)).wait();
  await assertRollback(env, () => contract.connect(other).getFunction("batchPay")(
    payments, { gasLimit: 1_000_000n },
  ), "token", "ERC20InsufficientAllowance", [address, 0n, FIRST]);
  for (const { paymentId } of payments) {
    assert.equal(await contract.processedPayments(other.address, paymentId), false);
  }
});

test("AtomicBatchPayment rejects zero and code-free token addresses", async (t) => {
  const { contract, deploy, alice } = await setup(t);
  for (const address of [ZeroAddress, alice.address]) {
    await expectError(() => deploy("AtomicBatchPayment", [address]),
      contract.interface, "InvalidToken", [address]);
  }
});

test("Payment execution instances do not share processed payment IDs", async (t) => {
  const { contract, address, token, deploy, payer, payments } = await setup(t);
  const individual = await deploy("IndividualPayment", [await token.getAddress()]);
  await individual.waitForDeployment();
  const [first] = payments;
  await (await token.approve(await individual.getAddress(), FIRST)).wait();
  await (await individual.pay(first.paymentId, first.recipient, FIRST)).wait();
  assert.equal(await contract.processedPayments(payer.address, first.paymentId), false);
  await (await token.approve(address, FIRST)).wait();
  await (await contract.batchPay([first])).wait();
  assert.equal(await individual.processedPayments(payer.address, first.paymentId), true);
  assert.equal(await contract.processedPayments(payer.address, first.paymentId), true);
  assert.equal(await token.balanceOf(first.recipient), FIRST * 2n);
});
