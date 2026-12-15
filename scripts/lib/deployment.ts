import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import hre from "hardhat";
import { Contract, ContractFactory, Interface, ZeroAddress, getCreateAddress, keccak256 } from "ethers";
import type { TransactionReceipt } from "ethers";
import { check, getSigner } from "./deployment-network.js";
import type { DeploymentContext, NetworkName } from "./deployment-network.js";
import { funding } from "./deployment-fees.js";
import type { Intent } from "./deployment-fees.js";
import { broadcastStep, idleNonce, readRecord, saveRecord, verifyStep, withLock } from "./deployment-journal.js";
import type { JournalStep } from "./deployment-journal.js";

export const contractNames = ["MockUSDC", "IndividualPayment", "AtomicBatchPayment"] as const;
type ContractName = (typeof contractNames)[number];
const INITIAL_SUPPLY = 1_000_000_000_000n;
const SOURCES = [...contractNames, "PaymentExecution"].map((name) => `contracts/${name}.sol`);

async function loadArtifact(name: ContractName) {
  const artifact = await hre.artifacts.readArtifact(name);
  const factory = new ContractFactory(artifact.abi, artifact.bytecode);
  return [name, {
    factory, abi: factory.interface, creation_bytecode_keccak256: keccak256(artifact.bytecode),
    runtime_template_keccak256: keccak256(artifact.deployedBytecode),
  }] as const;
}

export async function buildIdentity() {
  const buildIds = new Set(await Promise.all(contractNames.map((name) => hre.artifacts.getBuildInfoId(name))));
  const [buildId] = buildIds;
  check(buildIds.size === 1 && buildId, "Contract artifacts must share one compiler build. Run npm run compile.");
  const buildPath = await hre.artifacts.getBuildInfoPath(buildId);
  check(buildPath, "Solidity build info is missing. Run npm run compile.");
  const info = JSON.parse(await readFile(buildPath, "utf8"));
  const settings = info.input.settings;
  check(info.solcVersion === "0.8.28" && settings.evmVersion === "cancun", "Unexpected Solidity compiler configuration.");
  const artifactList = await Promise.all(contractNames.map(loadArtifact));
  const compiled = Object.fromEntries(artifactList) as Record<ContractName, (typeof artifactList)[number][1]>;
  const sourceHashes: Record<string, string> = {};
  for (const path of SOURCES) {
    const content = await readFile(path, "utf8");
    const sourceName = info.userSourceNameMap[path];
    check(info.input.sources[sourceName]?.content === content, "Local source differs from the compiled artifacts.");
    sourceHashes[path] = createHash("sha256").update(content).digest("hex");
  }
  const metadata = {
    build_id: buildId, solidity_version: info.solcVersion as string,
    solidity_long_version: info.solcLongVersion as string, evm_target: settings.evmVersion as string,
    optimizer_input: (settings.optimizer ?? null) as { enabled?: boolean; runs?: number } | null,
    optimizer_enabled: settings.optimizer?.enabled === true,
    source_sha256: sourceHashes,
    artifacts: Object.fromEntries(artifactList.map(([name, artifact]) => [name, {
      creation_bytecode_keccak256: artifact.creation_bytecode_keccak256,
      runtime_template_keccak256: artifact.runtime_template_keccak256,
    }])),
  };
  return { compiled, metadata };
}

type Build = Awaited<ReturnType<typeof buildIdentity>>;
interface DeploymentEntry {
  name: ContractName;
  address: string;
  constructor_arguments: [string];
  step: JournalStep;
  runtime_bytecode_keccak256: string | null;
  explorer_address_url: string | null;
}

interface DeploymentRecord {
  schema_version: 1;
  status: "in_progress" | "complete";
  network: NetworkName;
  chain_id: number;
  deployer: string;
  created_at_utc: string;
  completed_at_utc: string | null;
  compiler: Build["metadata"];
  contracts: DeploymentEntry[];
  reverted_attempts: DeploymentEntry[];
  verification: Verification | null;
}

interface Verification {
  status: "verified";
  verified_at_utc: string;
  initial_owner: string;
  initial_supply_base_units: string;
  current_owner: string;
  current_supply_base_units: string;
  token_name: string;
  token_symbol: string;
  decimals: number;
  max_batch_size: number;
  executors_reference_recorded_token: true;
  source_verification: "not_performed";
}

