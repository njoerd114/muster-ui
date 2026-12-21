# muster console

A small web UI for managing a [muster](https://github.com/giantswarm/muster) instance:
its MCP servers, workflows and executions, the tool catalogue an agent sees through
`/mcp`, and recent events.

It is a separate program that talks to muster the same way every other client does —
MCP over streamable HTTP on `/mcp`, through the meta-tools and muster's `core_*`
management tools. It shares no code with muster, needs no changes to muster, and runs
standalone or inside Kubernetes.

```
┌──────────────────────┐   HTTP /api/*    ┌──────────────────┐   MCP /mcp   ┌────────────┐
│ browser              │ ───────────────▶ │ muster console   │ ───────────▶ │   muster   │
│ (static UI, no build)│ ◀─────────────── │ Node, no deps    │ ◀─────────── │ aggregator │
└──────────────────────┘                  └──────────────────┘              └────────────┘
```

The design follows the muster documentation site: dark cloth, chalk text, dashed seams
and one cyan thread, in IBM Plex Sans and Mono (fonts under the SIL Open Font License,
see `public/fonts/LICENSE-IBM-Plex.txt`).

## What it does

- **Overview** — connection state, version, mode (filesystem / Kubernetes), figures,
  managed services, the instance's configuration summary and recent events.
- **MCP servers** — list, create, edit metadata, edit the connection (with transport
  detection for remote URLs), change tool approval (rule, per-tool settings, presets),
  start / stop / restart, and delete. In Kubernetes mode `stdio` is disabled because
  muster refuses it there.
- **Workflows** — definitions with highlighted YAML, a step-by-step thread diagram,
  arguments and output; executions list and execution detail with per-step input,
  result and error.
- **Catalogue** — search the tools an agent sees through `/mcp` with `filter_tools`
  (natural-language queries or name patterns such as `x_files_*`), page through the
  results, and inspect a tool's description, annotations, approval and input schema.
- **Events** — the recent event stream from `core_events`.

## Requirements

- Node.js 20 or later (the console server has no npm dependencies), or Docker.
- A reachable muster aggregator (tested against `v5.68.0`). `MUSTER_URL` must point at
  muster's MCP endpoint, e.g. `http://localhost:8090/mcp` or
  `http://muster.muster.svc.cluster.local:8090/mcp`.

## Standalone

```bash
MUSTER_URL=http://localhost:8090/mcp node server.js
# open http://127.0.0.1:8080
```

The server binds `127.0.0.1` by default. To expose it on a LAN or container, set
`HOST=0.0.0.0`.

| Environment variable | Default | Purpose |
|---|---|---|
| `MUSTER_URL` | `http://localhost:8090/mcp` | muster's MCP endpoint |
| `MUSTER_TOKEN` | — | Bearer token sent to muster when `/mcp` is OAuth-protected |
| `MUSTER_TOKEN_FILE` | — | File holding the bearer token (used when `MUSTER_TOKEN` is unset) |
| `MUSTER_TIMEOUT_MS` | `60000` | Timeout per request to muster |
| `HOST` | `127.0.0.1` | Listen address (`0.0.0.0` in the container image) |
| `PORT` | `8080` | Listen port |

The token stays on the console server and is never sent to the browser.

## Docker

```bash
docker build -t muster-ui:0.1.0 .
docker run --rm -p 8080:8080 \
  -e MUSTER_URL=http://host.docker.internal:8090/mcp \
  muster-ui:0.1.0
```

The image runs as the `node` user on `0.0.0.0:8080` with a read-only root filesystem
compatible layout, and ships a `HEALTHCHECK` against `/healthz`.

## Kubernetes

The Helm chart is in `helm/muster-ui`. The console needs no service account and no
Kubernetes RBAC: it only talks to muster's Service over HTTP.

```bash
# if muster's /mcp requires a bearer token
kubectl -n muster create secret generic muster-console-token \
  --from-literal=token=<token>

helm upgrade --install muster-console ./helm/muster-ui \
  --namespace muster \
  --set muster.url=http://muster.muster.svc.cluster.local:8090/mcp \
  --set muster.tokenSecret.name=muster-console-token
```

Adjust `muster.url` to the Service name and aggregator port of your muster release
(for a release named `muster` in namespace `muster`, the chart's Service is usually
`muster` on port `8090`). Then:

```bash
kubectl -n muster port-forward svc/muster-console-muster-ui 8080:80
# open http://localhost:8080
```

Enable the Ingress with `ingress.enabled=true` and your host/class; any Gateway API
route to the Service works as well. The pod runs non-root, with a read-only root
filesystem, dropped capabilities and no mounted service account token. Probes hit
`/healthz` and `/readyz` on the console itself; they do not depend on muster being
reachable, so the UI stays up and shows the connection error while muster restarts.

## How it uses muster

- MCP Streamable HTTP (`POST /mcp`, `Mcp-Session-Id`, JSON or SSE responses). The
  console opens one session lazily and re-initialises it if muster expires it.
- Management calls go through `call_tool` to muster's `core_*` tools:
  `core_mcpserver_*`, `core_service_*`, `core_workflow_*`, `core_events`,
  `core_auth_status`, `core_config_get`. The meta-tools `list_tools`, `filter_tools`
  and `describe_tool` are called directly.
- Workflow execution tools changed name between muster releases. The console calls
  `core_workflow_execution_list` / `core_workflow_execution_get` first and falls back
  to `core_workflow_run_list` / `core_workflow_run_get` when the older name is absent.
- Only a safe subset of `core_config_get` is exposed to the browser (mode, namespace,
  host/port/transport, whether OAuth server/client are on, provider and storage type).
  Secrets from the config are never returned by the console API.
- Nothing is stored: no database, no config file, no session state on disk.

## Security notes

- The console has no login of its own. It is a management UI with the same authority as
  the token (or lack of one) it uses against muster. Expose it only where its users are
  trusted, or put an authenticating proxy in front of it. Binding to `127.0.0.1` for
  standalone use is the safe default.
- State-changing requests (`POST`, `PATCH`, `DELETE`) with a foreign `Origin` header are
  refused. Responses carry a strict `Content-Security-Policy` and related headers.
- The browser renders all muster data as text (no `innerHTML` of server responses).
- The console shows what muster's `core_mcpserver_get` returns, but masks
  secret-looking values: `Authorization`, `Proxy-Authorization`, `Cookie`, `X-API-Key`
  headers and environment variables or headers whose names contain `token`, `secret`,
  `password`, `api_key`, `credential` or `authorization`. Masked values are shown as
  `••••••••`; saving the connection form keeps them as they are, replacing a value
  changes it and removing a line deletes it. Non-secret fields remain visible, and
  anyone who can open the console can still see the server definitions.

## Development

```bash
npm ci              # installs only the Playwright dev dependency
npm test            # node --test: unit tests + end-to-end API tests against a fake muster
npm run test:e2e    # Playwright browser tests (first run: npx playwright install chromium)
npm run test:all    # both
node server.js      # runs against http://localhost:8090/mcp unless MUSTER_URL says otherwise
```

Layout:

```
server.js             zero-dependency Node HTTP server, MCP client and JSON API
public/               index.html, style.css, app.js, fonts, logo
test/                 node:test suite (spawns the server against a fake muster)
test-support/         fake muster MCP server shared by API and browser tests
e2e/                  Playwright browser tests and harness
.github/workflows/    CI, release-please and release pipelines
Dockerfile            node:22-alpine image
helm/muster-ui/       Helm chart (Deployment, Service, optional Ingress)
```

## CI and releases

Every push and pull request runs `.github/workflows/ci.yml`:

- **Node 20 / 22 / 24** — syntax checks, JSON validation, `npm test`
  (unit tests plus the API integration suite against a fake muster MCP server)
- **Browser tests** — Playwright on Chromium: overview, create server with a masked
  secret header, edit metadata, delete, catalogue search and tool schema, workflow
  definition, executions and execution detail, and a 390px phone layout check
- **Helm chart** — `helm lint --strict`, `helm template` (defaults and with Ingress +
  token secret), `helm package`, and `kubeconform -strict` on the rendered manifests
- **Docker image** — builds the image, runs it with a read-only root filesystem and
  smoke-tests `/healthz`, `/readyz`, the UI shell, `/api/instance` and static assets
- **Workflow lint** — `actionlint` (with shellcheck) over `.github/workflows`

### Automated changelog and release

Releases are driven by [release-please](https://github.com/googleapis/release-please)
from [Conventional Commits](https://www.conventionalcommits.org/) on `main`
(`.github/workflows/release-please.yml`):

1. Every push to `main` updates a release pull request that bumps `package.json`,
   `helm/muster-ui/Chart.yaml` (`version` and `appVersion`), and prepends the generated
   section to `CHANGELOG.md`.
2. Merging that pull request creates the GitHub release and `vX.Y.Z` tag, and the same
   workflow calls `.github/workflows/release.yml` to build and publish.

Enable **Settings → Actions → General → Workflow permissions → Allow GitHub Actions to
create and approve pull requests** so release-please can open its pull request.

`.github/workflows/release.yml` can also be run by pushing a `vX.Y.Z` tag or with
`workflow_dispatch` (input: `tag`). It:

- verifies the tag matches `package.json` and `helm/muster-ui/Chart.yaml` and runs the
  tests;
- builds a multi-arch (`linux/amd64`, `linux/arm64`) image and pushes it to
  `ghcr.io/<owner>/<repo>` with semver tags and `latest`;
- generates a **CycloneDX JSON SBOM** of the image with Syft (`anchore/sbom-action`),
  signs the image keylessly with **cosign** (GitHub OIDC), attaches the SBOM as a
  `cyclonedx` attestation, signs the SBOM blob, and verifies the signature;
- packages a standalone tarball (`muster-console-<version>.tar.gz`) and the Helm chart
  (`muster-ui-<version>.tgz`), writes `checksums.txt`, signs the checksums and chart
  blob with cosign, and pushes the chart to
  `oci://ghcr.io/<owner>/charts`;
- attaches the tarball, chart, SBOM, bundles and checksums to the GitHub release.

### Verifying a release

```bash
# image signature
cosign verify \
  --certificate-identity-regexp '^https://github\.com/<owner>/<repo>/\.github/workflows/release\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/<owner>/<repo>:<version>

# SBOM attestation
cosign verify-attestation --type cyclonedx \
  --certificate-identity-regexp '^https://github\.com/<owner>/<repo>/\.github/workflows/release\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/<owner>/<repo>:<version>

# release files (checksums + blob signatures)
cosign verify-blob --bundle checksums.txt.bundle \
  --certificate-identity-regexp '^https://github\.com/<owner>/<repo>/\.github/workflows/release\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  checksums.txt
sha256sum -c checksums.txt
helm install muster-console oci://ghcr.io/<owner>/charts/muster-ui --version <version>
```

GHCR packages are private by default; make them public or authenticate pulls with a
token that has `read:packages`.

## License

muster console is released under the [Apache License 2.0](LICENSE), the same
license as [muster](https://github.com/giantswarm/muster).
Copyright 2026 Niklas Beinghaus Digitale Produkte Einzelunternehmen.

The muster mark, the design concept and the IBM Plex fonts are third-party assets;
see [NOTICE](NOTICE) and `public/fonts/LICENSE-IBM-Plex.txt`.

## Known limits

- One muster instance per console process.
- Workflows and executions are read-only here: create/edit workflows with
  `core_workflow_create` / `kubectl apply`, and run them through an MCP client or the
  CLI (the console does not implement the approval page for Ask-gated workflow runs).
- Advanced server authentication (OAuth client configuration, SigV4, `headersFrom`)
  is shown but not edited; use the CLI or the `MCPServer` resource for that.
- No auto-refresh: each screen has a freshness stamp and a Refresh button, and refreshes
  after every action.
- When muster protects `/mcp` with OAuth, provide a token via `MUSTER_TOKEN` /
  `MUSTER_TOKEN_FILE`; the console does not run an interactive OAuth login or refresh
  tokens for you.
