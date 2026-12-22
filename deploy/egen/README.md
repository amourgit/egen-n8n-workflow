# n8n for EGEN: build, deploy, embed

Everything here builds **from this tree**: the server, the editor (Vue/Vite) and an `edge` proxy. Nothing is pulled
from n8n's own images (`n8nio/*`); only public base images (Node Alpine, nginx, Postgres) are used.

| Part | Where | Role |
| --- | --- | --- |
| `server` image | `deploy/egen/Dockerfile` target `server` | n8n built like `scripts/build-n8n.mjs` does (install, turbo build, pruned production deploy), native addons (`isolated-vm`, `sqlite3`, kafka) compiled here, non-root, healthcheck |
| `edge` image | target `edge` | nginx in front of n8n: proxies HTTP and WebSocket, serves `/egen-config.json`, carries the embedding headers; the build fails if its config is invalid |
| compose | `deploy/egen/docker-compose.yml` | `db` (Postgres) + `server` + `edge`; only `edge` is published, on loopback by default |
| CI | `.github/workflows/egen-images.yml` | builds both images on every change, publishes `ghcr.io/<owner>/egen-n8n-{server,edge}` (`sha-…`, `latest`) from `main` |

The build context is filtered by `deploy/egen/Dockerfile.dockerignore` (BuildKit picks it up next to the Dockerfile):
n8n's own root `.dockerignore` is a whitelist for its official image flow and stays untouched, so merging upstream is clean.

## Build and run

```bash
cd deploy/egen
cp .env.example .env     # set POSTGRES_PASSWORD and N8N_ENCRYPTION_KEY (openssl rand -hex 32); the stack refuses to start without them
docker compose up -d --build
```

Open `http://localhost:5678` and create the owner account. **Keep `N8N_ENCRYPTION_KEY`**: without it, stored credentials are lost.

The editor build needs a large heap: give Docker **at least 8 GB of RAM** and expect a long first build (the pnpm store
is a BuildKit cache mount, so a retry resumes instead of starting over). Build one image from the repository root:
`docker build -f deploy/egen/Dockerfile --target server -t egen-n8n-server .`

Versions follow the tree: Node 26.14.0 (`docker/docker-bake.hcl`) and pnpm 12.4.2 (`packageManager`) are `ARG`s at the
top of the Dockerfile. When either changes upstream, change it there. The official image runs on a V8-patched Node; this
build uses the stock Node image. Task runners (external mode) are not built here: n8n runs its internal runner.

## Embedding in the EGEN Core (iframe)

Off by default: with both variables empty, n8n keeps refusing to be framed.

| Variable | Role |
| --- | --- |
| `EGEN_FRAME_ANCESTORS` | Shell origin(s) allowed to frame the app: https, or http on localhost. Space or comma separated. |
| `EGEN_PUBLIC_URL` | Public URL of this app. Published as `/egen-config.json`; also n8n's `WEBHOOK_URL` and editor URL. |

What happens: n8n has no frame-ancestors setting (it sends `X-Frame-Options: SAMEORIGIN` and its own nonce-based
CSP), so the **edge** drops the legacy header and appends `frame-ancestors 'self' <origins>` to n8n's own CSP, keeping
n8n's policy intact. It also publishes the allowed origins (`/egen-host-origins.json`) and the declaration
(`/egen-config.json`). The editor (`packages/frontend/editor-ui/src/app/egen/`) then connects to the Core through the
embed SDK, only when it runs inside an iframe, and asks for **navigation** only: the Core's address bar and n8n's show
the same page, through n8n's own router. Language, theme and notifications stay n8n's own. Identity does not go through
the Core: users sign in to n8n.

If you set `N8N_CONTENT_SECURITY_POLICY` yourself and it already contains `frame-ancestors`, that directive wins (the
browser keeps the first one): drop it from there.

In the Core's `external-apps.json` (`embed` array), the app is approved at `http://localhost:5678` (adapt the URL in
production), then `yarn external:sync` and restart the Shell.

**Cookies.** Inside an iframe a cross-site cookie is dropped by browsers. Put n8n and the Core on the same registrable
domain (`n8n.example.org` and `core.example.org`; `localhost` on two ports counts) and the default `lax` session cookie
keeps working. On unrelated domains set `N8N_SAMESITE_COOKIE=none` and `N8N_SECURE_COOKIE=true` (https required).
**SSO** inside the frame is another limit: identity providers usually refuse to be framed, so prefer n8n's own login or
a same-site provider.

