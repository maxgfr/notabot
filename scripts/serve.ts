// Serves dist/site at the root, as GitHub Pages does, then the pages of examples/host next to it, a
// fake OpenAI-compatible endpoint at /mock/v1, the example Worker at /worker/ (key "dev"), and
// /protected, a route gated by notabot/middleware with the same key.
// PORT=4174 by default.
import { createNotabot } from "../src/middleware/index";
import { mockLlm } from "./mock-llm";

const port = Number(process.env.PORT ?? 4174);
const workerPath = "../examples/cloudflare-worker/worker.ts";
const worker = (await import(workerPath)).default as {
  fetch(req: Request, env: Record<string, string>): Promise<Response>;
};
const workerEnv = {
  NOTABOT_HMAC_KEY: "dev",
  NOTABOT_SITE_SECRET: "dev-secret",
  MAX_NUMBER: "20000",
  BASE_PATH: "/worker",
};

// The same Worker pinned to one visible challenge, for the e2e tests of each (same key).
const slideEnv = { ...workerEnv, BASE_PATH: "/worker-slide", VISIBLE_CHALLENGES: "slide" };
const targetsEnv = { ...workerEnv, BASE_PATH: "/worker-targets", VISIBLE_CHALLENGES: "targets" };

const guard = createNotabot({ hmacKey: "dev", basePath: "/worker" });
const protectedRoute = guard.protect(() => Response.json({ ok: true, message: "welcome" }));

const SITE_HEADERS = {
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
};

Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/mock/v1/")) return mockLlm(req, url.pathname);
    if (url.pathname.startsWith("/worker/")) return worker.fetch(req, workerEnv);
    if (url.pathname.startsWith("/worker-slide/")) return worker.fetch(req, slideEnv);
    if (url.pathname.startsWith("/worker-targets/")) return worker.fetch(req, targetsEnv);
    if (url.pathname === "/protected") return protectedRoute(req);
    let path = `dist/site${decodeURIComponent(url.pathname)}`;
    if (path.endsWith("/")) path += "index.html";
    const file = Bun.file(path);
    if (await file.exists()) return new Response(file, { headers: SITE_HEADERS });
    const host = Bun.file(`examples/host${url.pathname}`);
    if (await host.exists()) return new Response(host);
    return new Response("Not found", { status: 404 });
  },
});
console.log(`http://localhost:${port}/`);
