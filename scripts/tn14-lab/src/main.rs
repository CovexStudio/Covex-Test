//! Offline, non-transactional comparison for public script examples only.
use kaspa_consensus_core::{
    hashing::sighash::SigHashReusedValuesUnsync, mass::ScriptUnits, tx::PopulatedTransaction,
};
use kaspa_txscript::{EngineFlags, TxScriptEngine, caches::Cache};
use kaspa_txscript_errors::TxScriptError;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};
use std::process::ExitCode;

const REVISION: &str = "546fd3cde8b0d6c3204818e4ec6d19b0649c3297";
const MAX_TEXT: u64 = 64 * 1024;
const MAX_SCRIPT: usize = 10_000;
const MAX_BUDGET: u64 = 1_000_000;
const USAGE: &str =
    "Supply --budget 1..1000000 [--expect-sha256 DIGEST] and public script hex on standard input.";

type Result<T> = std::result::Result<T, &'static str>;

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<(u64, Option<String>)> {
    if args.next().as_deref() != Some("--budget") {
        return Err(USAGE);
    }
    let raw = args.next().ok_or(USAGE)?;
    if raw.starts_with('0') || !raw.bytes().all(|c| c.is_ascii_digit()) {
        return Err(USAGE);
    }
    let budget = raw
        .parse::<u64>()
        .ok()
        .filter(|value| (1..=MAX_BUDGET).contains(value))
        .ok_or(USAGE)?;
    let expected = match args.next().as_deref() {
        None => None,
        Some("--expect-sha256") => {
            let digest = args.next().ok_or(USAGE)?;
            if digest.len() != 64
                || !digest
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                || args.next().is_some()
            {
                return Err(USAGE);
            }
            Some(digest)
        }
        _ => return Err(USAGE),
    };
    Ok((budget, expected))
}

fn read_script(input: impl Read) -> Result<Vec<u8>> {
    let mut raw = Vec::new();
    input
        .take(MAX_TEXT + 1)
        .read_to_end(&mut raw)
        .map_err(|_| "Cannot read standard input.")?;
    if raw.len() > MAX_TEXT as usize {
        return Err("Supply at most 64 KiB of public hex text.");
    }
    raw.retain(|c| !c.is_ascii_whitespace());
    let hex = raw
        .strip_prefix(b"0x")
        .or_else(|| raw.strip_prefix(b"0X"))
        .unwrap_or(&raw);
    if hex.is_empty() || hex.len() > MAX_SCRIPT * 2 || !hex.len().is_multiple_of(2) {
        return Err("Supply 1 to 10000 complete bytes in hexadecimal.");
    }
    let mut script = Vec::with_capacity(hex.len() / 2);
    for pair in hex.chunks_exact(2) {
        let digit = |byte: u8| {
            (byte as char)
                .to_digit(16)
                .ok_or("Only hexadecimal bytes are accepted.")
        };
        script.push(((digit(pair[0])? << 4) | digit(pair[1])?) as u8);
    }

    // Bound the standalone profile before any VM work. No transaction context,
    // signatures, proof operations, branching, long pushes or external data.
    let mut bytes = script.as_slice();
    while let Some((&op, rest)) = bytes.split_first() {
        bytes = match op {
            0x01..=0x4b => rest
                .get(op as usize..)
                .ok_or("Incomplete direct data push.")?,
            0x00
            | 0x4f
            | 0x51..=0x60
            | 0x69
            | 0x75
            | 0x76
            | 0x7c
            | 0x82
            | 0x87
            | 0x88
            | 0x93
            | 0x94
            | 0x9a..=0x9c
            | 0xe0 => rest,
            _ => {
                return Err(
                    "Instruction outside the standalone comparison profile. Use static inspection.",
                );
            }
        };
    }
    Ok(script)
}

fn run(script: &[u8], digest: &str, budget: u64, enabled: bool) -> Value {
    // All mutable state belongs to this run. No transaction or key material is created.
    let cache = Cache::new(0);
    let values = SigHashReusedValuesUnsync::new();
    let flags = EngineFlags::default();
    let sigop_units = flags.sigop_script_units.0;
    let mut engine =
        TxScriptEngine::<PopulatedTransaction<'_>, SigHashReusedValuesUnsync>::from_script_with_script_units_limit(
            script, &values, &cache, ScriptUnits(budget), flags,
        )
        .with_pq_opcodes(enabled);

    let verdict = match engine.execute() {
        Ok(()) => "accepted",
        Err(TxScriptError::ExceededCommittedScriptUnits { .. }) => "budget-exceeded",
        Err(_) => "rejected",
    };
    json!({
        "target": "testnet-14",
        "mode": "standalone",
        "engineRevision": REVISION,
        "scriptSha256": digest,
        "scriptBytes": script.len(),
        "flags": { "pqOpcodes": enabled, "sigOpScriptUnits": sigop_units.to_string() },
        "budgetScriptUnits": budget.to_string(),
        "usedScriptUnits": engine.used_script_units().0.to_string(),
        "outcome": verdict,
    })
}

fn compare_checked(input: impl Read, budget: u64, expected: Option<&str>) -> Result<Value> {
    let script = read_script(input)?;
    let digest = format!("{:x}", Sha256::digest(&script));
    if expected.is_some_and(|value| value != digest) {
        return Err("Script digest mismatch. Check the original bytes before comparing.");
    }
    Ok(json!({
        "schema": "covex.test.tn14.comparison.v1",
        "runs": [run(&script, &digest, budget, false), run(&script, &digest, budget, true)],
    }))
}

