import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { figures, loadDashboard } from "./data.ts";
import { InputError, runSimulation, stringify } from "./simulation.ts";

export function dashboardHandler() {
  const dashboard = loadDashboard();
  const assets = new Map<string, readonly [string, string | Buffer]>([
    ["/", ["text/html; charset=utf-8", readFileSync(new URL("./public/index.html", import.meta.url))]],
    ["/app.js", ["text/javascript; charset=utf-8", readFileSync(new URL("./public/app.js", import.meta.url))]],
    ["/styles.css", ["text/css; charset=utf-8", readFileSync(new URL("./public/styles.css", import.meta.url))]],
    ...[...figures].map(([path, svg]) => [path, ["image/svg+xml; charset=utf-8", svg]] as const),
  ] as const);
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    const json = (status: number, value: unknown) => send(status, "application/json; charset=utf-8", stringify(value));
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET") {
      if (path === "/api/dashboard") return json(200, dashboard);
      const asset = assets.get(path);
      if (asset) return send(200, asset[0], asset[1]);
    }
    if (req.method === "POST" && path === "/api/simulate") {
      let size = 0;
      const parts: Buffer[] = [];
      try {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new InputError("Send JSON settings.");
        for await (const part of req.iterator({ destroyOnReturn: false })) {
          const chunk = Buffer.from(part);
          size += chunk.length;
          if (size > 4096) {
            res.setHeader("Connection", "close");
            return json(413, { error: "Settings payload exceeds 4 KB." });
          }
          parts.push(chunk);
        }
        return json(200, runSimulation(JSON.parse(Buffer.concat(parts).toString("utf8"))));
      } catch (error) {
        if (error instanceof InputError) return json(400, { error: error.message });
        if (error instanceof SyntaxError) return json(400, { error: "Invalid JSON settings." });
        return json(500, { error: "The local simulation could not complete." });
      }
    }
    return json(404, { error: "Page not found." });
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4317);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error("PORT must be 1024–65535.");
  createServer(dashboardHandler()).listen(port, "127.0.0.1", () =>
    console.log(`AdaptivePay Dashboard · http://127.0.0.1:${port}`));
}
