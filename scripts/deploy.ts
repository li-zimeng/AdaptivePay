import { buildIdentity, deploy, publicDeploymentSummary, recordDirectory } from "./lib/deployment.js";
import { check, command, getSigner } from "./lib/deployment-network.js";
import { smoke } from "./lib/deployment-smoke.js";

await command("deploy", async (ctx) => {
  const build = await buildIdentity();
  const directory = await recordDirectory(ctx, true);
  const { record, verification, reused } = await deploy(ctx, directory, build);
  console.log(JSON.stringify({ directory, reused, ...publicDeploymentSummary(record, verification) }, null, 2));

  if (ctx.name === "hardhat") {
    // The in-process chain exists only for this command. Verify and pay on that same instance.
    const { address } = getSigner(ctx);
    const deployNonce = await ctx.provider.getTransactionCount(address);
    const deploymentReplay = await deploy(ctx, directory, build);
    check(deploymentReplay.reused && await ctx.provider.getTransactionCount(address) === deployNonce,
      "Completed local deployment was not reused without a new transaction.");
    const outcome = await smoke(ctx, directory, build);
    const smokeNonce = await ctx.provider.getTransactionCount(address);
    check(smokeNonce === deployNonce + 4, "Unexpected local smoke transaction count.");
    const smokeReplay = await smoke(ctx, directory, build);
    check(smokeReplay.reused && await ctx.provider.getTransactionCount(address) === smokeNonce,
      "Completed local smoke run was not reused without a new transaction.");
    console.log(JSON.stringify({ local_deployment_replay_reused: deploymentReplay.reused,
      local_smoke_replay_reused: smokeReplay.reused, smoke: outcome }, null, 2));
  }
});
