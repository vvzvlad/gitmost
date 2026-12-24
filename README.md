<div align="center">
    <h1><b>Gitmost</b></h1>
    <p>
        Open-source collaborative wiki and documentation software.
        <br />
        A fully-open community fork of <a href="https://github.com/docmost/docmost">Docmost</a>.
    </p>
</div>
<br />

**English** · [Русский](README.ru.md)

## About this fork

**Gitmost** is a community fork of [Docmost](https://github.com/docmost/docmost), an open-source
collaborative wiki and documentation app. It was forked from `docmost/docmost` on June 16, 2026
and has been modified by the Gitmost contributors since then.

The goal of the fork is a **100% open, AGPL-only build with no Enterprise-Edition (EE) code**:

- **No EE code at all.** All proprietary Enterprise-Edition sources were removed — the private
  `apps/server/src/ee` submodule, the `apps/client/src/ee` directory (201 files) and the
  `packages/ee` package are gone. There is no license gating: every feature is available to everyone.
- **Replacements are written from scratch.** Features that previously lived behind the enterprise
  license (e.g. comment resolution, the AI agent chat, the `/mcp` server) were re-implemented from
  scratch on top of the community codebase. No EE code is reused, and there is no
  entitlement/feature-flag wall.
- **No upsell.** There are no "buy a license" / "upgrade to Enterprise" banners, trial nags, or
  locked-feature placeholders anywhere in the UI.
- Authentication is email + password by default, with optional generic OIDC single sign-on (see
  [Single sign-on (OIDC)](#single-sign-on-oidc)); no LDAP/cloud/billing flows.

## What's different from Docmost

| Change | Details |
| --- | --- |
| **EE code removed** | Stripped all client and server Enterprise-Edition code; ships as a clean community/AGPL build with no license checks. |
| **Comment resolution** | Re-implemented from scratch as a community feature (resolve / re-open with Open/Resolved tabs). No EE code reused, available to anyone who can comment. A comment can also carry a suggested replacement for the passage it is anchored to, applied with one click. |
| **Embedded MCP server** | A community MCP server (`@docmost/mcp`, 55 tools) is served over HTTP at `/mcp` — no enterprise license required. Replaces the removed license-gated EE MCP. |
| **API keys** | Every user can mint personal API keys (**Settings → Account → API keys**); they are the credential MCP clients use for `/mcp`. |
| **AI agent chat** | Built-in AI agent chat over your wiki, written from scratch as a community feature — no enterprise license. The agent reads and edits pages on your behalf (scoped to your permissions), with full-text + vector (RAG) search and optional web access via external MCP servers. |
| **Git synchronization** | Two-way sync of a space with a git repository of Markdown files: edit in the wiki or in git, and `git clone` / `git push` a space over HTTP. Off by default. |
| **Local-first reading** | Pages open from a copy cached on the device instead of waiting for the server; when the server is unreachable you get that copy read-only with an "offline" banner instead of an error screen. A device that has not confirmed its session with the server for longer than `OFFLINE_GRACE` (default: the session lifetime) erases its cached copy. |
| **Rebranding** | App logo / name changed from *Docmost* to *Gitmost*. |
| **Compact page tree** | Default page-tree indentation reduced from 16px to 8px per nesting level. |
| **Persistent page-tree state** | The sidebar page tree remembers which nodes you expanded/collapsed across reloads — saved in the browser (localStorage), scoped per workspace + user so accounts sharing a browser don't clash. Upstream Docmost forgets the tree on every reload. |
| **CI / images** | Release CI publishes container images to GHCR (`ghcr.io/vvzvlad/gitmost`) using the built-in `GITHUB_TOKEN` instead of Docker Hub. |

### Embedded MCP server

Gitmost has **its own MCP server** — [docmost-mcp](https://github.com/vvzvlad/docmost-mcp),
a fork of [MrMartiniMo/docmost-mcp](https://github.com/MrMartiniMo/docmost-mcp) (MIT) that we
have substantially extended — **built directly into the app** and served at `/mcp`. It exposes
**55 agent-native tools**: surgical per-block edits (patch / insert / delete by id),
structure-preserving find/replace, scripted `(doc) => doc` transforms with a dry-run diff,
structured table editing, version history with diff / restore, comments, images, draw.io
diagrams, file upload / download and share links — all applied through Docmost's
real-time-collaboration layer, so a write never clobbers a concurrent human edit. A
whole-page overwrite is accepted only if the page still matches the version the agent read
(`baseHash`); otherwise it is rejected and nothing is written.

**Better than Docmost's own MCP.** Docmost's built-in MCP is an enterprise feature, and its
tools are coarse — read a page as Markdown, create / move / delete pages, replace a whole
page. Ours is built around how an agent actually edits: address one block and patch it, or
*program* the change, instead of round-tripping a ~100 KB document through the model on
every little fix. And it needs no enterprise license.

| | **Gitmost `/mcp` (our docmost-mcp)** | Docmost's built-in MCP |
| --- | :---: | :---: |
| **Enterprise license** | Not required | Required |
| **Tools** | 55, agent-native | Coarse (read Markdown, page CRUD, replace whole page) |
| **Per-block edits / find-replace / scripted transforms** | ✅ | — |
| **Structured table editing, version diff / restore** | ✅ | — |
| **Comments, images, share links** | ✅ | — |
| **Safe real-time-collab writes (no clobber)** | ✅ | — |

**Same server as standalone docmost-mcp — just bundled.** This is the exact
[docmost-mcp](https://github.com/vvzvlad/docmost-mcp) you can also run on its own; embedding
it doesn't make it more capable, you simply don't have to install and run a separate
process. An admin flips one toggle in **Workspace settings → AI**; then any MCP client
points at `${APP_URL}/mcp` with a personal API key (**Settings → Account → API keys**) in the
`Authorization: Bearer <api_key>` header. The agent acts with that key owner's permissions,
and revoking the key cuts it off immediately; no other credential is accepted. If `MCP_TOKEN`
is set on the server, every request must also carry it in the `X-MCP-Token` header.

### AI agent chat

Gitmost ships a **built-in AI agent chat** over your wiki — written from scratch as a
community feature, with no enterprise license. Open it from the page header; the agent can
**read and edit** your workspace on your behalf:

- **Full read + write toolset (56 tools).** Search and read pages, make surgical per-block
  and table edits, create / rename / move pages, diff and restore page history, and create /
  resolve comments — every action runs under *your* permissions (Docmost CASL), so the agent
  can never see or change anything you couldn't.
- **Safe by design.** The agent is given only **reversible** operations (page history +
  trash); permanent deletion is never exposed. Agent edits are marked in page history with an
  "AI agent" badge linking back to the chat.
- **Suggestions you accept with one click.** The agent can leave a comment that proposes a
  replacement for the passage it is anchored to; **Apply** swaps the text in and removes the
  comment.
- **Runs keep going without the tab.** Each turn runs on the server: closing the tab or losing
  the connection does not stop the agent, a reopened tab picks the running turn back up, and
  only **Stop** ends it. A queued message can interrupt the current turn and be sent right away.
- **Agent roles.** Admins define assistant personas with their own instructions and model, and
  can import ready-made roles from a multilingual catalog.
- **Search over your content.** Full-text search plus optional vector (RAG) semantic search
  across pages. With `AI_CHAT_VIEW_IMAGE=true` and a vision-capable model the agent can also
  look at the images on a page.
- **Web access via external MCP.** Admins can connect external MCP servers (e.g. Tavily) for
  the whole workspace, and every member can add personal ones under
  **Settings → Account → My MCP servers**.
- **Bring your own model.** Configure an OpenAI-compatible endpoint — OpenAI, OpenRouter, a
  local Ollama, or any self-hosted server — plus the model and API key in
  **Workspace settings → AI**. The key is encrypted and never leaves the server.

## Roadmap

### Done

- ✅ **MCP server** — embedded community MCP server served at `/mcp`.
- ✅ **macOS app** — native macOS app ([gitmost-app](https://github.com/vvzvlad/gitmost-app)) that embeds the UI with multi-server tabs.
- ✅ **AI chat** — built-in AI agent chat over your wiki content (read + write, RAG search, configurable provider, optional web access via external MCP).
- ✅ **Voice dictation** — microphone button in the AI agent chat and the page editor; audio is transcribed server-side (Whisper / OpenAI-compatible STT) via the workspace AI provider, with an admin toggle to show/hide it.
- ✅ **Page templates** — flag a page as a template and embed its whole content live into other pages; edits to the template propagate to every place it is inserted (whole-page transclusion on top of the existing synced blocks).
- ✅ **Public-share AI assistant** — anonymous visitors of a shared page can ask the AI agent, scoped strictly to that share's page tree (read-only, share-scoped search), behind a workspace toggle.
- ✅ **Footnotes** — academic-style footnotes: a numbered superscript reference inline (read it in place via a hover popover), with the note text living as a real, editable block at the bottom of the page; auto-numbered, collaboration-safe, and round-trips through Markdown export/import and the AI agent / MCP.
- ✅ **Temporary notes** — create a note as temporary and it auto-moves to Trash after a configurable per-workspace lifetime (default 24h) unless made permanent first; create one in a click from the Home screen, any space overview or the space sidebar.
- ✅ **Git synchronization** — two-way sync of a space with a Git repository of Markdown files, with `git clone` / `git push` over HTTP (see [Git synchronization](#git-synchronization)).
- ✅ **Offline reading** — pages open from the copy cached on the device, and stay readable (read-only) while the server is unreachable.

### Planned

- 🔭 **Viewer comments** — let read-only viewers leave comments.
- 🔭 **Password-protected pages** — protect individual pages / shares with a password.
- 🔭 **Windows / Linux app** — native desktop app for Windows and Linux.
- 🔭 **Mobile app** — mobile apps (iOS first, Android to follow), reusing the existing responsive web UI and editor via a Capacitor wrapper, with offline planned for later.
- 🔭 **Offline editing** — edit while disconnected and sync on reconnect, plus PWA support (reading offline already works).
- 🔭 **Editor & UX improvements** — blocks inside tables (lists, to-do items), column layout, additional heading levels, highlight blocks, custom emoji in callouts, floating images, anchor links for page mentions, toggles (shared-page width, aside/sidebar, spellcheck, ligatures), sanitized space-tree export, and mentions in breadcrumbs.

## Getting started

Gitmost follows the upstream Docmost setup. See the Docmost
[documentation](https://docmost.com/docs) for self-hosting and development instructions; replace the
`docmost/docmost` image with `ghcr.io/vvzvlad/gitmost` where applicable.

**Run a single instance.** Do not scale Gitmost horizontally behind a load balancer: stopping
an AI agent run only reaches the replica that is executing it, and git sync coordinates its
work inside one process.

### Git synchronization

How it works, with screenshots — the repository layout, what each git change does in the wiki,
conflicts and limits: **[docs/git-sync.md](docs/git-sync.md)**.

Git sync is off by default. To turn it on, set two variables in `.env` (all `GIT_SYNC_*`
options are described in [.env.example](.env.example)):

```env
GIT_SYNC_ENABLED=true
# id of the Gitmost user that changes coming from git are attributed to
GIT_SYNC_SERVICE_USER_ID=<user id>
```

The server refuses to start with sync enabled and no service user. Then open a space's
settings and turn on **Enable Git sync**. Each enabled space is mirrored into its own git
repository of Markdown files and reconciled in both directions: wiki edits become commits,
pushed commits become page edits, written through the collaboration layer so they never
overwrite someone typing on the page. Changes from git carry a "Git sync" badge in page history.

The repository is served over HTTP, authenticated with a Gitmost email and password:

```bash
git clone https://wiki.example.com/git/<space-slug>.git
```

Anyone who can read the space can clone and fetch; pushing needs permission to edit its pages.
A push based on an older `main` is refused as non-fast-forward: pull, merge locally and push
again. A page edited both in the wiki and in git is merged block by block; in a block both
sides changed, git's version wins and the wiki's text stays in page history.

The repositories live in `GIT_SYNC_DATA_DIR` (default `<DATA_DIR or ./data>/git-sync`, relative
to the server's working directory). In Docker that default is outside the `/app/data/storage`
volume, so point `GIT_SYNC_DATA_DIR` at a persistent volume — the spaces' git history lives there.

### Single sign-on (OIDC)

Gitmost can sign users in through any OpenID Connect provider (Authorization Code flow with PKCE).
It is off unless `OIDC_ENABLED=true`. One provider per instance, configured by environment
variables:

```bash
OIDC_ENABLED=true
OIDC_ISSUER=https://idp.example.com/application/o/gitmost/   # discovery: <issuer>/.well-known/openid-configuration
OIDC_CLIENT_ID=gitmost
OIDC_CLIENT_SECRET=...                                       # stays in the environment, never stored in the database
# OIDC_DISPLAY_NAME=Example SSO       # label of the "Sign in with ..." button (default: SSO)
# OIDC_SCOPES=openid email profile    # default
# OIDC_CLIENT_AUTH_METHOD=post        # how the secret reaches the token endpoint: post (default) or basic
# OIDC_ALLOW_SIGNUP=false             # create accounts for unknown users (role: workspace default, or by group)
# OIDC_REQUIRE_VERIFIED_EMAIL=true    # link/create by e-mail only if the IdP reports email_verified (keep true)
# OIDC_GROUPS_CLAIM=groups            # optional: claim with the user's groups
# OIDC_ADMIN_GROUP=wiki-admins        # group -> admin role
# OIDC_MEMBER_GROUP=wiki-users        # group -> member role
# OIDC_DISABLE_PASSWORD_LOGIN=false   # hide the password form and refuse password logins
```

Register this redirect URI at the provider (exact match, built from `APP_URL`):
`https://wiki.example.com/api/sso/oidc/callback`. Make sure the provider releases the `email`
claim (and `email_verified`); for group mapping also the claim named in `OIDC_GROUPS_CLAIM`.
The client secret is sent in the request body (`client_secret_post`, the openid-client default);
set `OIDC_CLIENT_AUTH_METHOD=basic` for a provider that only accepts `client_secret_basic`. The
provider's discovery document is cached for ten minutes; if a refresh fails, the last good
configuration keeps being used.

How a user is found on sign-in, in this order:

1. The identity (provider, `sub`) is already linked to an account.
2. An account with the same e-mail address (case-insensitive) exists. It is linked, but only if the
   provider reports the address as verified. An account linked to a different `sub` is refused.
   An owner account is only ever linked by a verified e-mail address.
3. With `OIDC_ALLOW_SIGNUP=true` a new account is created: role from the group mapping if the user
   is in a mapped group, otherwise the workspace's default role (never owner).
4. Otherwise the sign-in is refused and the login page shows the reason.

For steps 2 and 3 the workspace's e-mail domain allow-list (if set) applies; other domains are
refused. Deactivated and deleted users are always refused.

**Warning:** `OIDC_REQUIRE_VERIFIED_EMAIL=false` is dangerous. Anyone who can register an
unverified e-mail address at the provider could take over the local account with that address
(owners excepted). Keep it `true` unless the provider itself guarantees verified addresses.

With `OIDC_GROUPS_CLAIM` plus `OIDC_ADMIN_GROUP` and/or `OIDC_MEMBER_GROUP`, the role is set from
the groups at every sign-in (admin group wins over member group); users in neither group keep their
role. Losing the admin group demotes a user to member only if `OIDC_MEMBER_GROUP` is set and the
user is in that group; otherwise the role stays as it is. Owners are
never changed, so the workspace always keeps its owner(s).

An SSO sign-in skips the application's own multi-factor authentication; second factors are the
identity provider's job.

`OIDC_DISABLE_PASSWORD_LOGIN=true` sets `enforce_sso` on the workspace: password login, password
reset requests, e-mail change and invitation acceptance are refused. It does not cover the `/git`
host (HTTP Basic with the account password), API keys or `/mcp`. Accounts created by SSO have no
password they know, so they cannot use `/git`. The variable only ever switches `enforce_sso` on; a
value an admin set in the workspace settings is not overridden when the variable is unset or
`false`, and `enforce_sso` is only switched off again if this variable had switched it on.

Break-glass if the provider is unreachable or misconfigured and nobody can sign in: set
`OIDC_DISABLE_PASSWORD_LOGIN=false` (or `OIDC_ENABLED=false`, which also disables the provider and
releases `enforce_sso`) and restart the server.

The provider row in `auth_providers` is created and updated at startup and, on a fresh instance,
when the login page first asks for the workspace data (single-workspace setups). Failures are
logged with the reason; the login page shows a short message and the server log has the details.

#### Provider notes

- The redirect URI registered at the provider must be exactly `<APP_URL>/api/sso/oidc/callback`.
- The `authorization_code` grant type must be allowed for the client.
- `OIDC_ISSUER` must equal the `issuer` of the discovery document character for character; some
  providers include a trailing slash.
- Some providers (for example authentik) send `email_verified: false` by default. Either add a
  claim mapping that reports the real state, or consciously set `OIDC_REQUIRE_VERIFIED_EMAIL=false`
  (see the warning above).
- A groups claim often needs its own scope or claim mapping at the provider; add that scope to
  `OIDC_SCOPES` as well as setting `OIDC_GROUPS_CLAIM`.

### Reverse proxy: SSE streaming paths

The AI agent streams its answers over Server-Sent Events. These endpoints produce a
long-lived `text/event-stream` response and **must bypass response buffering AND response
compression** at every proxy in front of the app:

- `POST /api/ai-chat/stream` — the live agent turn stream
- `GET /api/ai-chat/runs/<chatId>/stream` — attach/resume of a detached agent run
- `POST /api/shares/ai/stream` — the anonymous public-share assistant

A buffering or compressing proxy does not break these with an error — it silently ruins them:
the request hangs in `pending`, tokens stop streaming and arrive in one burst when the turn
ends, or a reloaded tab falls back to coarse polling. The tell in DevTools is a
`Content-Encoding: gzip/zstd` response header on a `text/event-stream` response.

The server already sends `X-Accel-Buffering: no` (honored by nginx unless ignored), but
compression middleware is applied by proxy configuration, not headers:

- **nginx** — `proxy_buffering off; proxy_cache off; gzip off;` for these locations, e.g.
  `location ~ ^/api/(ai-chat/(stream$|runs/.+/stream$)|shares/ai/) { ... }`
- **Traefik** — route these paths through a dedicated router **without** the `compress`
  middleware (a `compress` middleware buffers SSE frames until the response closes), e.g.
  ``PathPrefix(`/api/ai-chat/stream`) || PathPrefix(`/api/ai-chat/runs/`)``. Belt-and-braces:
  `traefik.http.middlewares.<name>.compress.excludedcontenttypes: text/event-stream`.

## Migration from Docmost

Gitmost's database schema is a **strict superset** of Docmost's. Gitmost-specific migrations
**add** new tables (`page_embeddings`, `ai_provider_credentials`, `ai_mcp_servers`,
`ai_agent_roles`, `ai_chat_runs`, `share_aliases`, `page_template_references` and a few more)
and new columns that are either nullable or have a default; they never drop Docmost tables or
columns. Migrations run automatically on startup, so migrating an existing Docmost instance is
essentially **two image swaps**.

> ⚠️ **Page icons are reset.** Gitmost uses Lucide icons for pages instead of emoji, and one
> migration clears every emoji page icon — those pages show the default icon until you pick a new
> one. Apart from rebuilding the full-text search index (for Russian + English morphology), this
> is the only change migrations make to existing Docmost data.

The only hard requirement is the database image: the AI agent's RAG storage needs the
[pgvector](https://github.com/pgvector/pgvector) extension (`CREATE EXTENSION vector`), which the
stock `postgres` image does not ship. Swap it for `pgvector/pgvector:pgNN` — the same vanilla
Postgres plus pgvector bundled, built on the official `postgres` image and fully data-compatible
with it.

### From a current Docmost on Postgres 18

If your Docmost already runs `postgres:18`, it's a clean **in-place** swap — no dump/restore needed,
the existing data directory is reused as-is:

```diff
 services:
   docmost:
-    image: docmost/docmost:latest
+    image: ghcr.io/vvzvlad/gitmost:latest
     ...
   db:
-    image: postgres:18
+    image: pgvector/pgvector:pg18
```

`APP_SECRET`, `DATABASE_URL`, `REDIS_URL` and the storage volume stay unchanged. On the first
start the new migrations apply on top of your existing schema (`CREATE EXTENSION vector` plus the
`page_embeddings` and AI tables); watch the logs for `Migration "..." executed successfully`.

> ⚠️ **Never change `APP_SECRET` after setup.** It does double duty: it signs JWTs (sessions and
> API keys) *and* derives the AES-256-GCM key that encrypts stored AI-provider credentials and the
> auth headers of external MCP servers. Rotating it makes every saved AI API key and MCP server
> header undecryptable (you'd have to re-enter them), invalidates all existing sessions and breaks
> every API key, so MCP clients need new ones. Pick it once, keep it stable, and back it up together
> with your database.

### Notes

- **Back up first.** Take a `pg_dump` before swapping — migrations apply in place, and the
  container exits if a migration fails.
- **Volume layout is identical.** `pgvector/pgvector` is built on the official `postgres` image and
  uses the same `PGDATA`, so keep your existing data volume and its mount path unchanged — the swap
  reuses the directory as-is.
- **Match the Postgres major.** A Postgres data directory is not compatible across major versions.
  If your Docmost runs an older major (e.g. Postgres 16), use the matching `pgvector/pgvector:pg16`
  to keep the in-place swap, or move the data with `pg_dump` / `pg_restore` into the new instance.
- **Managed Postgres.** If you don't use the bundled `db` container, make sure pgvector is available
  and your database role is allowed to run `CREATE EXTENSION vector`.
- **AI is opt-in.** The `page_embeddings` table stays empty until you configure an AI provider;
  existing pages are indexed on their next edit. pgvector is still required for the migration to
  apply at all.

## Local embeddings server

The AI agent's semantic (RAG) search needs an **embeddings model**. Instead of paying a cloud
provider (e.g. OpenAI `text-embedding-3-*`) to embed every page, you can run a small open-weights
model yourself with Hugging Face
[Text Embeddings Inference](https://github.com/huggingface/text-embeddings-inference) (TEI), which
serves an OpenAI-compatible `/v1/embeddings` endpoint. `intfloat/multilingual-e5-small` is a good
default: multilingual, 384-dim, and comfortable on CPU (~1–2 GB RAM, 1–2 vCPU). Point Gitmost at it
under **Workspace settings → AI → Embeddings**.

### Option A — local (same Docker network as Gitmost)

Run TEI as a container on the network Gitmost is already on. The port is never published, so the
endpoint stays internal and needs no authentication.

```yaml
services:
  embeddings:
    image: ghcr.io/huggingface/text-embeddings-inference:cpu-1.9   # pin version; use a cuda-* tag for GPU
    container_name: embeddings
    restart: unless-stopped
    networks:
      - gitmost_net          # same network Gitmost is on
    command:
      - "--model-id"
      - "intfloat/multilingual-e5-small"
      - "--auto-truncate"    # clamp over-long inputs instead of returning 413
    volumes:
      - tei-models:/data     # weights are downloaded once and cached here

networks:
  gitmost_net:
    external: true           # the network Gitmost already uses

volumes:
  tei-models:
```

Gitmost settings (**Workspace settings → AI → Embeddings**):

| Field             | Value                             |
|-------------------|-----------------------------------|
| Model             | `intfloat/multilingual-e5-small`  |
| Base URL          | `http://embeddings:80/v1/`        |
| Embedding API key | — (leave empty)                   |

> `embeddings` is the container name — Gitmost resolves it over DNS inside the Docker network.
> The port is not published, so the endpoint is reachable only by containers on that network and
> no authorization is required.

### Option B — separate host (public via Traefik + Let's Encrypt)

This assumes the host already runs Traefik with an ACME resolver (the example below uses
`letsEncrypt`, the `websecure` entrypoint and a shared `docker_main_net` network). Replace the
domain / network / resolver with your own.

**DNS:** add an A record `embeddings.example.com` → the IP of your Traefik host (same
challenge / port 80 as the rest of your sites).

```yaml
services:
  embeddings:
    image: ghcr.io/huggingface/text-embeddings-inference:cpu-1.9   # pin version; cuda-* tag for GPU
    container_name: embeddings
    restart: unless-stopped
    networks:
      - docker_main_net      # the network Traefik is attached to
    command:
      - "--model-id"
      - "intfloat/multilingual-e5-small"
      - "--auto-truncate"
      - "--api-key"
      - "sk-emb-REPLACE_WITH_YOUR_KEY"
    volumes:
      - tei-models:/data
    labels:
      traefik.enable: "true"
      traefik.http.routers.embeddings.rule: "Host(`embeddings.example.com`)"
      traefik.http.routers.embeddings.entrypoints: "websecure"
      traefik.http.routers.embeddings.tls: "true"
      traefik.http.routers.embeddings.tls.certresolver: "letsEncrypt"
      traefik.http.routers.embeddings.service: "embeddings"
      traefik.http.services.embeddings.loadbalancer.server.port: "80"
      # TEI enforces the Bearer key itself; Traefik only rate-limits to protect the CPU
      traefik.http.routers.embeddings.middlewares: "embeddings-rl"
      traefik.http.middlewares.embeddings-rl.ratelimit.average: "20"
      traefik.http.middlewares.embeddings-rl.ratelimit.burst: "40"
      traefik.http.middlewares.embeddings-rl.ratelimit.period: "1s"

networks:
  docker_main_net:
    external: true

volumes:
  tei-models:
```

Gitmost settings (**Workspace settings → AI → Embeddings**):

| Field             | Value                                 |
|-------------------|---------------------------------------|
| Model             | `intfloat/multilingual-e5-small`      |
| Base URL          | `https://embeddings.example.com/v1/`  |
| Embedding API key | your `sk-emb-…`                       |

Check it from outside:

```bash
curl -s https://embeddings.example.com/v1/embeddings \
  -H "Authorization: Bearer sk-emb-REPLACE_WITH_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"intfloat/multilingual-e5-small","input":"query: hello"}' \
  | python3 -c 'import sys,json;print("dims:",len(json.load(sys.stdin)["data"][0]["embedding"]))'
# -> dims: 384
```

### Embeddings server notes

- **Vector dimension is 384.** If this Gitmost was previously embedded with a different model
  (e.g. `text-embedding-3-large` = 3072-dim), the old pgvector rows won't match the new dimension —
  clear the existing embeddings / re-index before switching. Gitmost only compares vectors of the
  same dimension, so mixed-dimension rows are silently ignored rather than searched.
- **First start downloads the weights** (hundreds of MB) from `huggingface.co` into the
  `tei-models` volume; every start after that reads from the volume.
- **Pin the version.** Pin the image, and optionally the model: add `--revision <commit-sha>` to
  `command` (the sha is on the model's page on Hugging Face).
- **Air-gapped / no egress:** seed the `tei-models` volume ahead of time and add
  `environment: [HF_HUB_OFFLINE=1]`.
- **GPU:** use the cuda tag of the same release (e.g.
  `ghcr.io/huggingface/text-embeddings-inference:cuda-1.9`) and start the container with `gpus: all`.

## Features

- Real-time collaboration
- Diagrams (Draw.io, Excalidraw and Mermaid)
- Spaces
- Permissions management
- Groups
- Comments (with resolve / re-open, hover tooltips showing the comment text, and suggested edits applied with one click)
- Page history (save a version with `Cmd/Ctrl+S`, filter to saved versions only, time worked on a page)
- Search (Russian + English morphology, `"exact phrase"`, `+required` and `-excluded` operators; semantically similar pages are listed separately from real matches)
- File attachments
- Embeds (Airtable, Loom, Miro and more), plus sandboxed HTML / CSS / JS embeds behind a workspace toggle
- Images with captions, and several images side by side in a row
- Spoiler mark (`||text||`) that hides text behind a click-to-reveal blur
- Page icons from the Lucide icon set with a colour palette
- Public shares with a custom address (`/l/:alias`), an optional "publish only the saved version" mode and an AI assistant for visitors
- Translations (10+ languages)
- Two-way Git sync of a space (Markdown files, `git clone` / `git push` over HTTP)
- Embedded MCP server (`/mcp`) authenticated with personal API keys
- AI agent chat over your wiki (read + write, RAG search, external MCP / web access); the chat window docks into the side menu, and the agent is told about your in-page edits between turns
- Offline reading: the copy cached on the device stays readable when the server is unreachable
- Open tabs pick up a new deploy on their own
- Copy-link and trash buttons on page-tree rows (can be turned off for the workspace)
- Code-block buttons as an overlay, with the language selector revealed on hover
- Stress-accent button (U+0301) in the bubble menu
- Reading scroll position restored on reload
- The slash menu understands commands typed in the wrong keyboard layout (ЙЦУКЕН ↔ QWERTY)

### Screenshots

<p align="center">
<img alt="AI agent chat" src="docs/screenshots/ai-chat.png" width="70%">
<img alt="home" src="https://docmost.com/screenshots/home.png" width="70%">
<img alt="editor" src="https://docmost.com/screenshots/editor.png" width="70%">
</p>

### Contributing

Bug reports, feature requests and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md)
for the development setup and how to send a change.

### License

Gitmost is licensed under the open-source AGPL 3.0 license. It is a modified version of
Docmost, forked on June 16, 2026. The **Source code** item in the app's user menu links to this
repository.

Unlike upstream Docmost, this fork contains **no Enterprise-Edition code** — the `apps/server/src/ee`,
`apps/client/src/ee` and `packages/ee` directories have been removed, so there are no files governed
by an enterprise license.

The embedded MCP server in `packages/mcp` is based on
[MrMartiniMo/docmost-mcp](https://github.com/MrMartiniMo/docmost-mcp) and keeps its MIT license
(see [packages/mcp/LICENSE](packages/mcp/LICENSE)).

### Trademark

Gitmost is an independent community fork and is not affiliated with, endorsed by or sponsored by
Docmost, Inc. "Docmost" is a trademark of Docmost, Inc.; it is used here only to describe where this
project comes from.

### Credits

Gitmost is based on [Docmost](https://github.com/docmost/docmost) by the Docmost team. Huge thanks to
them for the original open-source project.

<img width="100" alt="Crowdin" src="https://github.com/user-attachments/assets/a6c3d352-e41b-448d-b6cd-3fbca3109f07" />

[Crowdin](https://crowdin.com/) for providing access to their localization platform.

<img width="48" alt="Algolia-mark-square-white" src="https://github.com/user-attachments/assets/6ccad04a-9589-4965-b6a1-d5cb1f4f9e94" />

[Algolia](https://www.algolia.com/) for providing full-text search to the docs.
