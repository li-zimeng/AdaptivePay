import { buildIdentity, recordDirectory } from "./lib/deployment.js";
import { command } from "./lib/deployment-network.js";
import { smoke } from "./lib/deployment-smoke.js";

await command("smoke", async (ctx) => {
  const result = await smoke(ctx, await recordDirectory(ctx), await buildIdentity());
  console.log(JSON.stringify(result, null, 2));
});
