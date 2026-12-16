// HTTP/2 in front of the sync-room fixture's two dev servers:
//   node packages/client/test/h2-front.mjs
// then open https://localhost:5543/test/sync-room.html (the viewer's frame is
// on 5544), in a browser that takes a self-made certificate
// (--ignore-certificate-errors for a headless Chrome).
//
// Why: Discord's proxy, which every player's downloads go through, speaks
// HTTP/2, where a page runs as many downloads at once as it asks for — thirty
// and more of a segment's parts. The dev servers speak HTTP/1.1, over which
// Chrome runs six at once per host and holds the rest back: on 15 December
// "Viewers far away" had its farthest viewer at six downloads at once 82% of
// the time, its segments in at 5 Mbps for an 8 Mbps stream, and 24 downloads
// each a second and a half from their first byte took 6.1 s, four rounds of
// six. Through this, all of them at once.
//
// Each port passes everything to its dev server — pages, the API it proxies
// on to the sync-room server, and WebSockets (the room's /ws, Vite's own) —
// over as many connections as it needs.
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

/** Front port → dev server port. */
const PORTS = new Map([[5543, 5179], [5544, 5180]]);

// A self-made certificate for localhost and its subdomains, made once.
const dir = path.join(os.tmpdir(), "pdt-h2-front");
const keyFile = path.join(dir, "key.pem");
const certFile = path.join(dir, "cert.pem");
if (!fs.existsSync(certFile)) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650",
    "-keyout", keyFile, "-out", certFile, "-subj", "/CN=localhost",
    "-addext", "subjectAltName=DNS:localhost,DNS:*.localhost,IP:127.0.0.1"], { stdio: "ignore" });
}
const tls = { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };

/** As many connections to the dev server as there are downloads. */
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });

/** Request headers HTTP/2 has that HTTP/1.1 must not, or the other way round. */
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "http2-settings"]);

for (const [front, back] of PORTS) {
  const server = http2.createSecureServer({ ...tls, allowHTTP1: true, settings: { maxConcurrentStreams: 1000 } });
  server.on("request", (req, res) => {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (k.startsWith(":") || HOP.has(k)) continue;
      headers[k] = v;
    }
    headers.host = req.headers[":authority"] ?? req.headers.host ?? `localhost:${front}`;
    const out = http.request({ host: "localhost", port: back, method: req.method, path: req.url, headers, agent }, (answer) => {
      const answered = {};
      for (const [k, v] of Object.entries(answer.headers)) if (!HOP.has(k)) answered[k] = v;
      res.writeHead(answer.statusCode ?? 502, answered);
      answer.pipe(res);
      res.on("close", () => answer.destroy());
    });
    out.on("error", () => { if (!res.headersSent) { res.writeHead(502); } res.end(); });
    req.on("aborted", () => out.destroy());
    res.on("close", () => { if (!res.writableFinished) out.destroy(); });
    req.pipe(out);
  });
  // WebSockets come over HTTP/1.1: passed through as they are.
  server.on("upgrade", (req, socket, head) => {
    const up = net.connect(back, "localhost", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(lines.join("\r\n") + "\r\n\r\n");
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    const end = () => { up.destroy(); socket.destroy(); };
    up.on("error", end);
    socket.on("error", end);
  });
  server.listen(front, () => console.log(`HTTP/2 on https://localhost:${front} → http://localhost:${back}`));
}
