#!/usr/bin/env python3
"""Compare the release fixtures with local, immutable upstream Git objects.

No checkout, download, native execution or opcode invocation. Only the name,
byte, reservation and activation facts enter the instruction digest.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / 'frontend/test-app/lab/extra/release-pins.json'
TEN = '2607c4629fe3eddad4e957247c6955358fc96e04'
FOURTEEN = 'e14645cb9ff99d0d01ad10f3ac5833a7791ee2ff'
HELPER = '546fd3cde8b0d6c3204818e4ec6d19b0649c3297'
JOURNAL = 'b8d6de02c754180a66c350e6d882acbfdf4279a3'
PREVIOUS = 'f3b750e97d1cb073dc0d8c6bd8aead4773e4d33f'
STATE = 'zk/abi/src/batch_aggregator/journal/state_transition.rs'
OPCODES = 'crypto/txscript/src/opcodes/mod.rs'
PARAMS = 'consensus/core/src/config/params.rs'
VALIDATOR = 'consensus/src/processes/transaction_validator/tx_validation_in_utxo_context.rs'
HEADERS = re.compile(r'(?m)^ +opcode (?:\|Op[01]\| )?(\w+)<0x([0-9a-f]{2}), (?:\d+|u8|u16|u32)>[^\n]*')


def need(ok, explanation):
    if not ok:
        raise ValueError(explanation)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def read(repo, revision, path):
    env = dict(PATH=os.environ['PATH'], GIT_NO_LAZY_FETCH='1', GIT_NO_REPLACE_OBJECTS='1',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', GIT_ALLOW_PROTOCOL='',
               GIT_OPTIONAL_LOCKS='0', GIT_TERMINAL_PROMPT='0')
    return sp.check_output(['git', '-C', repo, 'cat-file', 'blob', revision + ':' + path], env=env, timeout=12)


def opcode_rows(text):
    def group(function):
        group = re.search(r'fn ' + function + r'\(&self\) -> bool \{\s*matches!\(CODE, ([^)]+)\)', text)
        need(group, 'Check opcode group ' + function)
        return set(re.findall(r'codes::(\w+)', group[1]))
    disabled = group('is_disabled')
    illegal = group('always_illegal')
    rows = []
    for declaration in HEADERS.finditer(text):
        name, code = declaration.groups()
        line = declaration[0]
        if name in disabled:
            kind = 'disabled'
        elif name in illegal:
            kind = 'illegal'
        elif '::InvalidOpcode(' in line:
            kind = 'invalid'
        elif '::EarlyReturn' in line or '::OpcodeReserved(' in line:
            kind = 'stops'
        elif text[declaration.end():].lstrip().startswith('if !vm.pq_opcodes_enabled {'):
            kind = 'enabled'
        else:
            need(' Err(' not in line, 'Review the unavailable opcode ' + code)
            kind = 'defined'
        rows.append([code, name, kind])
    need(len(rows) == 256 and all(int(row[0], 16) == i for i, row in enumerate(rows)),
         'Expected all 256 opcode declarations in byte order')
    return rows


def default_presence(params, suffix, activation=None):
    target = 'TESTNET_PARAMS' if suffix == 10 else 'TESTNET14_PARAMS'
    block = re.search(r'(?ms)^pub const ' + target + r': Params = Params \{(.*?)^\};$', params)
    need(block and f'Some({suffix}) => {target}' in params and
         f'net: NetworkId::with_suffix(NetworkType::Testnet, {suffix})' in block[1], 'Unexpected network binding')
    if activation is not None:
        need(f'pq_activation: ForkActivation::{activation}()' in block[1], 'Unexpected network gate')
    else:
        need('pq_activation:' not in block[1], 'Review the original Testnet 10 activation')


def encoding(source, size):
    body = source.decode('utf-8').split('pub fn encode(', 1)[1].split('}', 1)[0]
    fields = re.findall(r'w\.write\(args\.(\w+)(?:\.as_slice\(\))?\);', body)
    expected = ['prev_state', 'prev_lane_tip', 'new_state', 'new_lane_tip', 'new_seq_commit', 'covenant_id',
                'tx_image_id', 'batch_image_id', 'permission_spk_hash']
    if size == 352:
        expected.append('deposit_spk_hash')
    expected.append('lane_key')
    need(fields == expected and 32 * len(fields) == size and body.count('w.write(') == len(fields),
         'Review the journal field order')
    return digest(source)


def reference(args):
    legacy = read(args.rusty, TEN, PARAMS).decode()
    default_presence(legacy, 10)
    need('Some(14) => TESTNET14_PARAMS' not in legacy, 'Review the earlier network mapping')
    current = read(args.rusty, FOURTEEN, PARAMS).decode()
    default_presence(current, 10, 'never')
    default_presence(current, 14, 'always')
    need(b'.with_pq_opcodes(self.pq_activation.is_active(block_daa_score))' in read(args.rusty, FOURTEEN, VALIDATOR),
         'Check the consensus switch supplied to the engine')
    ten = opcode_rows(read(args.rusty, TEN, OPCODES).decode())
    fourteen = opcode_rows(read(args.rusty, FOURTEEN, OPCODES).decode())
    helper = opcode_rows(read(args.native, HELPER, OPCODES).decode())
    need(helper == fourteen, 'Standalone and release instruction metadata differ')
    need(all('enabled' != item[2] for item in ten), 'Unexpected gated Testnet 10 instruction')
    changes = [b[0] for a, b in zip(ten, fourteen) if a != b]
    need(changes == [item[0] for item in fourteen if item[2] == 'enabled'] and
         all(a[2] == 'invalid' for a in ten if a[0] in changes), 'Check release differences')
    earlier = args.previous_encoder.read_bytes() if args.previous_encoder else read(args.vprogs, PREVIOUS, STATE)
    need(digest(earlier) == '8ae7b75becb7a9baa2a37f735b0c191aebdea79de1e70c11854006ad8bb2b871',
         'The earlier journal encoder does not match the reviewed Git object')
    journal = read(args.vprogs, JOURNAL, STATE)
    runner = read(args.vprogs, JOURNAL, 'runner/src/config.rs')
    need(b'"testnet-10" | "testnet10" | "tn10"' in runner and
         b'v.strip_prefix("testnet-")' in runner and b'NetworkId::with_suffix(NetworkType::Testnet, n)' in runner,
         'Review the network name parser. This does not verify a deployment.')

    def pin(revision, entries):
        return {'revision': revision, 'bytes': len(entries),
                'sha256': digest(json.dumps(entries, separators=(',', ':')).encode())}

    return {
        'testnet-10': pin(TEN, ten),
        'testnet-14': pin(FOURTEEN, fourteen),
        'standalone': pin(HELPER, helper),
        'changes': changes,
        'journal320': {'revision': PREVIOUS, 'sha256': encoding(earlier, 320)},
        'journal352': {'revision': JOURNAL, 'sha256': encoding(journal, 352)},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for name in ['rusty', 'native', 'vprogs']:
        parser.add_argument('--' + name, type=Path, required=True, help='Local Git repository containing the pinned objects')
    parser.add_argument('--previous-encoder', type=Path, help='Optional pinned 320-byte encoder source for shallow repositories')
    pins = reference(parser.parse_args())
    need(pins == json.loads(PINS.read_text()), 'Review the release digests and fixtures before using these rules')
    print(json.dumps({'matched': True, 'scope': 'reference-only', 'pins': pins}, indent=2))


if __name__ == '__main__':
    main()