**Webhooks and OAuth callbacks** go to `EGEN_PUBLIC_URL` directly (not through the Core), so that URL must be reachable
by the outside services that call it.

## Keeping up with upstream

```bash
git remote add upstream https://github.com/n8n-io/n8n.git   # once
git fetch upstream --tags
git merge upstream/master    # or a release tag; resolve, then re-run the checks below
```

You now own security fixes: follow n8n's security advisories and merge promptly. Our changes stay small and isolated:
`deploy/egen/`, `.github/workflows/egen-images.yml`, `packages/frontend/editor-ui/src/app/egen/`, two lines in
`main.ts`, one dependency (`@egen-civitas/esm-embed-client`) in `editor-ui/package.json` and `pnpm-lock.yaml`.

## Single sign-on (Keycloak / OpenID Connect)

n8n delegates login to Keycloak (realm `egen`, OpenLDAP federation), like Mattermost and Penpot.
OIDC is native (`N8N_SSO_*` env vars); no code change is needed for the flow itself.

### Keycloak (once)

Create a client in realm `egen`: `clientId` `n8n`, confidential (generated secret),
`Standard flow` on, `Valid redirect URIs` = `https://n8n.example.org/rest/sso/oidc/callback`,
`Valid post logout redirect URIs` = `https://n8n.example.org/*`.

### `.env`

```bash
EGEN_OIDC_ENABLE=true
EGEN_OIDC_MANAGED_BY_ENV=true          # SSO settings locked in the UI: everything comes from .env
EGEN_OIDC_KEYCLOAK_URL=http://auth.egen.com/authentification   # without the realm
EGEN_OIDC_REALM=egen
EGEN_OIDC_N8N_CLIENT_ID=n8n
EGEN_OIDC_N8N_CLIENT_SECRET=<client secret>
EGEN_OIDC_JIT_PROVISIONING=true        # accounts created on first SSO login
EGEN_OIDC_REDIRECT_LOGIN_TO_SSO=true   # login screen goes straight to Keycloak
EGEN_OIDC_RP_INITIATED_LOGOUT=true     # logout ends the Keycloak session too
EGEN_OIDC_ALLOW_INSECURE_HTTP=true     # required while Keycloak is plain HTTP on the LAN
EGEN_OIDC_PROMPT=                      # none|login|consent|select_account|create (empty = select_account)
EGEN_LICENSE_FORCE_FEATURES=feat:oidc  # report OIDC as licensed without an n8n licence (local fork)
```

The OIDC endpoints are derived from `EGEN_OIDC_KEYCLOAK_URL` + `EGEN_OIDC_REALM`; the discovery
document is fetched at `<KEYCLOAK_URL>/realms/<REALM>/.well-known/openid-configuration`.

`EGEN_LICENSE_FORCE_FEATURES` maps to `N8N_LICENSE_FORCE_ENABLED_FEATURES`, a fork addition in
`packages/cli/src/license.ts`: listed feature ids report as enabled even without a licence.
OIDC SSO is an Enterprise feature upstream (`feat:oidc`); without this (or a real licence) the
`/sso/oidc/*` endpoints answer 403. Comma-separate more ids (`feat:saml`, `feat:ldap`, …) if needed.

`EGEN_OIDC_ALLOW_INSECURE_HTTP` maps to `N8N_SSO_OIDC_ALLOW_INSECURE_HTTP` (`sso.config.ts` +
`oidc.service.ee.ts`): `openid-client` refuses plain-HTTP endpoints, so the flag passes its
`allowInsecureRequests` extension to `discovery()`. Set it back to `false` as soon as the IdP is
reachable over HTTPS.

```bash
docker compose up -d --build n8n
```

## Licence reminders

n8n is under the Sustainable Use License (`LICENSE.md`), and files marked `.ee.` under the n8n Enterprise License
(`LICENSE_EE.md`). Running a modified copy for your own organisation is allowed; offering n8n (or a modified n8n) to
third parties as a service, or using enterprise features without a licence, is not. Keep the licence files in the image
and read the terms before any commercial distribution. `EGEN_LICENSE_FORCE_FEATURES` only changes what this instance
reports; it does not grant rights under the n8n licence terms.

## Checks

```bash
node deploy/egen/check-dockerignore.mjs                 # every file the build needs reaches the context
node --test deploy/egen/edge/40-egen-embed.test.mjs     # edge embedding script
pnpm --filter n8n-editor-ui exec vitest run src/app/egen   # editor integration
```