export async function recordDirectory(ctx: DeploymentContext, create = false) {
  if (ctx.config.explorer) return resolve("deployments");
  const local = process.env.ADAPTIVEPAY_LOCAL_RECORD_DIR;
  if (!local) {
    check(create && ctx.name === "hardhat", "Set ADAPTIVEPAY_LOCAL_RECORD_DIR for persistent local records.");
    return mkdtemp(join(tmpdir(), "adaptivepay-step41-local-"));
  }
  const path = resolve(local);
  check(path !== resolve("deployments"), "Use a separate directory for local records.");
  if (create) await mkdir(path, { recursive: true });
  return path;
}

function paths(ctx: DeploymentContext, dir: string) {
  const base = join(dir, ctx.config.slug);
  return { completed: `${base}.json`, progress: `${base}.in-progress.json`, lock: `${base}.lock` };
}

function validateHeader(ctx: DeploymentContext, record: DeploymentRecord, build: Build, signer?: string) {
  check(record.schema_version === 1 && record.network === ctx.name && record.chain_id === ctx.config.chainId
    && (record.status === "complete" || record.status === "in_progress")
    && Array.isArray(record.contracts) && record.contracts.length <= contractNames.length
    && Array.isArray(record.reverted_attempts)
    && (signer === undefined || record.deployer === signer), "Record network, deployer or schema mismatch.");
  check(JSON.stringify(record.compiler) === JSON.stringify(build.metadata),
    "Deployment record references a different build or source identity.");
}

async function creation(build: Build, name: ContractName, arg: string) {
  const data = (await build.compiled[name].factory.getDeployTransaction(arg)).data;
  check(data, "A contract artifact did not produce creation calldata.");
  return data;
}

async function localReference(build: Build) {
  const meta = JSON.parse(await readFile("results/local-gas/metadata.json", "utf8"));
  const rows = (await readFile("results/local-gas/overhead.csv", "utf8")).trim().split(/\r?\n/);
  const columns = rows.shift()?.split(",") ?? [];
  const idx = (key: string) => columns.indexOf(key);
  check(meta.complete && meta.chain_id === 31337 && meta.measurement_source === "local_hardhat_receipt"
    && meta.compiler.build_id === build.metadata.build_id
    && SOURCES.every((path) => meta.source_sha256[path] === build.metadata.source_sha256[path]),
  "The Step 3 local constructor-gas reference does not match this build.");
  const gasFor = (operation: string) => {
    const matches = rows.map((r) => r.split(",")).filter((r) => r[idx("operation")] === operation);
    const row = matches[0];
    check(matches.length === 1 && row[idx("status")] === "success"
      && row[idx("chain_id")] === "31337" && row[idx("measurement_source")] === "local_hardhat_receipt"
      && /^[1-9]\d*$/.test(row[idx("gas_used")]), "A required Step 3 setup receipt is unavailable.");
    return BigInt(row[idx("gas_used")]);
  };
  return { IndividualPayment: gasFor("deploy_individual"), AtomicBatchPayment: gasFor("deploy_atomic_batch") };
}

async function deploymentIntents(
  ctx: DeploymentContext, build: Build, nonce: number, start: number, existingToken?: string,
) {
  const { address } = getSigner(ctx);
  const tokenAddress = existingToken ?? getCreateAddress({ from: address, nonce });
  const reference = existingToken ? null : await localReference(build);
  const intents: Intent[] = [];
  for (const [offset, name] of contractNames.slice(start).entries()) {
    const arg = name === "MockUSDC" ? address : tokenAddress;
    const fallbackGas = name === "MockUSDC" ? undefined : reference?.[name];
    intents.push({ name, to: null, data: await creation(build, name, arg),
      nonce: nonce + offset, fallbackGas, useFallback: fallbackGas !== undefined });
  }
  return intents;
}

export async function preflight(ctx: DeploymentContext) {
  const build = await buildIdentity();
  const { address } = getSigner(ctx);
  const balance = await ctx.provider.getBalance(address);
  const nonce = await ctx.provider.getTransactionCount(address, "pending");
  const latest = await ctx.provider.getTransactionCount(address, "latest");
  const intents = await deploymentIntents(ctx, build, nonce, 0);
  const report = await funding(ctx, balance, intents);
  return nonce === latest ? report : { ...report, ready: false, readiness: "signer_has_pending_transactions" };
}

