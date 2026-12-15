import { preflight } from "./lib/deployment.js";
import { command } from "./lib/deployment-network.js";

await command("preflight", async (ctx) => {
  const report = await preflight(ctx);
  console.log(JSON.stringify(report, null, 2));
  if (!report.ready) process.exitCode = 1;
});
