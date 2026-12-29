import { readSpendJson } from '../../src/lib/spendJson.js'

export const MAX_INPUT = 512 * 1024
export const check = (condition, message) => {
  if (!condition) throw new Error(message)
}

export function textWithinLimit(value, limit = MAX_INPUT) {
  check(typeof value === 'string' && value.length <= limit &&
    new TextEncoder().encode(value).length <= limit, 'Open a public file of at most ' + (limit / 1024) + ' KiB.')
  check(value.trim(), 'Enter a public record or open a file first.')
  return value
}

export function documentOf(raw) {
  return readSpendJson(textWithinLimit(raw), MAX_INPUT)
}

export function shape(value, keys, label) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)),
  'Check the fields in ' + label + '. Include every required field and remove unrelated data.')
}

export const identifier = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

export function uint64(value, label) {
  check(typeof value === 'string' && /^(?:0|[1-9][0-9]{0,19})$/.test(value)
    && BigInt(value) <= 0xffffffffffffffffn, label + ' must be a quoted, non-negative 64-bit integer.')
  return BigInt(value)
}

export function hexInput(raw) {
  const clean = textWithinLimit(raw).trim().replace(/^0x/i, '').replace(/\s/g, '').toLowerCase()
  check(/^[0-9a-f]+$/.test(clean) && clean.length % 2 === 0,
    'Enter complete hexadecimal bytes using two digits per byte.')
  return clean
}