export function matchingEvents(receipt: TransactionReceipt, address: string, abi: Interface) {
  return receipt.logs.filter((log) => log.address === address).map((log) => {
    const parsed = abi.parseLog(log);
    check(parsed, "An expected contract event could not be decoded.");
    return [parsed.name, ...parsed.args];
  });
}

async function verifyEntry(ctx: DeploymentContext, record: DeploymentRecord, build: Build, index: number) {
  const entry = record.contracts[index];
  const name = contractNames[index];
  const arg = index === 0 ? record.deployer : record.contracts[0].address;
  check(entry.name === name && entry.constructor_arguments.length === 1
    && entry.constructor_arguments[0] === arg && entry.address === getCreateAddress({
      from: record.deployer, nonce: entry.step.nonce,
    }), "Recorded constructor arguments or deployment address do not match.");
  const observed = await verifyStep(ctx, record.deployer, entry.step,
    { name, to: null, data: await creation(build, name, arg), nonce: entry.step.nonce });
  entry.step.receipt = observed;
  if (observed.status === "reverted") return null;
  const receipt = await ctx.provider.getTransactionReceipt(observed.transaction_hash);
  const code = await ctx.provider.getCode(entry.address);
  check(receipt?.contractAddress === entry.address && code !== "0x", "Deployment receipt or deployed bytecode mismatch.");
  const codeHash = keccak256(code);
  check(entry.runtime_bytecode_keccak256 === null || entry.runtime_bytecode_keccak256 === codeHash,
    "Recorded runtime bytecode hash differs from the chain.");
  entry.runtime_bytecode_keccak256 = codeHash;
  return receipt;
}

async function verifyState(ctx: DeploymentContext, record: DeploymentRecord, build: Build) {
  check(record.contracts.length > 0, "No deployment contracts are recorded.");
  const receipts: TransactionReceipt[] = [];
  for (const index of record.contracts.keys()) {
    const receipt = await verifyEntry(ctx, record, build, index);
    check(receipt, "A recorded deployment transaction reverted. Review the recovery instructions.");
    receipts.push(receipt);
  }
  const tokenAddress = record.contracts[0].address;
  const { compiled } = build;
  const token = new Contract(tokenAddress, compiled.MockUSDC.abi, ctx.provider);
  const [name, symbol, decimals, owner, supply] = await Promise.all([
    token.name(), token.symbol(), token.decimals(), token.owner(), token.totalSupply(),
  ]);
  check(name === "AdaptivePay Mock USD Coin" && symbol === "mUSDC" && decimals === 6n,
    "MockUSDC metadata mismatch.");
  const events = matchingEvents(receipts[0], tokenAddress, compiled.MockUSDC.abi);
  check(events.length === 2 && events.some(([event, from, to]) =>
    event === "OwnershipTransferred" && from === ZeroAddress && to === record.deployer)
    && events.some(([event, from, to, amount]) =>
      event === "Transfer" && from === ZeroAddress && to === record.deployer && amount === INITIAL_SUPPLY),
  "Deployment-time owner or initial mint evidence mismatch.");

  for (const entry of record.contracts.slice(1)) {
    const executor = new Contract(entry.address, compiled[entry.name].abi, ctx.provider);
    check(await executor.token() === tokenAddress, "An executor references a different token.");
    if (entry.name === "AtomicBatchPayment") {
      check(await executor.MAX_BATCH_SIZE() === 100n, "MAX_BATCH_SIZE mismatch.");
    }
  }
  return { owner: String(owner), supply: String(supply) };
}

async function verifyComplete(ctx: DeploymentContext, record: DeploymentRecord, build: Build): Promise<Verification> {
  check(record.status === "complete" && record.contracts.length === contractNames.length,
    "A complete three-contract deployment record is required.");
  const { owner, supply } = await verifyState(ctx, record, build);
  return {
    status: "verified", verified_at_utc: new Date().toISOString(),
    initial_owner: record.deployer, initial_supply_base_units: INITIAL_SUPPLY.toString(),
    current_owner: owner, current_supply_base_units: supply, token_name: "AdaptivePay Mock USD Coin",
    token_symbol: "mUSDC", decimals: 6, max_batch_size: 100,
    executors_reference_recorded_token: true, source_verification: "not_performed",
  };
}

