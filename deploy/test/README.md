# Operating the independent Covex Test origin

This target is **unapplied**. The supplied profile has no routable values. The test service reports local simulation only. It has no wallet, node, transaction relay, database, upload, hosted execution or proof worker. An isolated HTTPS rehearsal validates the release plumbing. It cannot establish DNS ownership, public reachability, certificate renewal or a working test network.

On 29 December 2026 the read-only public DNS review returned NXDOMAIN for the A, AAAA and CNAME lookups of `test.covex.studio`. The parent zone used Cloudflare nameservers. The origin review found no corresponding test host, server block or service. These are point-in-time observations. They neither reserve the name nor identify an approved destination. The DNS and origin administrators must recheck the zone, proxy and listener assignments before any change.

## Scope and trust boundaries

The paired production procedure in [deployment.md](https://github.com/CovexStudio/Covex/blob/main/docs/deployment.md) and the [staging workflow](https://github.com/CovexStudio/Covex/blob/main/deploy/STAGING.md) are unchanged. In particular, staging still reads production data through its existing proxy. Never install this project with the production or staging frontend installer. Never pass the new artifact to the paired release process. The new operator command requires `--target test`. A conflicting `COVEX_DEPLOY_TARGET` fails closed.

Use a separate origin listener and a dedicated, unprivileged nginx process. [nginx.conf.in](nginx.conf.in) is an entire configuration for that process. Do not include it in a shared nginx configuration. Request routing is restricted to the named host. There is no default mainnet route, dynamic proxy destination, upstream cookie, wallet redirect, executable RPC or cross-origin authorization. Only these same-origin GET requests reach the test service, over a filesystem socket with their original path.

| Request | Expected response |
| --- | --- |
| `/api/identity` | Exact match to the public `/release.json` test identity |
| `/api/health` | Same identity, or an explicit failure for a suspended or unavailable service |
| `/api/status` | Identity, instance generations, controls and operation limitations |
| Other API paths, WebSockets and unsupported methods | A non-success status, never a successful SPA page |
| `/preview.html` | Only an iframe may request the sandboxed, opaque-origin preview. Direct navigation is refused. |

The browser reads test assets from the test origin. The deployment has its own immutable asset store and TLS and rate-limit zones. API responses, metadata, HTML, and errors use `no-store`. The app and API never set cookies. Cross-site requests, including same-site requests from sibling origins, must not carry credentials into the diagnostics service. The proxy strips all ambient headers, rejects credentialed requests and rejects nonmatching origins. The service validates requests independently. The access log retains only time, status, size and duration. Protect service logs, rotate regularly and grant no access to the other sites' logs.

There is no service worker, background queue or offline replay of approvals in this profile. A stale service-worker registration or cache from earlier use of the hostname is a launch blocker. Inspect fresh and upgraded profiles. If cleanup is needed, review the test-origin-specific migration first. Never clear parent-domain data, overwrite existing user drafts or deploy a production worker to the test host.

## Building the isolated browser entry point

Use the repository's pinned Node and npm versions. In a clean checkout, run the following from the repository root.

```sh
cd frontend
npm ci --ignore-scripts --no-audit --fund=false
npm test -- --maxWorkers=1 test-app/environment.test.js test-app/eligibility.test.js
COVEX_COMMIT_SHA="$(git rev-parse HEAD)" npm run build:test-site
```

The command requires the full lowercase Git revision and a clean checkout. The output is `frontend/dist-test`. Both build commands in this repository produce only the test frontend. No production public directory, environment file, wallet, node or relay configuration enters the test entry point. The build reuses the Covex chevron, two font files and an explicit set of source helpers. It checks the imported module graph and the emitted bytes. Keep the approved list narrow and review changes whenever a new application feature needs a shared dependency.

| Input | Allowed value |
| --- | --- |
| `COVEX_COMMIT_SHA` | Exact checked-out revision. In a local rehearsal only, omission uses HEAD. |
| `COVEX_DEPLOY_TARGET` | Omitted or `test` |
| `VITE_SITE_ORIGIN` | Omitted or `https://test.covex.studio` |
| `VITE_API_BASE` | Omitted or `/api` |
| `NODE_ENV` | Omitted or `production` |
| Other `VITE_*` variables, including wallet and RPC settings | Omit entirely |

For in-progress source only, run `npm run build:test-site -- --mode rehearsal`. This still validates the environment, import graph and revision. The installer refuses a rehearsal build during packaging, dry run and activation outside a private loopback namespace. Never remove the marker to promote an artifact. Rebuild the reviewed revision from a clean checkout.

The shell admits only the exact HTTPS host, the expected install manifest, and a release document matching the bundled revision. It refuses to open saved work under an unexpected service worker. Diagnostics use credential-free same-origin requests. Offline, suspended or inconsistent diagnostic profiles cannot enable any connection. The local editor and export work independently after the static shell is verified.

The [operation policy](../../frontend/test-app/eligibility.js) scopes source to one local editor per selected target. An editor ID has no chain authority. Treat diagnostics and node observations as stale after 60 seconds. A new network, service profile or reset cancels outstanding local results. Keep editable source available for export, and retain prior network records separately for historical review. The only approved operations here run in the browser. Even a matching public capture cannot authenticate an account, approve a node or release a signing or transaction method. The edge independently exposes only the three diagnostic routes.

The preview loads an opaque, script-only iframe with an additional deny-by-default content policy. The editor uses the locked Acorn parser to translate a small set of JavaScript statements into data. No imported JavaScript is evaluated. The iframe can update text, count button clicks and read sample values. It cannot navigate, contact a network, import dependencies, read the parent's storage or invoke a wallet. Unsupported syntax or markup produces a local error. Full JavaScript execution requires a separately reviewed runtime.

The editor and frame use the same `covex-preview-v2` message format. A captured element stays attached to its original object even when the object leaves the page. A new selector lookup searches the current preview. Mixing a previous editor with a new frame fails closed. Preserve a local export before reloading a stale tab.

## Local verification

Use Python 3.12, OpenSSL 3 and nginx with TLS and Unix socket support. Run the tests on Linux in a disposable network namespace containing only loopback. They allocate ports with the kernel and create a one-day local TLS fixture for these two hostnames. No real service, provider, wallet, DNS record, key file or certificate store is used. Example from the repository root on a host with unprivileged user namespaces enabled.

```sh
unshare -Urn bash -eu -c 'ip link set lo up
python3 -IB scripts/test-host-check.py'
```

To compare real frontend artifacts, build `frontend/dist-test` here and set `PROD_DIST` to an independent, read-only Covex artifact outside this repository. Set `OUTPUT` to an absolute, new evidence directory whose parent exists. The following command runs from the repository root and checks both sites locally with one Chromium worker. It compares pinned bytes, installation and service metadata, all ten routes in both themes, keyboard and touch interactions, small screens and an unavailable API. It also checks the sandboxed preview and local export. The sibling site only serves the independently built frontend and refuses all API requests. This test never contacts public production.

```sh
export OUTPUT PROD_DIST
unshare -Urn bash -eu -c 'ip link set lo up
cd frontend
node test-app/check-shell.mjs --evidence "$OUTPUT" --production-dist "$PROD_DIST" --full'
```

Omitting `--full` uses 390 and 1440 CSS pixels. The full sweep adds 320, 768 and 1024. The runner spaces cold navigations to respect the diagnostic request limit. Pass `--test-dist` with an absolute path to inspect an extracted test artifact instead of the default output.

| Additional option | Verification |
| --- | --- |
| `--transfer` | Bring a reviewed synthetic editable file into the production-profile Studio served locally. Check independent assembly, export again, compare exact bytes and repeat the two numerical checks in a fresh test profile. Both profiles must refuse incompatible source and a synthetic recovery kit. |
| `--workspace` | Exercise editing, environment changes, storage, local checks and reset. |
| `--lab` | Exercise the separate inspection and replay tools. |

These options can accompany the normal sweep. To narrow a diagnostic run, pass exactly one of `--hosts-only`, `--preview-only`, `--workspace-only` or `--lab-only` without other suite options. Each verifies HTTPS first. The hosts-only check starts no browser. The preview-only case tests saved references, aliases and subsequent lookups after an ancestor changes.

Use a fresh `OUTPUT` for every run. Compare `report.json` with the unedited viewport captures. A normal sweep writes `offline-color-study.editable.json`. With `--transfer`, compare it to `studio-copy.editable.json` and the two SHA-256 values in the report. The production-profile assembler reports bytes with execution unchecked. The two expected outcomes come from the separate local number model. These tests use desktop emulation with inert provider sentinels. They do not establish physical-device observations, a deployed service, a working wallet or live testnet support.

This suite exercises the actual diagnostic service, dedicated nginx, synthetic test assets, signed-off digest comparison, an inert sibling control, malformed archives, wrong release identities, interrupted activation, absent diagnostics, refused sibling traffic, preview isolation, immutable prior assets, rollback and health checks. The production control in the rehearsal is a local static document with no API. The harness also accepts the independently built production web bundle.

To test a real local build, set `TEST_DIST` and `PROD_DIST` to absolute build directories and `REV` to the reviewed 40-character lowercase revision in the test build. Run the following in the same private namespace as the browser and keep the process alive until verification finishes.

```sh
PRIVATE="$(mktemp -d)"
python3 -IB scripts/test-host-local.py --dist "$TEST_DIST" --revision "$REV" \
  --production-dist "$PROD_DIST" --ready "$PRIVATE/hosts.json"
```

The readiness JSON appears after all origin health checks pass. It contains `ip`, `httpsPort`, `httpPort`, `caFile` and `revision`. Map the two exact hostnames in the isolated browser to the returned loopback address and HTTPS port. For Chromium the resolver rule has the form `MAP test.covex.studio 127.0.0.1:PORT, MAP covex.studio 127.0.0.1:PORT`. Keep the actual browser URLs on their canonical HTTPS origins. Trust the fixture certificate only for this process. The dynamic port in redirects and preview ancestors is restricted to the isolated generator. Terminate the harness with SIGTERM to stop the two child processes, remove the readiness file and discard the temporary certificate, socket and rehearsal tree.

## Operator prerequisites

| Owner | Evidence required before changing a public target |
| --- | --- |
| DNS administrator | Confirm ownership of the exact test hostname. Review existing explicit and wildcard records, routing, redirects, IPv4 and IPv6 destinations, and any preexisting tenant or certificate. Obtain the actual approved destination. Do not alter another service. |
| Origin administrator | Assign a dedicated origin IPv4 listener pair and routable edge path. Verify that neither address and port combination is bound to another site. Restrict ingress to the reviewed edge when using a proxy. Keep nodes and operator tools private. |
| TLS administrator | Issue a certificate dedicated to `test.covex.studio` and publish its full chain, matching protected key and independent trusted CA file in a dedicated TLS directory. Test renewal in isolation, deploy refreshed regular files atomically, rerun nginx validation, restart only the test edge and check the public chain independently. Do not reuse the rehearsal certificate or production credentials. |
| Security reviewer | Audit live parent-domain cookies, hosted wallet trust, postMessage audiences, production API CORS and sibling access. Block launch until broad cookies are migrated safely. Any future session must be host-only, Secure, explicitly SameSite and HttpOnly where applicable, with a distinct `__Host-` name. Review exact origin, anti-CSRF and handshake enforcement before allowing any mutation. |
| Release reviewer | Match the reviewed source, clean checkout, CI artifact checksum, test-only dependency graph and operator profile. Keep the public roadmap link absent until the actual destination has passed independent checks. |

No DNS, provider, port, address, service account, path or activation time is inferred. The included [profile](origin.example.json) is deliberately incomplete. The operator supplies a separate absolute path to the completed profile. Use canonical regular files with no symlink or traversal component. Choose a dedicated document parent with a fresh child named `covex-test`. The release path, chosen independently of the profile, may not sit under any existing website. Use a distinct private runtime directory ending in `/covex-test` for the socket. Keep the TLS files under a separate directory named `test.covex.studio`. No listener may be a wildcard. This implementation supports a dedicated IPv4 origin. A proxy may separately support IPv6 at the public edge only after it has been checked.

| Operator input | Meaning |
| --- | --- |
| `ROOT`, `PROFILE` | Absolute dedicated test root and operator configuration paths |
| `TEST_DIST`, `REV`, `ARCHIVE`, `SHA` | Reviewed distribution, full source revision, absolute new `covex-test-*.tar.gz` path and independent archive SHA-256 |
| `APPROVED`, `CURRENT` | Approved plan digest and expected current release ID. Use `none` only for first activation. |
| `POLICY` | Separate operator-managed policy file with preserved instance epochs |
| `COVEX_TEST_REVISION`, `COVEX_TEST_SOCKET` | Generated runtime fields from the selected release. Do not inherit application environment files. |
| Production API, RPC, relay, wallet, billing, telemetry and database variables | Absent. No operational credential is required by the diagnostic process. The only TLS secret reference is the test edge's certificate key path. |

Provision the two independent system users and an exclusive read group. The deploy operator owns the immutable releases and status files. On the real origin use root-owned files with the test read group, directories 0750 and files 0640. Ensure each installer invocation runs with that effective group. The test edge owns only the `edge` runtime subdirectory and belongs to a private TLS read group. Its key is root-owned, mode 0640 or more restrictive. The diagnostic user owns only its runtime directory, mode 0750, with the read group for its 0660 socket. Restore the runtime directory during boot. Keep both services out of system home and temporary directories. Do not use shared production credentials, backups, user records, queues, workers, scheduled jobs or databases.

The [edge](covex-test-edge.service.in) and [diagnostics](covex-test-diagnostics.service.in) systemd templates have unresolved placeholders. Supply the actual absolute paths to nginx, Python, the installation root, runtime directory and external policy, and the approved names of the API and edge users, read group and TLS group. Use dedicated unprivileged origin ports. Review the rendered units with `systemd-analyze verify` and keep backups outside the document root. Never restart a shared nginx or alter another site's routing. Configure an exact-host edge to preserve Host and SNI, enforce TLS verification and forward to this origin only. Disable redirects to wildcard origins and old upstreams. Disable edge caching except for the verified hashed assets. Partition any asset cache by host and version. Do not cache service replies, shell HTML or errors.

## Rehearse, approve and install

Use the approved checkout and already built **test** distribution. A package is deterministic for the same bytes and Python toolchain. Packaging refuses linked files, production metadata, external scripts, worker registrations, maps, unrecognized names, invalid robots rules and oversized entries. The separate dry run recomputes SHA-256, scans every member, validates the environment, and binds application bytes, service code, default policy, nginx configuration, paths and revision in one installation ID. Compare this ID with an independent review record. A dry run performs no DNS or HTTP request and does not create, unlink or replace a target file. It cannot attest to an external TLS chain or service.

```sh
test_host() { python3 -IB scripts/test-host-deploy.py --target test "$@"; }
test_host package --dist "$TEST_DIST" --revision "$REV" --archive "$ARCHIVE"
test_host dry-run --root "$ROOT" --profile "$PROFILE" --revision "$REV" \
  --archive "$ARCHIVE" --sha256 "$SHA"
```

After **separate explicit release authority**, initialize the fresh root once. Assign the isolated edge runtime directory and test-only permissions described above. Install the reviewed unit templates only on the authorized host. Put a reviewed copy of `scripts/test-lab-service/policy.local.json` at the independent policy path on first installation. Preserve that file across upgrades and rollback. Validate it as described in the [service guide](../../scripts/test-lab-service/README.md).

```sh
test_host init --root "$ROOT"
test_host status --root "$ROOT"
python3 -IB scripts/test-lab-service/server.py check --expect-ready \
  --revision "$REV" --policy "$POLICY"
test_host activate --root "$ROOT" --profile "$PROFILE" --revision "$REV" \
  --archive "$ARCHIVE" --sha256 "$SHA" --approved-id "$APPROVED" --expect-current "$CURRENT"
systemctl restart covex-test-diagnostics.service
systemctl restart covex-test-edge.service
test_host confirm --root "$ROOT" --expect-current "$APPROVED"
```

Keep ingress isolated during a switch. Check every command before proceeding. Activation verifies the dedicated certificate and reserves an immutable release. The deployment journal is written before the atomic `current` switch. Services read the same selected revision. No installer process issues a remote command, changes the live DNS zone or restarts services itself. Confirmation uses the assigned IP with exact hostname verification and no redirects. It checks all ten pages, separate metadata, diagnostics, missing routes, iframe restrictions, TLS, headers, exact static bytes and config identity. It retains verified content-addressed assets for older clients. A failed pending confirmation moves the pointer back to the predecessor. Complete the restart and recovery checks below before reopening ingress.

After a successful origin check, verify the external edge independently over HTTPS with normal certificate validation. Compare release and service identity, explicit HTTP redirect, headers including `X-Robots-Tag: noindex, nofollow` on errors and deep links, immutable asset caching, API no-store and absence of cross-origin credentials. Use the existing browser checks on clean and previously installed profiles. Confirm production and staging still serve their own releases and policies. A successful origin check alone cannot authorize public navigation.

## Stop, recover or revert

Suspend the affected service or profile in the independent policy first. Signing, proving and broadcast are hard-disabled. No database or user-data migration exists. Preserve evidence and editable work. When an instance resets, announce it, allow export, mark it pending, archive obsolete records, then advance its epoch through the service's validated transition. Never restore an old instance epoch as part of a code rollback. Keep the production link separately suppressible through its own reviewed release.

```sh
test_host status --root "$ROOT"
test_host rollback --root "$ROOT" --expect-current "$FAILED_ID"
test_host status --root "$ROOT"
systemctl restart covex-test-diagnostics.service
systemctl restart covex-test-edge.service
test_host confirm --root "$ROOT" --expect-current "$RESTORED_ID"
```

Use the selected value from the journal as `FAILED_ID` for a pending or verified deployment. When an automatic reversal already shows `restoring`, use the restored selection from the journal and proceed directly to the two service restarts and confirmation. A mismatch between `active` and `selected` after interruption requires a guarded rollback against the recorded selection. A first installation with no predecessor returns to `empty` on failure. Keep the test route unavailable and stop its two units in that case. Do not fall back to another site. A suspended policy intentionally fails a readiness check. Only resume after a separate safety review.

Retain the current, prior and any pending release, status record, reviewed profile and operator policy together in restricted test-only backups. Verify hashes and restore in a fresh private rehearsal tree. For cleanup, inspect the journal and links, archive inactive snapshots outside the document tree and remove only operator-approved stale test releases after the rollback window. Preserve immutable cache entries until older clients are retired. There is no automatic recursive cleanup or destructive database downgrade. Any future writable service needs separate credentials, isolated storage by instance, a reviewed migration in both directions, a tested backup restore and its own authorization.
