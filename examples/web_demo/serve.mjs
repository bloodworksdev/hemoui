// Zero-dependency local HTTP server for examples/web_demo.
// Serves workspace assets + mock /api/status endpoint for non-blocking fetch testing.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const port = Number(process.env.PORT || 4173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

let statusHits = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);

  if (url.pathname === "/api/status") {
    statusHits++;
    const payload = JSON.stringify({
      ok: true,
      service: "bloodui_web",
      hits: statusHits,
      singleThreadSafe: true,
    });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(payload);
    return;
  }

  let rel = url.pathname === "/" ? "/examples/web_demo/index.html" : url.pathname;
  const resolved = path.resolve(repoRoot, "." + rel);
  if (!resolved.startsWith(repoRoot)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`bloodui web_demo listening on http://127.0.0.1:${port}/examples/web_demo/index.html`);
});
