import assert from "node:assert/strict";
import { test } from "node:test";
import { ZeroAddress } from "ethers";
import { expectError, fixture, units } from "./fixtures.js";

test("MockUSDC metadata, owner and initial supply", async (t) => {
  const { connection, token, payer } = await fixture();
  t.after(() => connection.close());
  assert.equal(await token.name(), "AdaptivePay Mock USD Coin");
  assert.equal(await token.symbol(), "mUSDC");
  assert.equal(await token.decimals(), 6n);
  assert.equal(await token.owner(), payer.address);
  assert.equal(await token.totalSupply(), units("1000000"));
  assert.equal(await token.balanceOf(payer.address), units("1000000"));
});

test("MockUSDC restricts minting to its owner", async (t) => {
  const { connection, token, alice } = await fixture();
  t.after(() => connection.close());
  await (await token.mint(alice.address, units("2.000001"))).wait();
  await expectError(
    () => token.connect(alice).getFunction("mint")(alice.address, units("1")),
    token.interface, "OwnableUnauthorizedAccount", [alice.address],
  );
  assert.equal(await token.balanceOf(alice.address), units("2.000001"));
  assert.equal(await token.totalSupply(), units("1000002.000001"));
});

test("MockUSDC provides standard transfer, approve, and transferFrom", async (t) => {
  const { connection, token, payer, alice, bob } = await fixture();
  t.after(() => connection.close());
  await (await token.transfer(alice.address, units("1.234567"))).wait();
  await (await token.approve(alice.address, units("3"))).wait();
  assert.equal(await token.allowance(payer.address, alice.address), units("3"));
  await (await token.connect(alice).getFunction("transferFrom")(
    payer.address, bob.address, units("2"),
  )).wait();
  assert.equal(await token.allowance(payer.address, alice.address), units("1"));
  assert.equal(await token.balanceOf(payer.address), units("999996.765433"));
  assert.equal(await token.balanceOf(alice.address), units("1.234567"));
  assert.equal(await token.balanceOf(bob.address), units("2"));
  assert.equal(await token.totalSupply(), units("1000000"));
});

test("MockUSDC rejects a zero initial owner", async (t) => {
  const { connection, token, deploy } = await fixture();
  t.after(() => connection.close());
  await expectError(() => deploy("MockUSDC", [ZeroAddress]), token.interface,
    "OwnableInvalidOwner", [ZeroAddress]);
});
