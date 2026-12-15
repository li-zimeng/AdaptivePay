// Reconstruct the frozen payment plans without contacting an RPC endpoint.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getAddress, id, Interface, keccak256 } from "ethers";

const root = "results/testnet-benchmark/adaptivepay-full-001";
const abi = new Interface([
  "function transfer(address to, uint256 value)",
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 value)",
  "function pay(bytes32 paymentId, address recipient, uint256 amount)",
  "function batchPay((bytes32 paymentId,address recipient,uint256 amount)[] payments)",
]);
const read = path => JSON.parse(readFileSync(path, "utf8"));
let checked = 0;
for (const network of ["sepolia", "base-sepolia"]) {
  const folder = `${root}/${network}`;
  const {metadata, experiments} = read(`${folder}/journal.json`);
  for (const experiment of experiments) {
    const key = experiment.experiment_id;
    const [state, size, , method] = key.split("-");
    const prefix = `AdaptivePay/Step5/v1/${metadata.run_id}/${metadata.config.name}/${key}`;
    const amount = BigInt(metadata.config.amount_base_units);
    const payments = Array.from({length:Number(size)}, (_,i)=>[
      id(`${prefix}/payment/${i}`), getAddress(`0x${id(`${prefix}/recipient/${i}`).slice(-40)}`), amount,
    ]);
    const spender = metadata.addresses[method === "individual" ? "i" : "b"];
    const actions = [
      ...(state === "existing" ? payments.map(([, address])=>["mint",[address,BigInt(metadata.config.existing_balance_base_units)],[],[address]]) : []),
      ["approve",[spender,amount*BigInt(size)+1n],[],[spender]],
      ...(method === "individual" ? payments.map(payment=>["pay",payment,[payment[0]],[payment[1]]]) :
        [["batchPay",[payments],payments.map(p=>p[0]),payments.map(p=>p[1])]]),
    ];
    assert.equal(actions.length,experiment.steps.length);
    actions.forEach(([name,args,ids,recipients],index)=>{
      const {step}=experiment.steps[index];
      const row=read(`${folder}/transactions/${key}-${index}.json`);
      assert.equal(keccak256(abi.encodeFunctionData(name,args)),step.data_hash);
      assert.deepEqual(row.payment_ids,ids);
      assert.deepEqual(row.recipient_addresses,recipients);
      checked++;
    });
  }
}
assert.equal(checked,576);
console.log(`${checked} calldata hashes, recipient lists and payment ID lists independently matched`);
