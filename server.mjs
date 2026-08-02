import { spawn } from "child_process";
import { createServer } from "http";
import { request as httpRequest } from "http";

const MCP_BIN = "/usr/local/bin/codebase-memory-mcp";
const PORT = 9749;
const UI_PORT = 9750;
const sessions = new Map();
let child = null;
let initialized = false;

function sendInit(c) {
  if (initialized) return;
  const msg = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "keepalive", version: "1.0.0" },
    },
  }) + "\n";
  if (c.stdin.writable) {
    c.stdin.write(msg);
    initialized = true;
  }
}

function startChild() {
  if (child) {
    console.log("startChild: child already running pid=" + child.pid);
    return child;
  }

  console.log("startChild: spawning " + MCP_BIN);
  const c = spawn(MCP_BIN, ["--ui=true", "--port=" + UI_PORT], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  console.log("startChild: spawned pid=" + c.pid);

  c.on("error", (err) => {
    console.error("startChild spawn error:", err.message);
  });

  let buffer = "";

  c.stdout.on("data", (data) => {
    buffer += data.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        for (const [, res] of sessions) {
          res.write("data: " + JSON.stringify(msg) + "\n\n");
        }
      } catch {
        console.log("[child]", trimmed);
      }
    }
  });

  c.stderr.on("data", (data) => {
    console.error("[child]", data.toString());
  });

  c.on("exit", (code) => {
    console.log("child exited " + code + ", restarting in 1s...");
    child = null;
    initialized = false;
    setTimeout(startChild, 1000);
  });

  child = c;

  setTimeout(() => sendInit(c), 500);

  setInterval(() => {
    if (child && child.stdin.writable && initialized) {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "ping",
          params: {},
        }) + "\n"
      );
    }
  }, 10000);

  return c;
}

startChild();

const server = createServer((req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
    return;
  }

  if (req.url === "/sse" && req.method === "GET") {
    const sessionId =
      Date.now().toString(36) + Math.random().toString(36).slice(2);

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    });

    sessions.set(sessionId, res);

    res.on("close", () => {
      sessions.delete(sessionId);
    });

    res.write("event: endpoint\ndata: /messages?sessionId=" + sessionId + "\n\n");
    return;
  }

  if (req.method === "POST" && req.url.startsWith("/messages")) {
    const sessionId = new URL(req.url, "http://" + req.headers.host).searchParams.get(
      "sessionId"
    );
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        const message = JSON.parse(body);
        const c = startChild();
        if (c && c.stdin.writable) {
          c.stdin.write(JSON.stringify(message) + "\n");
        }
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", result: {} }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  const proxyReq = httpRequest(
    {
      hostname: "127.0.0.1",
      port: UI_PORT,
      path: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        Host: "127.0.0.1:" + UI_PORT,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("error", (err) => {
    console.error("proxy error", err.message);
    res.writeHead(502);
    res.end("UI not ready");
  });

  if (req.method !== "GET" && req.method !== "HEAD") {
    req.pipe(proxyReq);
  } else {
    proxyReq.end();
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Proxy on :" + PORT);
});
