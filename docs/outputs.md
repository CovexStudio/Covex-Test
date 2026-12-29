# Review a test output report

Open **Lab → Outputs** at `/lab#outputs`. The two files stay in the current page. The viewer can compare the numbers and references in them. It cannot determine whether a listed output remains unspent.

## Try the disconnected example

Choose **Local simulation**, then **Output example**. Inspect the two inputs and select **Review outputs**. The report lists two fictional entries. Their total is exactly 9,007,199,354,740,994 sompi. This example uses a value above the safe integer range for JavaScript numbers. The viewer works with whole units throughout.

**Review and export** shows the summary before download. Public identifiers are omitted by default. Turn off measurements to leave out the amounts as well. The summary records the selected profile, reported target, observation time, reset generation and local review status. It cannot be imported as permission to act.

## Compare your own public files

Select the original **Testnet 10**, **Testnet 14** or **Simnet** profile. Keep the report and your independent reference separate. **Open file** in each field accepts UTF-8 JSON. Use the original report without a byte order mark. Reformatting it, including changing line endings, changes its digest. Preserve an unedited copy outside the browser.

A matching digest confirms only that the supplied bytes match the reference. If someone rewrites both files together, this comparison cannot authenticate their origin. Obtain the reference from a source you have checked independently. Never paste account material, wallet approvals, credentials or private inputs.

### Output report

The version 1 file has an exact set of fields. Its size limit is 256 KiB.

| Field | Required content |
| --- | --- |
| `schema` | `covex.test.outputs.v1` |
| `observation` | The public `covex-test-observation-v1` object for `node-read` described in the [diagnostic guide](../scripts/test-lab-service/README.md) |
| `blockId` and `covenantId` | Nonzero 32-byte identifiers in lowercase hexadecimal |
| `virtualDaaScore` | The observed virtual DAA score as a quoted unsigned 64-bit decimal integer |
| `outputs` | An array of up to 500 records for the same covenant |

Every record contains exactly `transactionId`, `index`, `covenantId`, `amountSompi` and `blockDaaScore`. Use a nonzero lowercase 32-byte hexadecimal transaction ID and the same covenant ID as the report. The output index is an unquoted integer from 0 to 4,294,967,295. Both the positive amount and the block score are quoted unsigned 64-bit integers in decimal. Use no leading zeroes, separators or decimal points.

A transaction and index together identify one output. Duplicate references, a future block score and inconsistent scores for the same transaction stop the comparison. An empty list means no rows were supplied. It cannot establish a zero balance or complete history.

### Independently reviewed reference

This file is limited to 8 KiB. It contains exactly six fields.

| Field | Required content |
| --- | --- |
| `schema` | `covex.test.outputs-review.v1` |
| `review` | The independent `covex-test-review-v1` reference for `node-read` |
| `blockId`, `covenantId` and `virtualDaaScore` | The expected block, covenant and virtual score |
| `reportSha256` | Lowercase hexadecimal SHA-256 of the UTF-8 report bytes |

The two nested records must agree on release, origin, exact network, instance, endpoint, genesis, node build, rule set and reset epoch. Each has a null wallet and program. Use integer Unix times in seconds. A capture must have occurred within the review window.

## Read the result

**Recorded test outputs** shows the original file entries and their arithmetic sum when the selected profile and the supplied public records pass the comparison. The current service has no approved network instance. The result always identifies the instance as unverified. No connection is attempted.

**Historical record only** retains the original context and withholds output references and totals. This applies when the service check is unavailable or stale, the network is suspended, a reset is pending or completed since capture, or a synchronized read is unconfirmed. An expired review or a capture over 60 seconds old also receives this status. Keep the source files for reconciliation. Reopen original records in the correct context after any profile change.

Wrong networks, a conflicting reset generation, malformed fields, duplicate JSON keys or inconsistent file identities stop the review. A service identity mismatch also stops the review. Use fresh diagnostic information to investigate. The viewer has no signing, spending, account import or submission action.
