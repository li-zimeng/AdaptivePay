import { buildIdentity, publicDeploymentSummary, recordDirectory, verifyDeployment } from "./lib/deployment.js";
import { command } from "./lib/deployment-network.js";

await command("verify", async (ctx) => {
  const { record, verification } = await verifyDeployment(ctx, await recordDirectory(ctx), await buildIdentity());
  console.log(JSON.stringify(publicDeploymentSummary(record, verification), null, 2));
});
