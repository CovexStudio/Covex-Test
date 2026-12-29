# Covex Test service

This read-only service identifies the test release and reports which environments have a provider. The current build supports local simulation in the browser. Testnet 10, Testnet 14 and Simnet have no node, wallet, proof or submission adapter here. Local editing, inspection and export remain independent of this service. A healthy service never establishes that a network, compiler or wallet is ready.

## Release contents

Ship `server.py`, `manifest.json` and `policy.local.json` together in a non-public release directory owned by the operator. Run the server as an independent, unprivileged test-service account. Use Linux with Python 3.10 or later and its standard library. The isolated checks ran with Python 3.12.3. No Python packages, environment variables, credentials, database or production files are required.

Keep the CLI diagnostic, tests, and `fixtures/status.local.json` in the source tree only. The fixture illustrates the JSON contract with a synthetic revision. A real release must supply the exact full lowercase Git revision from its reviewed build record and compare the startup result to that release. A string supplied to the service cannot attest to the installed files. Verify their release checksums independently.

## Verify and start locally

Run from the root of a clean reviewed checkout. Use a disposable directory outside both websites. The following commands start a local process without a TCP listener.

```sh
service_dir="$(realpath scripts/test-lab-service)"
revision="$(git rev-parse --verify HEAD)"
policy="$service_dir/policy.local.json"
python3 -IB -m unittest discover -s "$service_dir" -p 'test_*.py' -v
python3 -IB "$service_dir/server.py" check --expect-ready \
  --revision "$revision" --policy "$policy"
work="$(mktemp -d)"
mkdir -m 0700 "$work/covex-test"
python3 -IB "$service_dir/server.py" serve --revision "$revision" \
  --policy "$policy" --socket "$work/covex-test/service.sock"
```

The foreground process responds to SIGINT or SIGTERM and removes only its own socket. Remove empty disposable directories after confirming shutdown. If an old socket remains following an interruption, confirm ownership and that its process has exited before replacing anything. The server refuses to overwrite an existing path.

Bind the private socket under an operator-approved absolute directory ending in `/covex-test/service.sock`. The service account must own the socket directory with mode 0700, or 0750 for a dedicated proxy group. The socket uses mode 0660. The socket directory can carry the set-group-ID bit to inherit the proxy group. Keep that group separate from other services. The reverse proxy must preserve the three paths exactly and set Host to `test.covex.studio` after rejecting other hosts. Refuse credentials and unexpected origins at the edge. Pass only the required fields, including any original Origin, without forwarding cookies, authorization headers, client identifiers or upgrade headers.

## API contract

Send a bodyless GET without URL parameters. Omit credentials and disable caching. Origin may be absent or equal to `https://test.covex.studio`. Unknown paths, query strings, other methods, mismatched origins, credential headers and WebSocket requests are refused. All responses are JSON with no-store caching and noindex, nofollow. This is a fixed internal HTTP/1.x handler behind the dedicated edge.

| Path | Meaning |
| --- | --- |
| `/api/health` | Returns the release identity and 200 when service diagnostics are available. Returns 503 while suspended or misconfigured. |
| `/api/identity` | Returns the nine identity fields in the [fixture](fixtures/status.local.json) through `ok`. Check the expected revision, origin, environment, service, network lists, local default and exact schema. |
| `/api/status` | Adds emergency controls, four ordered profiles and repository source paths. An instance of null means no chain instance was established. The epoch is an operator boundary for stale evidence. |

On suspension, status and identity continue reporting `ok: false`. On malformed or missing policy, every API path fails closed with 503. Keep the local workspace available in either case. Treat a network mismatch or missing provider as unavailable regardless of labels in the browser. The service supplies no permission to sign, broadcast, prove or settle.

Each Unix connection serves one bounded request. The header limit is 8 KiB and 40 lines. The request deadline is one second. A global burst allowance of 40 requests refills at 20 per second with one active request and at most eight waiting socket connections. Apply a smaller per-client rate limit at the test edge. No request values or addresses are logged. Keep any external process and proxy logs redacted.

