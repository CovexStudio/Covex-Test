# Covex Protocol Lab

The Covex Test **Lab** inspects public records locally. No wallet access, signing, proof generation, settlement or broadcast is required. The hosted tools never open arbitrary endpoints or run system commands. Native checks are separate operator-run processes.

## Open a tool

The hosted test build starts in Local simulation. Choose a tool, load an example or supply public bytes, inspect the input and select its check. Editing an input removes the earlier result. Each tool and selected profile has its own in-memory draft. Leaving the Lab clears those drafts. The user can preview a summary and decide whether to include measurements or identifiers before downloading JSON.

| Test route | Work performed | Evidence that remains separate |
| --- | --- | --- |
| `/lab#script` | Decode script instructions and compare two supplied native results | No browser execution, node acceptance or financial validation |
| `/lab#assets` | Read a KCC-20 state or reconcile exact token units and selected receive conditions | No authentication of contracts, signatures, backing outputs or supply |
| `/lab#journal` | Read the exact aggregate journal layout and compare independent public fields | No proof, chain authentication or settlement |
| `/lab#replay` | Check consecutive journal links or replay the fictional-credit model | No guest execution, withdrawal rights or payment |
| `/lab#observations` | Compare an operator-reviewed reference with a redacted node-read capture | No RPC call, proof of liveness or authorization to transact |
| `/lab#outputs` | Compare the entries in a [public test report](outputs.md) | No balance or permission to spend |

A disabled or unconfigured network does not prevent local inspection. Do not treat an imported verdict as a capability grant. When diagnostics expire, you can still review local script, asset, journal and replay results. Recheck network observations after a status change and use a fresh report after a reset. A captured observation describes its review time only.

## Script and instruction review

Use up to 10,000 hexadecimal script bytes. The parser advances past data pushes before classifying instructions. A byte that would be experimental as an instruction may simply be data. Recognition is independent of executability. Historical instructions are labeled separately.

Every profile can decode script bytes. For a standalone comparison, select **Testnet 14** or use **Local simulation** to review a Testnet 14 record offline. Testnet 10 and Simnet profiles cannot import the comparison or generate a Testnet 14 command. The target and standalone mode remain visible in downloaded summaries even when you omit measurements.

For a real standalone comparison, follow the [native helper guide](../scripts/tn14-lab/README.md). It documents the pinned Testnet 14 engine, accepted operations, bounds and JSON schema. The generated command uses a fixed local binary and a digest calculated from the decoded bytes. The script text is never interpolated into a command. Run the command yourself in a private environment.

## KCC-20 states and amounts