export async function verifyDeployment(ctx: DeploymentContext, dir: string, build: Build) {
  const { completed } = paths(ctx, dir);
  const record = await readRecord<DeploymentRecord>(completed);
  check(record, "No completed deployment record exists for the selected network.");
  validateHeader(ctx, record, build);
  const verification = await verifyComplete(ctx, record, build);
  return { record, verification };
}

export async function deploy(ctx: DeploymentContext, dir: string, build: Build) {
  const { address } = getSigner(ctx);
  const { completed, progress, lock } = paths(ctx, dir);
  return withLock(lock, async () => {
    const existing = await readRecord<DeploymentRecord>(completed);
    if (existing) {
      validateHeader(ctx, existing, build, address);
      return { record: existing, verification: await verifyComplete(ctx, existing, build), reused: true };
    }

    const saved = await readRecord<DeploymentRecord>(progress);
    const record: DeploymentRecord = saved ?? {
      schema_version: 1, status: "in_progress", network: ctx.name, chain_id: ctx.config.chainId,
      deployer: address, created_at_utc: new Date().toISOString(), completed_at_utc: null,
      compiler: build.metadata, contracts: [], reverted_attempts: [], verification: null,
    };
    validateHeader(ctx, record, build, address);
    if (record.contracts.length > 0) {
      // Reconcile the last intent by hash before allowing any new broadcast.
      const lastIndex = record.contracts.length - 1;
      const lastReceipt = await verifyEntry(ctx, record, build, lastIndex);
      if (!lastReceipt) {
        await saveRecord(progress, record);
        check(record.status === "in_progress" && process.env.ADAPTIVEPAY_RETRY_REVERTED_DEPLOY === "1",
          "A deployment reverted. Inspect the saved receipt before explicitly authorizing a retry.");
        record.reverted_attempts.push(record.contracts[lastIndex]);
        record.contracts.pop();
      }
      if (record.contracts.length > 0) await verifyState(ctx, record, build);
      await saveRecord(progress, record);
    }
    for (let index = record.contracts.length; index < contractNames.length; index++) {
      const nonce = await idleNonce(ctx);
      const intents = await deploymentIntents(ctx, build, nonce, index, record.contracts[0]?.address);
      const quote = await funding(ctx, await ctx.provider.getBalance(address), intents);
      console.log(JSON.stringify(quote, null, 2));
      check(quote.ready, "Deployment readiness failed. No new transaction submitted.");
      const name = contractNames[index];
      const expected = getCreateAddress({ from: address, nonce });
      const arg = index === 0 ? address : record.contracts[0].address;
      const entry = (step: JournalStep): DeploymentEntry => ({
        name, address: expected, constructor_arguments: [arg], step, runtime_bytecode_keccak256: null,
        explorer_address_url: ctx.config.explorer ? `${ctx.config.explorer}/address/${expected}` : null,
      });
      const step = await broadcastStep(ctx, intents[0], quote, async (savedStep) => {
        record.contracts[index] = entry(savedStep);
        await saveRecord(progress, record);
      });
      check(step.receipt?.status === "success", "Deployment reverted. Journal preserved for review.");
      await verifyState(ctx, record, build);
      await saveRecord(progress, record);
    }

    record.status = "complete";
    record.completed_at_utc ??= new Date().toISOString();
    const verification = await verifyComplete(ctx, record, build);
    record.verification = verification;
    await saveRecord(progress, record);
    check(!(await readRecord(completed)), "Completed deployment record already exists. Refusing to overwrite it.");
    await link(progress, completed);
    await unlink(progress);
    return { record, verification, reused: false };
  });
}

export function publicDeploymentSummary(record: DeploymentRecord, verification: Verification) {
  return {
    network: record.network, chain_id: record.chain_id, deployer: record.deployer,
    status: record.status, verification,
    contracts: record.contracts.map(({ step, ...entry }) => ({ ...entry, receipt: step.receipt })),
  };
}

export type VerifiedDeployment = Awaited<ReturnType<typeof verifyDeployment>>["record"];
