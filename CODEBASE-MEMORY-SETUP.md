# Codebase Memory MCP — Setup & Runbook

How the `codebase-memory-mcp` knowledge graph is wired in this environment, and how to keep it current.

## What it is
`codebase-memory-mcp` (by DeusData) indexes codebases into a persistent knowledge graph
(158-language support, type-aware LSP, similarity/semantic edges, cross-repo intelligence).
Agents (Kilo) query it via MCP tools: `index_repository`, `list_projects`, `search_graph`,
`query_graph`, `get_architecture`, `trace_path`, `get_code_snippet`, `index_status`,
`manage_adr`, etc.

## Two instances
| Instance | Location | Purpose |
|----------|----------|---------|
| **Local binary** | `F:\MCP Database\codebase-memory-mcp.exe` | Does the actual indexing. Reads repos over SMB, writes the graph store. |
| **Remote server** | `http://<<ZIMA_HOST>>:9749` (UI: `?tab=stats`) | Runs in a Docker container on ZimaOS. Serves the graph UI and MCP to clients. **Cannot read the repo files itself** (see caveat). |

## The shared graph store (the key idea)
Both instances read/write the SAME store, exposed via the SMB share:

```
\\172.22.0.1\ZimaOS-HD\AppData\codebase-memory-mcp\.cache\codebase-memory-mcp
```

- On the ZimaOS host this is `/DATA/AppData/codebase-memory-mcp`, which the Docker
  container mounts as `/data` (see `docker-compose.yml`: `- /DATA/AppData/codebase-memory-mcp:/data`).
- The environment variable `CBM_CACHE_DIR` points the binary at this store.
  It is set **persistently (User env var)** to the path above, so every local run lands here.

Because the store is shared, the local binary can index the repos (it can read them over
SMB) and the remote server's UI immediately reflects the result (it reads the same store).

## CRITICAL CAVEAT — the remote container cannot index
The Docker container only bind-mounts `/DATA/AppData/codebase-memory-mcp` as `/data`.
It does **NOT** have `/DATA/AppData/Projects` mounted, so `index_repository` run against
the remote server crashes (`Indexing worker crashed on a file`).

**Therefore: always index from the LOCAL binary** (which reaches the repos via SMB at
`\\172.22.0.1\ZimaOS-HD\AppData\Projects\<project>`). The graph is written to the shared
store and the remote UI picks it up via its watcher — no container restart needed.

## How to index
CLI (local binary), one project:
```powershell
$env:CBM_CACHE_DIR = "\\172.22.0.1\ZimaOS-HD\AppData\codebase-memory-mcp\.cache\codebase-memory-mcp"
& "F:\MCP Database\codebase-memory-mcp.exe" cli index_repository `
   --repo-path "\\172.22.0.1\ZimaOS-HD\AppData\Projects\<Project>" `
   --mode moderate
```
Modes: `fast` (filtered files, no similarity), `moderate` (LSP + similarity, recommended),
`full` (all files + semantic), `cross-repo-intelligence` (match Routes/Channels across projects).

Or use the **remote UI** at `http://<<ZIMA_HOST>>:9749/?tab=stats` — its index button
triggers indexing through the pipeline above (the store is shared).

## Cross-repo intelligence
Run with `--mode cross-repo-intelligence --target-projects '["*"]'` (best done through the
MCP server, which expands `["*"]`; the `cli` mangles large `--target-projects` arrays).
**Result for these 11 projects: 0 cross-repo edges** — they are independent apps with no
inter-service HTTP/RPC/GraphQL/gRPC/tRPC/Channel calls. The feature only detects API-level
connections, not shared deps/config.

## Auto-update behavior
- `auto_watch` = **true** → an already-indexed repo is incrementally updated when its files change.
- `auto_index` = **false** → new projects / structural changes are NOT auto-discovered.
- The web UI only renders the stored graph; it does **not** scan the directories live.
- **To keep it current:** re-run `index_repository` when code changes significantly or when
  adding a project. The UI refreshes from the store automatically after indexing.

