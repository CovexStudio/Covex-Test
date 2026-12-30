# Build and verify Covex Test

This checkout contains the test application, its read-only service, the test-host packaging tools and the local protocol readers. The frontend and service build and run their unit checks without the Covex production repository. The optional cross-site browser comparison requires a separately reviewed, read-only production artifact. The optional cross-engine comparison requires a separately built Toccata executable.

## Reproduce the frontend

Use Node.js 22.22.0, npm 10.9.4 and a clean Git checkout. Run these commands from the repository root.

```sh
python3 -IB tools/extract.py
python3 -IB -m unittest discover -s tools -p 'test_*.py' -v
node --test tools/hosted-coverage.test.mjs
python3 -IB -m unittest discover -s scripts/test-lab-service -p 'test_*.py' -v
cd frontend
npm ci --ignore-scripts --no-audit --fund=false
npm run lint
npm run test:hosted
COVEX_COMMIT_SHA="$(git rev-parse --verify HEAD)" npm run build:test-site
```

With a populated, reviewed npm cache, add `--offline` to `npm ci`. The lock contains exact versions and tarball integrity values. No installation scripts are required. The hosted check runs one Vitest worker and compares every named result with [the reviewed inventory](../tools/hosted-tests.json). Failed, skipped, missing and duplicate cases fail the run. Additional successful cases are counted separately.

Both build commands write only `frontend/dist-test`. The release builder checks the selected revision, a clean checkout, reviewed module paths, test identities and emitted assets. A dirty checkout can use `npm run build -- --mode rehearsal` from `frontend` for local work. That build carries a rehearsal marker. Always build the release again from its clean commit.

The test service accepts only fixed public requests. The [operator guide](../deploy/test/README.md) covers private rehearsal, package identity checks, failure handling and rollback. Keep the production comparison artifacts, TLS fixtures, operator policies and evidence outside this checkout. See the [service guide](../scripts/test-lab-service/README.md) for reset handling and the [Lab guide](protocol-lab.md) for the optional native tools.

## Check test address sharing

Local simulation opens without a wallet. Simnet also has no account connection. To request an address, select Testnet 10 or Testnet 14, confirm the environment change and choose **Connect**. A current service check is required. Choose **Use extension** or **Open Test Wallet** and review the request in the selected wallet. Choosing a network, visiting a page or opening the chooser never requests access.

**Wallet** displays the shared test address in this tab for up to five minutes. **Disconnect** removes it. Switching environments, leaving the document or losing permission also ends sharing. The address stays out of project files and diagnostic reports. Sharing it does not verify a node or balance, authorize a signature, send funds or allow transaction history reads.

The browser checks use the built frontend, an inert extension fixture and a local popup fixture. They intercept every request in a loopback-only namespace and reject unexpected traffic. They cover the selection dialog, focus, cancellation, refusal, changed access, late replies, separate environments and a fresh page. The unit suite also checks expiry boundaries. The fixtures have no keys. These checks do not establish that a public wallet host or independent browser extension is available.

With matching Playwright engines installed, run the following from the repository root after building. Set `OUTPUT` to a new absolute directory outside the checkout. The command keeps each engine’s screenshots and measurements separate.

```sh
export OUTPUT
mkdir -m 700 -- "$OUTPUT"
unshare -Urn bash -eu -c 'ip link set lo up
cd frontend
for engine in chromium firefox webkit
do
  node test-app/check-test-wallet.mjs "$OUTPUT/$engine" "$engine"
done'
```

## Rehearse the built artifact

On Linux with unprivileged user namespaces, Python 3.12, OpenSSL and nginx, run these checks from the repository root after building the exact clean commit. Both commands require an isolated network namespace containing only loopback.

```sh
unshare -Urn bash -eu -c 'ip link set lo up
python3 -IB scripts/test-host-check.py
python3 -IB tools/rehearse.py'
```

The first command exercises deployment contracts with disposable fixtures. The second packages the actual test frontend twice, checks the archive against the selected commit and confirms a failed first start returns to an empty target. It then starts the same build with its read-only local service and compares all served routes, identities and assets twice. The temporary origin and its local TLS material are removed when the command exits. Public availability and external network readiness require separate verification.

## Reconcile a reviewed Covex source change

Only a maintainer refreshing the shared sources needs a second checkout. Point `SOURCE` to the reviewed local Covex tree. The first command compares the managed files without modifying either checkout. For an intentional source change, inspect the upstream differences before applying them.

```sh
python3 -IB tools/extract.py --source "$SOURCE"
python3 -IB tools/extract.py --source "$SOURCE" --apply
python3 -IB tools/extract.py --source "$SOURCE"
git diff --stat
git diff --check
```

[The extraction rules](../tools/extract.py) enumerate each admitted path. The importer checks the shared Vite list, refuses linked files and validates every scoped digest. An update only replaces an unchanged managed file. It refuses to delete paths or replace independent edits. If the operation is interrupted, keep the same reviewed input and rerun it. An already matching file needs no rewrite. Keep the old source map until all entries have been reconciled.

[The source map](../source-map.json) pins the managed output, including the independent frontend manifest and lock. The package generator takes exact direct versions and only their required, peer and platform dependency closure from the parent lock. A new version or changed source path requires deliberate review. The parent package scripts, runtime credentials, environment files, installers, dependencies on a production wallet and generated application artifacts stay outside this tree.

The managed test frontend includes the dedicated address-sharing dialog, protocol checks, standalone browser harness and their named tests. The production wallet and its dependencies remain outside the permitted paths. The source map and the named test inventory must be reviewed together whenever a hosted suite is added or renamed.

The Lab test source shares two cases with a separately distributed mainnet file reader. The importer leaves those named cases and that reader in the Covex checkout. It preserves the hosted tests and checks their required names. It also adapts the operator and protocol guides to use this repository's paths. The application and service sources remain byte-identical to their reviewed inputs.

Review the [font notices](../licenses/README.md) before updating the two included typefaces. After refreshing the source, run all checks again and inspect both the source map and meaningful changes before approving a new revision.
