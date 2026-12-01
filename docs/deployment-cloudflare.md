# Deployment — Cloudflare Pages

`vite.config.ts` configures the Cloudflare adapter to serve prerendered pages
as static assets. The adapter also builds a Pages Function for `/api/convert`
and unmatched routes. `wrangler.jsonc` sets the output directory to
`.svelte-kit/cloudflare`. `npm run build` checks the committed Worker types
and builds the app. Run `npm run gen` after a change to the Worker bindings or
runtime types, then commit the regenerated declaration.

Use `@sveltejs/adapter-cloudflare` 8.x for Pages. The adapter removed Pages
support in [version 9](https://github.com/sveltejs/kit/releases/tag/@sveltejs%2Fadapter-cloudflare@9.0.0).

Use a current Node 22 release (at least 22.17). CI and Cloudflare Pages use
`.nvmrc` to select the Node 22 line. A manually configured `NODE_VERSION`
in the Pages dashboard can override that selection.

## Deployment flow

```mermaid
flowchart LR
    Dev["Developer"] -->|git push| GH["GitHub\nqwertz92/universal-converter"]
    GH -->|webhook| CF["Cloudflare Pages build"]
    CF -->|"npm run build\n(wrangler types --check && vite build)"| Out["Build output\n.svelte-kit/cloudflare"]
    Out --> Edge["Cloudflare edge network\n(Pages Functions / Workers runtime)"]
    Edge --> Prod["universal-converter.org\n(production, branch: main)"]
    Edge --> Preview["*.pages.dev preview URL\n(non-main branches / PRs)"]
```

There are two supported deployment paths. **Path A (dashboard Git
integration) is recommended** for this project — it gives automatic
production deploys on push, automatic preview deploys per branch/PR, and
needs no local Cloudflare credentials. Path B (CLI) is a manual alternative
useful for one-off deploys or environments without Git integration.

---

## Path A (recommended): Cloudflare dashboard, Git integration

This connects the GitHub repo directly to Cloudflare Pages so every push to
`main` deploys to production automatically, and every other branch/PR gets
its own preview URL.

### Step-by-step (for an operator with Cloudflare dashboard access)

1. **Go to the Cloudflare dashboard** → sign in → in the left sidebar click
   **Workers & Pages**.
2. Click **Create application** → the **Pages** tab → **Connect to Git**.
3. **Authorize Cloudflare's GitHub App** if not already done, then select the
   repository **`qwertz92/universal-converter`**. (If the repo isn't listed,
   the GitHub App needs to be granted access to it first — GitHub → Settings
   → Applications → Cloudflare Pages → Configure → add the repository.)
4. **Set up build settings:**
   - **Production branch:** `main`
   - **Framework preset:** you can select "SvelteKit" if offered, but verify
     the two fields below match exactly regardless — the preset is a
     starting point, not a guarantee:
   - **Build command:** `npm run build`
   - **Build output directory:** `.svelte-kit/cloudflare`
5. **Check the Node version.** Cloudflare Pages reads `.nvmrc`. If the build
   already has a `NODE_VERSION` override, remove it to use the repository
   setting or set it to `22`. Confirm the build log shows Node 22.17 or newer.
   See the [Cloudflare Pages build image reference](https://developers.cloudflare.com/pages/configuration/build-image/).
6. Click **Save and Deploy**. Cloudflare installs the dependencies, runs the
   build and publishes the output to the Pages project's `*.pages.dev`
   address. Check the first deployment's build log before using the address.
7. **Confirm automatic deploys are working:** after step 6, every future
   `git push` to `main` triggers a new production deployment, and pushing to
   any other branch (or opening a PR) triggers a **preview deployment** with
   its own unique `*.pages.dev` URL, visible in the Pages project's
   **Deployments** tab and (if the GitHub App has the permission) as a
   status check / comment on the PR itself.

### Custom domains and canonical URLs

8. In the Pages project, go to **Custom domains** → **Set up a custom
   domain** and enter `universal-converter.org`. The apex domain must be a
   zone in the same Cloudflare account with its nameservers pointing to
   Cloudflare. See [Cloudflare's custom-domain requirements](https://developers.cloudflare.com/pages/configuration/custom-domains/).
9. Add `www.universal-converter.org` as a second custom domain. As verified on 2026-12-01, both HTTPS hostnames serve the calculator. Its HTML canonical link points to the apex on both hosts. Saved calculations belong to the origin that wrote them. Redirecting existing www users to the apex would hide their saved history there.
10. **Verify HTTPS**: Cloudflare auto-provisions a TLS certificate for
    custom domains; check **SSL/TLS → Edge Certificates** shows the domain
    as active before considering the domain live.

---

## Path B: CLI deploy with Wrangler

Useful for a manual/one-off deploy, or from a machine without the GitHub
integration set up. Requires a Cloudflare account and either an interactive
login or an API token.

```bash
# One-time: authenticate the local wrangler CLI (opens a browser login flow)
npx wrangler login

# Install the locked dependencies, then check Worker types and build the app
npm ci
npm run build

# Deploy the build output to Cloudflare Pages
npx wrangler pages deploy .svelte-kit/cloudflare --project-name=universal-converter
```

Notes:

- `npx wrangler login` requires an interactive browser session. In a
  non-interactive environment (CI, headless server), use an API token
  instead: set the `CLOUDFLARE_API_TOKEN` environment variable (created in
  the Cloudflare dashboard under **My Profile → API Tokens**, with the
  "Cloudflare Pages — Edit" permission) and Wrangler will pick it up
  automatically without an interactive login.
- The project name (`--project-name`) must match an existing Pages project,
  or Wrangler will offer to create one on first deploy.
- Wrangler uploads your local build. Use `--branch=<preview-branch>` for a
  preview. A Direct Upload project needs a separate Pages project if you
  later want Git integration. A Git-integrated project can also receive
  one-off Wrangler deployments. See [Cloudflare's Direct Upload guide](https://developers.cloudflare.com/pages/get-started/direct-upload/).

---

## Runtime configuration

The pages and `/api/convert` use the catalog committed under `data/`.
The deployed app needs no API keys, database connections or runtime secrets.
Cloudflare Pages applies `_headers` to static assets. The API sets its own
response headers in the Pages Function.

## Verifying a deploy

After any deploy (automatic or manual), spot-check:

- The deployment's own preview/production URL loads (shown in the
  **Deployments** tab, or printed by `wrangler pages deploy`).
- The root page (`/`) renders without a build-time or runtime error —
  check the **Functions** / **Real-time Logs** tab in the dashboard if
  something looks broken (`wrangler pages deployment tail` from the CLI does
  the same thing).
- Open the calculator on both HTTPS hostnames. On each, the canonical link for `/convert` points to `https://universal-converter.org/convert`.
- `/convert`, `/units/kilowatt-hour`, and `/sources` render correctly.
- `/api/convert?q=1+kWh` returns HTTP 200 and a megajoule row with `raw: "3.6"`.
  The response includes the documented cache and version headers. Calling
  `/api/convert` without a query returns HTTP 400 with `Cache-Control: no-store`.
  See the [API reference](api.md).

## Optional page measurements

Keep automatic beacon injection disabled for the Pages project and Cloudflare Web Analytics site. The production footer loads the official beacon only after the visitor opts in. The content security policy permits the single script path on `static.cloudflareinsights.com`. The only external connection allowed is [the manual collector](https://developers.cloudflare.com/web-analytics/faq/) at `https://cloudflareinsights.com/cdn-cgi/rum`. Using the same path on this site returned HTTP 404 with automatic injection disabled. The referrer policy limits the HTTP referrer to the origin.

To verify a release, open a fresh browser profile on the production domain. In the network panel check that the beacon is absent, allow analytics in the footer, and look for the script load and a successful POST to `https://cloudflareinsights.com/cdn-cgi/rum`. Turn analytics off and reload to verify withdrawal. Cloudflare Web Analytics counts consenting browser traffic subject to browser blocking and sampling. Edge HTML request counts cover a different population and can include bots. The site does not send converter input as a custom analytics event.

## Rollbacks

[Cloudflare Pages can roll back](https://developers.cloudflare.com/pages/configuration/rollbacks/)
to a retained, successful production deployment.

1. Go to **Workers & Pages** → the Pages project → **Deployments**.
2. Open the actions menu for the last known-good production deployment and
   select **Rollback to this deployment**.
3. Confirm the rollback and verify the production site and API.

Because deploys are immutable and listed with their triggering commit,
rollback is a dashboard click, not a `git revert` + rebuild — use the
dashboard rollback for a fast recovery, and follow up with the actual `git
revert`/fix on `main` so the next automatic deploy doesn't reintroduce the
issue.

---

## Handover checklist (for an operator with Cloudflare dashboard access)

Work through top to bottom; each step names what to verify before moving on.

- [ ] **Connect the repo.** Workers & Pages → Create application → Pages →
      Connect to Git → `qwertz92/universal-converter`. Verify: the
      Cloudflare GitHub App shows the repo as accessible (grant access at
      the GitHub App's config page if it's missing from the list).
- [ ] **Set build settings.** Build command `npm run build`; build output
      directory `.svelte-kit/cloudflare`; production branch `main`. Verify:
      the first build's log shows `wrangler types --check` and `vite build`
      both running, and ends with a successful deploy, not a red error.
- [ ] **Check the Node version.** Verify that the build log shows Node 22.17
      or newer. Check for an outdated `NODE_VERSION` dashboard override if
      it shows an older version.
- [ ] **Confirm automatic deploys.** Push a trivial commit to `main` (or
      merge a PR) and confirm a new production deployment appears in the
      **Deployments** tab within a minute or two of the push, without any
      manual action.
- [ ] **Confirm preview deploys.** Push a branch or open a PR and confirm a
      distinct `*.pages.dev` preview URL is generated and (if permissions
      allow) posted back to the PR.
- [ ] **Attach the custom domain.** Custom domains → add
      `universal-converter.org`, then `www.universal-converter.org`.
      Verify: both show as **Active** under SSL/TLS → Edge Certificates,
      and both resolve over HTTPS in a browser.
- [ ] **Check the canonical URL.** Open `/convert` on each hostname and verify the HTML canonical link points to the apex version of the page.
- [ ] **Spot-check the live site** per "Verifying a deploy" above.
- [ ] **Note who has dashboard access** and how any credentials used for
      manual deployments are stored.

---

## Cross-references

- Tech-stack rationale: `docs/adr/0001-tech-stack.md`.
- Why Cloudflare Pages (vs. the alternative of self-hosting on the existing
  VPS): `docs/adr/0004-cloudflare-deployment.md`.
- Architecture / build-time data flow: `docs/architecture.md`.