The decoder uses the [KCC registry](https://github.com/kaspanet/kccs/tree/8f8eda138d5a84ec4af94e2ecf3eb84ac2a253f8) and the [Covex reference contract](https://github.com/CovexStudio/Covex/blob/main/frontend/src/lib/fixtures/kcc20/KCC20.sil). The example starts with the published [conformance state](https://github.com/kaspanet/kccs/blob/8f8eda138d5a84ec4af94e2ecf3eb84ac2a253f8/kcc-0020/vectors/conformance.json).

A bare state has exactly 112 bytes, including all six explicit length prefixes. In order, the payloads are the eight-byte amount, 32-byte owner, one-byte owner scheme, one-byte borrowing scheme, 32-byte guard and 32-byte extension commitment. The amount uses little-endian signed magnitude and must be non-negative. The combined amount for a review must fit the non-negative signed range.

For the transfer format, select **Transfer example** to see a complete versioned JSON input. The root has exactly `schema` equal to `covex.test.kcc20.v1`, `path`, `inputs` and `outputs`. Each list contains one to three objects with a 64-digit lowercase `familyId`, hexadecimal `state` and unsigned decimal string `valueSompi`. The two sides must share a family and extension commitment and have identical token totals.

A `standard` review stops there. A `threshold-receive` also compares the first input and first authorized output. The owner and owner scheme, borrowing scheme and full guard must stay unchanged. Coin value must not decrease. The token increase must exceed the effective threshold, with negative thresholds treated as zero. The viewer cannot confirm the position or authority of an output from a detached record.

## Journals, independent references and replay

The aggregate journal uses consecutive 32-byte fields. The [earlier 320-byte layout](https://github.com/kaspanet/vprogs/blob/f3b750e97d1cb073dc0d8c6bd8aead4773e4d33f/zk/abi/src/batch_aggregator/journal/state_transition.rs) ends with the lane key at byte 288. The [352-byte encoder](https://github.com/kaspanet/vprogs/blob/b8d6de02c754180a66c350e6d882acbfdf4279a3/zk/abi/src/batch_aggregator/journal/state_transition.rs) adds a deposit script hash at byte 288 and writes the lane key at byte 320.

Read a single journal as hex. For histories, supply two to 64 records, one per line. The inspector compares the lane identity, covenant ID, program images and continuity of both the previous state and lane tip. Duplicate records and mixed layouts are rejected. Linked records alone cannot demonstrate that the beginning and end belong to the intended program.

Supply a 32-byte independent final sequence commitment, or an exact JSON reference with all fields below. Obtain the values from an independently trusted source. Do not derive the reference from the same material being checked.

| Reference field | Required value |
| --- | --- |
| `schema` | `covex.test.journal-reference.v1` |
| `formatBytes`, `records` | 320 or 352, and the intended number of records, as integers |
| `covenantId`, `transactionImageId`, `batchImageId`, `laneKey` | Four independently checked, 64-character lowercase hex fields |
| `previousState`, `previousLaneTip` | Starting state and lane tip in the same format |
| `finalState`, `finalLaneTip`, `finalSequenceCommitment` | Expected final fields in the same format |

**Model example** uses the existing `covex.vprog.project.v1` format. This path independently rebuilds the model, checks the exported checkpoint and replays its ordered actions with fictional credits. The example reserves 250 credits exactly once. Repeating the same decision leaves 750 available. A checkpoint cannot replace missing history.

A real deployment would require independently authenticated network and instance identity, deployment ID, guest and verifier versions, covenant and lane, trusted state commitment, complete ordered history and a supported runtime. Guest execution, proof generation, verification, enforceable settlement and payment each need separate evidence. None is claimed by this viewer.

## Public observations

Read the node-only subset of the [service diagnostics format](../scripts/test-lab-service/README.md). Both inputs are at most 8 KiB. Use the same release revision, origin, exact target, instance, endpoint, genesis, active rules, node build and reset epoch. The operation must be `node-read`. The wallet and program fields must be null. Supply integer Unix timestamps in seconds. The observation must be no older than 60 seconds and fall within its review window.

The example uses deliberately disconnected data. It cannot grant permissions. A matching selected test profile can check the service epoch. Offline review without a service cannot verify that epoch. Use a fresh matched pair after any reset. The summary distinguishes the selected profile and its epoch from the network and epoch reported in the capture.

### Optional wire reader

[The Python reader](../scripts/covex_lab.py) accepts one unframed protobuf `KaspadResponse` containing a public `GetServerInfo` response. It can also prepare the corresponding read-only request as hex. It has no transport. Use an independently collected, public response from the intended test node and the actual matching request ID.

```sh
python3 -IB scripts/covex_lab.py request-hex --target testnet-14 --id 71
python3 -IB scripts/covex_lab.py inspect-wire --target testnet-14 --id 71 < response.bin
```

A request envelope has no target field. Verify the destination independently before using it. The reader accepts only `testnet-10`, `testnet-14` or `simnet` and an exact matching response suffix. It rejects missing, ambiguous, malformed, oversized or error-bearing replies. The output is a `covex.test.node-wire.v1` summary. In **Network** paste that JSON in the first field, leave the reviewed reference empty and select **Check report**. Its server version and sync status describe the supplied bytes only. An unauthenticated response cannot satisfy the stronger paired identity requirements.

## Reproduce the checks

Use a fresh private virtual environment with Python 3.12 and protoc 3.21.12, Rust 1.95 or later and the locked repository dependencies. The pure-Python wheel used by the wire checks is pinned by digest. Obtain the wheel from a trusted source, compare the exact filename and digest, then install from the reviewed local copy.

```sh
python3 -m venv .venv-lab
. .venv-lab/bin/activate
python -m pip download --only-binary=:all: --platform any --no-deps protobuf==6.33.6
echo '77179e006c476e69bf8e8ce866640091ec42e1beb80b213c3900006ecfba6901  protobuf-6.33.6-py3-none-any.whl' | sha256sum -c -
python -m pip install --no-index --no-deps ./protobuf-6.33.6-py3-none-any.whl
```

From the repository root, build the locked standalone engine as documented above. Set `COVEX_LAB_PROTO_DIR` to `rpc/grpc/core/proto` in the same verified Rusty Kaspa checkout at `546fd3cde8b0d6c3204818e4ec6d19b0649c3297`. The wire test checks both source file digests, generates fresh Python bindings into a temporary directory, compares canonical request bytes and reads responses produced by those bindings. The parity test uses only public standalone constants.

```sh
export COVEX_LAB_PROTO_DIR="$KASPA_TN14_SOURCE/rpc/grpc/core/proto"
export COVEX_TN14_EXEC="$PWD/scripts/tn14-lab/target/release/covex-tn14-lab"
# Supply the independently built Toccata executable for the cross-engine release check.
: "${COVEX_TOCCATA_EXEC:?Set the absolute path to the reviewed Toccata executable}"
export COVEX_TOCCATA_EXEC
python3 -B -m unittest discover -s scripts -p test_covex_lab.py -v

cd frontend
npm run test:hosted
npm run lint
node test-app/lab/extra/check-native.mjs "$COVEX_TN14_EXEC"
```

Run browser checks inside a private loopback-only namespace with the installed Chromium engine. Use new evidence directories. The hosted check needs a built, paired test artifact and the reviewed production-profile sibling for the host separation rehearsal. The command refuses a namespace with a non-loopback interface.

```sh
node test-app/check-shell.mjs --lab-only --production-dist "$SITE_DIST" --evidence "$EVIDENCE/hosted"
```