fn main() -> ExitCode {
    let report = parse_args(std::env::args().skip(1)).and_then(|(budget, expected)| {
        compare_checked(io::stdin().lock(), budget, expected.as_deref())
    });
    match report {
        Ok(value) => {
            if writeln!(io::stdout().lock(), "{value}").is_err() {
                eprintln!("Could not write comparison.");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compare(input: impl Read, budget: u64) -> Result<Value> {
        compare_checked(input, budget, None)
    }

    #[test]
    fn expected_identity_precedes_execution() {
        let id = "4ae81572f06e1b88fd5ced7a1a000945432e83e1551e6f721ee9c00b8cc33260";
        let (budget, expected) = parse_args(
            ["--budget", "100", "--expect-sha256", id]
                .map(str::to_owned)
                .into_iter(),
        )
        .unwrap();
        assert_eq!(expected.as_deref(), Some(id));
        assert!(compare_checked("51".as_bytes(), budget, expected.as_deref()).is_ok());
        assert!(compare_checked("00".as_bytes(), budget, expected.as_deref()).is_err());
        for invalid in ["short", "", &"G".repeat(64), &"A".repeat(64)] {
            assert!(
                parse_args(
                    ["--budget", "100", "--expect-sha256", invalid]
                        .map(str::to_owned)
                        .into_iter()
                )
                .is_err()
            );
        }
    }

    #[test]
    fn exact_pin_and_reproducible_pair() {
        let manifest = include_str!("../Cargo.toml");
        assert_eq!(manifest.matches(REVISION).count(), 3);
        let doc = compare("0x 51\n".as_bytes(), 1000).unwrap();
        assert_eq!(doc, compare("51".as_bytes(), 1000).unwrap());
        for (i, flag) in [false, true].into_iter().enumerate() {
            let item = &doc["runs"][i];
            assert_eq!(
                item["scriptSha256"],
                "4ae81572f06e1b88fd5ced7a1a000945432e83e1551e6f721ee9c00b8cc33260"
            );
            assert_eq!(item["engineRevision"], REVISION);
            assert_eq!(item["scriptBytes"], 1);
            assert_eq!(item["flags"]["pqOpcodes"], flag);
            assert_eq!(item["budgetScriptUnits"], "1000");
            assert_eq!(item["outcome"], "accepted");
        }
    }

    #[test]
    fn standalone_setting_changes_only_execution_not_input_identity() {
        // Only a fixed public constant is pushed. This checks instruction availability.
        let doc = compare("51e07551".as_bytes(), MAX_BUDGET).unwrap();
        let [off, on] = [&doc["runs"][0], &doc["runs"][1]];
        assert_eq!(off["outcome"], "rejected");
        assert_eq!(on["outcome"], "accepted");
        for name in [
            "scriptSha256",
            "budgetScriptUnits",
            "scriptBytes",
            "engineRevision",
        ] {
            assert_eq!(off[name], on[name]);
        }
        assert_eq!(
            off["flags"]["sigOpScriptUnits"],
            on["flags"]["sigOpScriptUnits"]
        );
        assert!(
            on["usedScriptUnits"]
                .as_str()
                .unwrap()
                .parse::<u64>()
                .unwrap()
                > 0
        );
    }

    #[test]
    fn rejects_false_and_accounts_only_successfully_charged_units() {
        let no = compare("00".as_bytes(), 100).unwrap();
        // The pinned implementation charges bytes produced by Dup. Encoded
        // literal data alone is already in the script and uses no runtime units.
        let literal = compare("03010203".as_bytes(), 2).unwrap();
        let short = compare("030102037675".as_bytes(), 2).unwrap();
        let exact = compare("030102037675".as_bytes(), 3).unwrap();
        for index in 0..2 {
            assert_eq!(no["runs"][index]["outcome"], "rejected");
            assert_eq!(literal["runs"][index]["outcome"], "accepted");
            assert_eq!(literal["runs"][index]["usedScriptUnits"], "0");
            assert_eq!(short["runs"][index]["outcome"], "budget-exceeded");
            assert_eq!(short["runs"][index]["usedScriptUnits"], "0");
            assert_eq!(exact["runs"][index]["outcome"], "accepted");
            assert_eq!(exact["runs"][index]["usedScriptUnits"], "3");
        }
    }

    #[test]
    fn payload_bytes_are_not_executable_and_unavailable_actions_are_refused() {
        let sample = compare("02 db e1 75 51 51 93 52 87".as_bytes(), 1000).unwrap();
        for row in sample["runs"].as_array().unwrap() {
            assert_eq!(row["outcome"], "accepted");
        }
        for raw in [
            "",
            "0x",
            "0",
            "gg",
            "02ff",
            "4effffffff",
            "db",
            "ac",
            "e1",
            "63",
        ] {
            assert!(read_script(raw.as_bytes()).is_err());
        }
        assert!(read_script("00".repeat(MAX_SCRIPT + 1).as_bytes()).is_err());
        assert!(read_script(" ".repeat(MAX_TEXT as usize + 1).as_bytes()).is_err());
        for arg in ["0", "01", "+1", "-1", "1.5", "1000001", "invalid"] {
            assert!(parse_args(["--budget".into(), arg.into()].into_iter()).is_err());
        }
        assert!(parse_args(["--budget".into(), "8".into(), "more".into()].into_iter()).is_err());
    }
}
