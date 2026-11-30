// Serve the harness page and the plugin bundle for the browser check.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const ROOT = new URL(".", import.meta.url).pathname;
const LIB = join(ROOT, "..", "lib");
const server = http.createServer(async (req, res) => {
  const url = new URL(String(req.url), "http://localhost");
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const base = path.startsWith("/lib/") ? LIB : ROOT;
  const file = normalize(join(base, path.replace(/^\/lib\//, "").replace(/^\//, "")));
  try {
    const body = await readFile(file);
    const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8" }[extname(file)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
});
const port = Number(process.env.PORT ?? 8099);
server.listen(port, "127.0.0.1", () => console.log(`harness on http://127.0.0.1:${port}/`));