## Suspension, reset and rollback

Use an operator-managed absolute policy path outside all web roots for a deployed service. A missing policy is a failure. The default [policy](policy.local.json) permits only local use. All input files must be ordinary files no larger than 8 KiB, owned by root or the effective service account and never writable by group or others. Use canonical paths with no symlink or parent traversal. The fixed adjacent manifest must exactly match the service contract. Duplicate JSON keys and extra fields are invalid.

Each accepted GET validates both files again. Change a policy by staging a separate file, validating it against the current file, archiving the prior policy with its evidence and atomically replacing the active file on the same filesystem. Use `--previous` on check and startup whenever an earlier approved policy exists. Archive the last approved reset state outside the release directory. A stateless service cannot detect an operator who supplies obsolete files and omits the retained reference on a cold start.

```sh
python3 -IB "$service_dir/server.py" check --revision "$revision" \
  --previous "$active_policy" --policy "$proposed_policy"
```

1. For a service-wide pause, set `service` to `suspended`. For one network, set its `suspended` field to true. Signing, broadcasting and proving must each remain false. A configuration edit cannot install a provider or enable those actions.
2. Before resetting an instance, set its `reset` to `pending` at the current epoch. Confirm the notice in `/api/status`. Preserve the previous network records and editable source. Export before any loss of data. Do not retry pending actions on another instance.
3. After the operator independently confirms a reset, advance only that profile by exactly one epoch and set `reset` to `completed`. Verify status again. Keep older records historical. Reconnect and verify all provider identities separately before using a new instance. This policy records the change and never resets an actual chain.
4. To roll back, restore the compatible signed-off service files and frontend with the correct release revision while retaining the latest reset policy and independent archive. Check the files, run the configuration check with `--expect-ready`, and compare all three responses. A policy jump, stale epoch or incompatible service must stay unavailable until reconciled. Preserve local export and read-only evidence.

## Offline provider diagnostics

`diagnose.py` compares an independently reviewed, redacted reference with one fresh capture. It does not retrieve the records, verify their origin or connect to anything. Use records whose custody and provenance the operator has checked separately. Neither an imported report nor a matching comparison enables an operation. The tool has no HTTP route. Keep real credentials, addresses, private inputs, transaction bytes and provider URLs out of both files.

```sh
python3 -IB "$service_dir/diagnose.py" --revision "$revision" \
  --policy "$policy" --network testnet-10 --operation node-read \
  --review "$reviewed_reference" --observation "$fresh_capture"
```

Use absolute paths under the same file protections as the policy. [The synthetic records in the tests](test_diagnostics.py) illustrate the exact field and type requirements. The versioned reference contains the selected network, epoch, instance, genesis, endpoint identity, node build, active rule identity, review window, operation, origin and revision. The capture must match the reviewed identifiers and report a connected, synchronized node with capability checks for the exact operation. Report time in UTC Unix seconds. The capture must be within its review window and no more than 60 seconds old. This freshness limit is local to this diagnostic. It does not define consensus finality.

| Operation | Additional evidence compared |
| --- | --- |
| `node-read` | No wallet or program record is allowed. |
| `wallet-review`, `sign-test`, `broadcast-test` | Matching test environment, adapter build, account epoch, independent test account, test-fund designation, connection and operation support. |
| `guest-replay`, `proof-check` | Matching deployment, guest, verifier, lane, covenant, commitment, history and compatible runtime for the selected operation. |
| `settlement-review` | Both wallet and program evidence. |

Identifiers are nonzero lowercase 64-hex public reference tags, never raw endpoint strings. An operator must establish the correct target independently. A generic testnet label or address prefix is insufficient. The comparison rejects missing, stale, suspended, reset-pending or incompatible data. A successful comparison exits with zero and `records-match`. Every result keeps `actionAuthorized`, `providerConnected` and `liveVerified` false. Check return statuses only as diagnostics. No eligible public network operation has been verified by this tool.
