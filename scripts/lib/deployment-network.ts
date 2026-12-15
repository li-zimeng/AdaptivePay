import hre from "hardhat";
import { FetchRequest, JsonRpcProvider, Wallet, getAddress } from "ethers";
import type { Provider, Signer } from "ethers";

const networks = {
  hardhat: { chainId: 31337, slug: "hardhat", explorer: null, rpc: null, key: null },
  localhost: { chainId: 31337, slug: "localhost", explorer: null, rpc: null, key: null },
  sepolia: { chainId: 11155111, slug: "sepolia", explorer: "https://sepolia.etherscan.io",
    rpc: "SEPOLIA_RPC_URL", key: "SEPOLIA_PRIVATE_KEY" },
  baseSepolia: { chainId: 84532, slug: "base-sepolia", explorer: "https://sepolia.basescan.org",
    rpc: "BASE_SEPOLIA_RPC_URL", key: "BASE_SEPOLIA_PRIVATE_KEY" },
} as const;

export type NetworkName = keyof typeof networks;
type Operation = "preflight" | "deploy" | "verify" | "smoke" | "benchmark-preflight" | "benchmark";

export class DeploymentError extends Error {}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DeploymentError(message);
}

export function publicMessage(error: unknown, fallback: string) {
  // Provider errors can embed endpoint URLs, RPC request data, or credential values.
  return error instanceof DeploymentError ? error.message : fallback;
}

function rpcEndpoint(value: string | undefined, variable: string) {
  check(value, `Set ${variable} before connecting.`);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DeploymentError(`${variable} must contain a valid RPC URL.`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  check(parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback),
    "The RPC URL must use HTTPS or loopback HTTP.");
  return parsed.href;
}

export interface DeploymentContext {
  name: NetworkName;
  config: (typeof networks)[NetworkName];
  provider: Provider & { send(method: string, params: unknown[]): Promise<unknown> };
  signer: Signer | null;
  wallet: Wallet | null;
  address: string | null;
  localRecipients: [string, string] | null;
  close(): Promise<void>;
}

export function getSigner(ctx: DeploymentContext) {
  check(ctx.signer && ctx.address, "This operation requires a configured signer.");
  return { signer: ctx.signer, address: ctx.address };
}

export async function assertChain(ctx: Pick<DeploymentContext, "provider" | "config">) {
  let raw: unknown;
  try {
    raw = await ctx.provider.send("eth_chainId", []);
  } catch {
    throw new DeploymentError("RPC did not return a chain ID. Check endpoint availability.");
  }
  check(typeof raw === "string" && /^0x[\da-f]+$/i.test(raw), "RPC returned an invalid chain ID.");
  const chainId = BigInt(raw);
  check(chainId === BigInt(ctx.config.chainId),
    `Chain ID mismatch. Expected ${ctx.config.chainId}, received ${chainId}.`);
}

export async function openNetwork(operation: Operation): Promise<DeploymentContext> {
  const selection = hre.globalOptions.network;
  check(typeof selection === "string" && Object.hasOwn(networks, selection),
    "Select an allowed network with --network: hardhat, localhost, sepolia, or baseSepolia.");
  const name = selection as NetworkName;
  const config = networks[name];
  if (config.explorer && operation === "deploy") {
    check(process.env.ADAPTIVEPAY_ALLOW_TESTNET_DEPLOY === "1",
      "Public deployment blocked. Explicit ADAPTIVEPAY_ALLOW_TESTNET_DEPLOY=1 is required.");
  }
  if (config.explorer && operation === "smoke") {
    check(process.env.ADAPTIVEPAY_ALLOW_TESTNET_SMOKE === "1",
      "Public smoke test blocked. Explicit ADAPTIVEPAY_ALLOW_TESTNET_SMOKE=1 is required.");
  }

  if (config.explorer && operation === "benchmark") {
    check(process.env.ADAPTIVEPAY_ALLOW_TESTNET_BENCHMARK === "1",
      "Public benchmark blocked. Explicit ADAPTIVEPAY_ALLOW_TESTNET_BENCHMARK=1 is required.");
  }

  const needsSigner = operation !== "verify";
  if (config.rpc) {
    const request = new FetchRequest(rpcEndpoint(process.env[config.rpc], config.rpc));
    request.timeout = 15_000;
    const provider = new JsonRpcProvider(request, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
    try {
      await assertChain({ provider, config });
      let wallet: Wallet | null = null;
      if (needsSigner) {
        const key = process.env[config.key];
        check(key && /^(0x)?[0-9a-fA-F]{64}$/.test(key), `Set a valid ${config.key} securely.`);
        try {
          wallet = new Wallet(key.startsWith("0x") ? key : `0x${key}`, provider);
        } catch {
          throw new DeploymentError(`The configured ${config.key} is invalid.`);
        }
      }
      return { name, config, provider, signer: wallet, wallet, address: wallet?.address ?? null, localRecipients: null,
        close: async () => provider.destroy() };
    } catch (error) {
      provider.destroy();
      throw error;
    }
  }

  const connection = await hre.network.create(name);
  try {
    const provider = connection.ethers.provider;
    await assertChain({ provider, config });
    const signers = needsSigner ? await connection.ethers.getSigners() : [];
    const signer = signers[0] ?? null;
    const address = signer ? getAddress(await signer.getAddress()) : null;
    const localRecipients: [string, string] | null = signers.length >= 3
      ? [await signers[1].getAddress(), await signers[2].getAddress()] : null;
    return { name, config, provider, signer, wallet: null, address, localRecipients, close: () => connection.close() };
  } catch (error) {
    await connection.close();
    throw error;
  }
}

export async function command(operation: Operation, action: (ctx: DeploymentContext) => Promise<void>) {
  let ctx: DeploymentContext | undefined;
  try {
    ctx = await openNetwork(operation);
    await action(ctx);
  } catch (error) {
    console.error(publicMessage(error, `The ${operation} operation failed. Inspect network availability and any saved progress record.`));
    process.exitCode = 1;
  } finally {
    await ctx?.close();
  }
}
