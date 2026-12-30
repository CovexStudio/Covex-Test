import { visitInstructions } from './rawInstruction.js';
// A byte-level admission check only. Whole-program execution, fees, live
// inputs, wallet approval and recovery checks are independent requirements.
// Deliberately independent of the Atlas, future branch and site configuration.
export const OPCODE_POLICY = 'covex.opcode-policy.v1';
export const OPCODE_OPERATIONS = Object.freeze([
  'decode','inspect','reconcile','execute','author','compile','assemble',
  'estimate','construct','attach','publish','fund','sign','spend','recover',
]);
const readOnly = new Set(['decode','inspect','reconcile']);
const rejected = new Set([0x65,0x66,0x80,0x81,0x8d,0x8e,0x98,0x99,0xca]);
const traps = new Set([0x50,0x62,0x6a,0x89,0x8a]);
const proof = 'OpZkPrecompile is for historical inspection only. Remove the proof instruction before creating a new lock.';
const unavailable = 'This instruction is unavailable in the released rules. Keep the original for inspection or choose a supported rule.';

function admission(byte, operation) {
  if (readOnly.has(operation)) return 'preserve';
  if (byte === 0xa6) return 'historical';
  if (byte >= 0xdb || rejected.has(byte)) return 'unsupported';
  if (traps.has(byte)) return operation === 'execute' ? 'unsupported' : 'guarded';
  return 'conditional';
}

export function opcodeReadiness(byte, operation) {
  const valid = Number.isInteger(byte) && byte >= 0 && byte <= 255 && OPCODE_OPERATIONS.includes(operation);
  const status = valid ? admission(byte,operation) : 'unknown';
  const allowed = status === 'conditional' || status === 'guarded' || status === 'preserve';
  const reason = status === 'historical' ? proof : status === 'unsupported' ? unavailable :
    status === 'guarded' ? 'Fails when reached. Only an untaken branch can contain this instruction.' :
    status === 'conditional' ? 'Requires program, network, fee, wallet and exit checks for this action.' :
    status === 'preserve' ? 'Preserve the exact record and its original interpretation.' :
    'Select a known operation and instruction.';
  return { policy:OPCODE_POLICY, operation, status, allowed, reason };
}

// Accept raw executed script bytes as hex, never a transaction ID, address,
// hash or a concatenation of payloads. PUSHDATA lengths are little-endian.
export function assertOpcodeOperation(scriptHex, context) {
  const { network, operation, policy = OPCODE_POLICY } = context || {};
  if (network !== 'mainnet' || policy !== OPCODE_POLICY || !OPCODE_OPERATIONS.includes(operation)) {
    throw new Error('Review the network, release policy and requested script action.');
  }
  if (typeof scriptHex !== 'string' || !scriptHex.length || scriptHex.length > 2000000 ||
      scriptHex.length % 2 !== 0 || /[^0-9a-f]/i.test(scriptHex)) {
    throw new Error('Provide the complete script as hexadecimal bytes within the script limit.');
  }
  if (readOnly.has(operation)) return;
  const result = visitInstructions(scriptHex, (byte, offset) => {
    const status = admission(byte,operation);
    if (status === 'historical' || status === 'unsupported') {
      return 'Unsupported Kaspa opcode 0x' + byte.toString(16).padStart(2,'0') +
        ' at byte ' + offset + '. ' + opcodeReadiness(byte,operation).reason;
    }
  });
  if (!result.ok) throw new Error(result.error);
}
