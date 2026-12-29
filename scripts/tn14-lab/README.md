# Standalone Testnet 14 comparison

This local binary compares two executions of one bounded, public script. It uses the official `kaspa-txscript` engine at [2.3.0-tn14.1](https://github.com/kaspanet/rusty-kaspa/tree/546fd3cde8b0d6c3204818e4ec6d19b0649c3297). The script is read once. Both runs receive fresh engine state, an identical script-unit budget and the upstream default cost per signature operation. The first run disables experimental instructions. The second enables them.

No network, transaction context, wallet, signature, proof or runtime service is involved. The tool reports observed standalone outcomes. A matching report in the Lab does not verify who produced it, whether a node accepts the script or whether a transaction settled.

## Build from the repository root

Use Rust 1.95 or later and the committed lockfile. Obtain the locked dependencies in a reviewed build environment before running offline.

```sh
cargo fetch --manifest-path scripts/tn14-lab/Cargo.toml --locked
cargo test --manifest-path scripts/tn14-lab/Cargo.toml --release --locked --offline -- --test-threads=1
cargo build --manifest-path scripts/tn14-lab/Cargo.toml --release --locked --offline
```

With a custom `CARGO_TARGET_DIR`, use the corresponding release binary. The default executable is `scripts/tn14-lab/target/release/covex-tn14-lab`.

## Compare public bytes

```sh
printf '%s\n' '51 e0 75 51' | ./scripts/tn14-lab/target/release/covex-tn14-lab --budget 1000000
```

In Test Covex, open **Lab → Script** and choose **Flag example**. Select **Decode script**. The standalone command under the result adds `--expect-sha256` with the digest of the decoded bytes. Save only that public example in a local `public.hex` file before using the command. No script is sent by the browser. The helper exits before running the engine if the digest differs.

Paste the returned JSON into **Native comparison** and select **Decode script** again. The report shows the budget, both verdicts, the units charged to each run and the exact signed difference. A rejected script or an exhausted budget is a measured verdict. The CLI returns success for a completed pair regardless of those verdicts. Invalid arguments, changed bytes, malformed pushes and unsupported operations return exit code 2 and no JSON. A write failure returns exit code 1. Remove temporary copies of the input and result when finished.

## Scope of the local profile

The input accepts up to 64 KiB of ASCII hex text and whitespace, with an optional `0x` prefix. The resulting script must contain 1 to 10,000 bytes. Use a canonical decimal budget between 1 and 1,000,000 script units. The allowlist supports direct data pushes of 1–75 bytes, small integer constants, verification, selected stack operations, equality, addition, subtraction, boolean comparisons and the existing `OpBlake2s` instruction. This last instruction illustrates the runtime switch. Other operations remain available for static inspection where recognized.

The sample `51 e0 75 51` is rejected with the switch off and accepted with the switch on at this pin with the demonstrated budget. The upstream meter charges newly produced bytes. The sample `03 01 02 03 76 75` duplicates a three-byte literal. It succeeds with a budget of three units and exceeds a budget of two. The initial literal alone costs no runtime script units. A failed charge is excluded from `usedScriptUnits`.

## Evidence format

The outer JSON object contains only `schema` equal to `covex.test.tn14.comparison.v1` and `runs`, an ordered pair. Each run has the following fields.

| Field | Meaning |
| --- | --- |
| `target` and `mode` | `testnet-14` and `standalone` |
| `engineRevision` | The exact 40-character upstream commit pinned in Cargo.toml |
| `scriptBytes` and `scriptSha256` | Byte count as a JSON integer and lowercase hexadecimal SHA-256 of the decoded bytes |
| `flags` | Exactly `pqOpcodes` as a boolean and `sigOpScriptUnits` as a quoted unsigned integer |
| `budgetScriptUnits` and `usedScriptUnits` | Exact quoted decimal strings. The budget is positive and the charged amount cannot exceed it |
| `outcome` | `accepted`, `rejected` or `budget-exceeded` |

A different engine revision requires a new compatibility review before the hosted reader accepts it. The standalone flag does not enable any application feature.