## Local UI / SSE helper
`F:\MCP Database\server-local.mjs` is a local proxy (same as the docker `server.mjs`) that
spawns the Windows binary and exposes:
- UI on `http://localhost:9750`
- SSE MCP on `http://localhost:9748/sse`

Use this if you want a local UI/server instead of the remote one. (Running both the remote
server and a local instance is fine — they share the store.)

## Kilo MCP config
Global config `C:\Users\brgjr\.config\kilo\kilo.jsonc` points the `codebase-memory` MCP at
the local binary:
```json
"codebase-memory": { "type": "local", "command": ["F:\\MCP Database\\codebase-memory-mcp.exe"] }
```
(The previous config bridged to the remote at `<<ZIMA_HOST>>:9749`, which could not index
the repos — that is why projects appeared empty.)

## Indexed projects (as of setup)
DeadVisionAi, FactorApp, ModelRouter, my-electron-app, odot-dashboard, radioapp,
"satelite app", SpotifyConnectLocal, Watch-Later, WFProfileManager, WFProj.
Cache location: `C:\Users\brgjr\.cache\codebase-memory-mcp` (local default before the
shared SMB store was adopted) and the shared store above.

## Indexed projects (added later)
Zima-MCP, memory-mcp-dockerfiles (and re-indexed ModelRouter) — see relationships below.

## MCP Infrastructure Relationships (verified 2026-07-14)
The three MCP/infra projects in this environment are **independent services with no
inter-service code connections**. Verified two ways: (1) reading the source directly, and
(2) `cross-repo-intelligence` across all three → `total_cross_edges: 0` (no
CROSS_HTTP_CALLS / CROSS_ASYNC_CALLS / CROSS_CHANNEL / CROSS_GRPC / CROSS_GRAPHQL / CROSS_TRPC).

| Project | What it actually does | Talks to |
|---------|----------------------|----------|
| **Zima-MCP** (`Zima-MCP/`) | Standalone MCP server (stdio transport) exposing SSH terminal tools (`terminal_connect`, `terminal_execute`, `terminal_write`, `terminal_read`, `terminal_disconnect`, `list_sessions`, `terminal_status`). Opens bash shells on the ZimaOS server. | ZimaOS host via SSH only. No references to the other MCPs. |
| **memory-mcp** (`memory-mcp-dockerfiles/`) | Keepalive/proxy wrapper (`server.mjs`) that spawns the local `codebase-memory-mcp` binary over stdio and proxies its UI (`127.0.0.1:9750`). This is the tool that powers the knowledge graph above. | Local `codebase-memory-mcp` binary + UI port only. No network calls to the other MCPs. |
| **ModelRouter** (`ModelRouter/`) | LLM routing proxy (FastAPI + httpx). Classifies tasks, scores providers, SSE-streams to OpenAI/Anthropic/Ollama/LM Studio/llama.cpp; optional Odysseus SQLite DB. | LLM provider APIs + optional Odysseus DB. No references to the other MCPs. |

### Accurate relationship for the portfolio graph (Dev_Portfolio/index.html)
- `memory-mcp` does **NOT** connect to `zima-mcp`, and does **NOT** connect to `modelrouter`
  in code. The previous `memory-mcp → zima-mcp` edge was not backed by the source, and
  repointing it at `modelrouter` would be equally inaccurate (ModelRouter has no link to it).
- The real link is **co-location on the ZimaOS server** (the `zimaos` project), not a
  direct service-to-service call:
  - `zima-mcp → zimaos` (SSH into the server)
  - `memory-mcp → zimaos` (the Docker container runs on the server)
  - `modelrouter` is independent (no edge to the others).
- Recommended HTML fix (not yet applied): change `memory-mcp.connections` from
  `['zima-mcp']` to `['zimaos']` so the graph reflects co-location rather than a false
  service-to-service link.
