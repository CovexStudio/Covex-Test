// Static translation only. No user source is evaluated or sent to a JS engine.
// Version 2 preserves captured DOM elements across text replacements. A future
// runtime would need a separate protocol, resource policy and independent checks.
import { parse } from 'acorn'

const restricted = new Set(['document', 'mock', 'window', 'globalThis', 'location', 'parent', 'top', 'self'])
const identifier = /^[a-zA-Z][\w-]{0,63}$/
const variable = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/
const syntax = 'Use simple text assignments, local counters or button click handlers.'
function requireValue(value, explanation = syntax) {
  if (!value) throw new Error(explanation)
}

function member(node, name) {
  return node?.type === 'MemberExpression' && !node.optional && !node.computed && node.property.name === name
}

function translate(source) {
  let statements
  try {
    statements = parse(source, { ecmaVersion: 2022, sourceType: 'module' }).body
  } catch {
    throw new Error('JavaScript could not be parsed. Check the syntax in the editor.')
  }
  const elements = new Set()
  const values = new Map()
  let budget = 256
  function step() {
    requireValue(--budget >= 0, 'Use fewer operations in this local preview.')
  }

  function selector(node) {
    if (node?.type === 'Identifier' && elements.has(node.name)) return ['ref', node.name]
    if (node?.type !== 'CallExpression' || node.optional || node.arguments.length !== 1) return null
    if (node.callee?.object?.type !== 'Identifier' || node.callee.object.name !== 'document') return null
    const arg = node.arguments[0]
    if (arg?.type !== 'Literal' || typeof arg.value !== 'string') return null
    if (member(node.callee, 'getElementById') && identifier.test(arg.value)) return '#' + arg.value
    if (member(node.callee, 'querySelector') && /^[#.][a-zA-Z][\w-]{0,63}$/.test(arg.value)) return arg.value
    return null
  }

  function expression(node, depth = 1) {
    step()
    requireValue(depth <= 12, 'Simplify the expression before previewing it.')
    if (node?.type === 'Literal') {
      requireValue((typeof node.value === 'string' && node.value.length <= 2048) || Number.isSafeInteger(node.value))
      return ['value', node.value]
    }
    if (node?.type === 'Identifier' && values.has(node.name)) return ['local', node.name]
    if (member(node, 'textContent')) {
      const target = selector(node.object)
      requireValue(target)
      return ['read', target]
    }
    if ((member(node, 'state') || member(node, 'amount')) &&
      node.object.type === 'Identifier' && node.object.name === 'mock') return ['mock', node.property.name]
    if (node?.type === 'BinaryExpression' && node.operator === '+') {
      return ['plus', expression(node.left, depth + 1), expression(node.right, depth + 1)]
    }
    if (node?.type === 'TemplateLiteral') {
      const parts = []
      for (const [i, item] of node.quasis.entries()) {
        requireValue(item.value.cooked !== null && item.value.cooked.length <= 2048)
        parts.push(['value', item.value.cooked])
        if (node.expressions[i]) parts.push(expression(node.expressions[i], depth + 1))
      }
      requireValue(parts.length <= 17)
      return ['template', ...parts]
    }
    throw new Error(syntax)
  }

  function handler(target, fn, method = 'click') {
    requireValue(target && ['ArrowFunctionExpression', 'FunctionExpression'].includes(fn?.type)
      && !fn.async && !fn.generator && !fn.id && !fn.params.length)
    const body = fn.body.type === 'BlockStatement'
      ? fn.body.body.map(item => {
        requireValue(item.type === 'ExpressionStatement')
        return operation(item.expression, true)
      }) : [operation(fn.body, true)]
    requireValue(body.length > 0 && body.length <= 24, 'A click handler must contain 1 to 24 local operations.')
    return [method, target, body]
  }

  function operation(node, nested = false) {
    step()
    if (!nested && node?.type === 'CallExpression' && !node.optional && member(node.callee, 'addEventListener')) {
      requireValue(node.arguments.length === 2 && node.arguments[0].type === 'Literal' && node.arguments[0].value === 'click')
      return handler(selector(node.callee.object), node.arguments[1])
    }
    if (node?.type === 'UpdateExpression') {
      requireValue(node.argument.type === 'Identifier' && values.get(node.argument.name) === 'let')
      return ['count', node.argument.name, node.operator === '++' ? 1 : -1]
    }
    requireValue(node?.type === 'AssignmentExpression' && ['=', '+='].includes(node.operator))
    const { left, right, operator } = node
    if (!nested && member(left, 'onclick') && operator === '=') return handler(selector(left.object), right, 'onclick')
    const value = expression(right)
    const assignment = operator === '=' ? value : ['plus', expression(left), value]
    if (member(left, 'textContent')) {
      const target = selector(left.object)
      requireValue(target)
      return ['text', target, assignment]
    }
    requireValue(left.type === 'Identifier' && values.get(left.name) === 'let')
    return ['set', left.name, assignment]
  }

  const output = []
  for (const statement of statements) {
    step()
    if (statement.type === 'EmptyStatement') continue
    if (statement.type === 'ExpressionStatement') {
      output.push(operation(statement.expression))
      continue
    }
    requireValue(statement.type === 'VariableDeclaration' && ['let', 'const'].includes(statement.kind))
    for (const { id, init } of statement.declarations) {
      step()
      requireValue(id.type === 'Identifier' && variable.test(id.name) && !restricted.has(id.name))
      const target = selector(init)
      if (target) {
        requireValue(statement.kind === 'const', 'Use const for preview elements.')
        elements.add(id.name)
        output.push(['bind', id.name, target])
      } else {
        output.push(['set', id.name, expression(init)])
        values.set(id.name, statement.kind)
      }
    }
  }
  return output
}

export function previewPacket({ html = '', css = '', js = '', mock = { state: 'Draft', amount: '0' } }) {
  for (const [source, limit, label] of [[html, 32768, 'HTML'], [css, 16384, 'CSS'], [js, 8192, 'JavaScript']]) {
    requireValue(typeof source === 'string' && source.length <= limit && new TextEncoder().encode(source).length <= limit,
      label + ' must fit within ' + limit / 1024 + ' KiB for the local preview.')
  }
  requireValue(html.trim(), 'Add some HTML before starting a preview.')
  requireValue(mock && typeof mock === 'object' && !Array.isArray(mock) && Object.keys(mock).sort().join(',') === 'amount,state'
    && typeof mock.state === 'string' && /^[^\p{Cc}]{1,80}$/u.test(mock.state)
    && typeof mock.amount === 'string' && /^(?:0|[1-9]\d{0,19})(?:\.\d{1,8})?$/.test(mock.amount),
  'Use a short sample state and a decimal amount with up to eight places.')
  return { kind: 'covex-preview-v2', html, css, mock: { state: mock.state, amount: mock.amount }, plan: translate(js) }
}
