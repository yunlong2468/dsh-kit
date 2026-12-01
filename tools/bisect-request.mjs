#!/usr/bin/env node
/**
 * Bisect a provider-side `CONTENT_REFUSED` outside DSH.
 *
 * `CONTENT_REFUSED` means the provider's own review rejected the request. When the same
 * content passes in another client, the difference is in *what DSH sent*, so the only
 * honest way to find it is to replay DSH's exact request and drop one field at a time.
 *
 * This tool reads a request dump written by the kit's `dumpRequest` option, replays
 * variants of it against the Messages API, and prints a verdict per variant. It prints
 * no message text: only the variant name, the HTTP status, and `stop_reason`.
 *
 * Usage (PowerShell):
 *   $env:DEEPSEEK_API_KEY = 'sk-...'          # or pass --key-file <path>
 *   node tools/bisect-request.mjs <dump.jsonl> [--last] [--dry]
 *
 * Variants, in order:
 *   full              whatever DSH sent
 *   no-tools          tools[] removed
 *   no-system         system prompt removed
 *   last-user-only    only the final user message, with the system prompt
 *   no-thinking       thinking disabled for this call
 *   no-tools-no-system  both removed
 *
 * @module dsh-kit/tools/bisect-request
 */

import { readFileSync } from 'node:fs'

const DEFAULT_BASE = 'https://api.deepseek.com/anthropic'

/** @param {string} text - usage text. @returns {never} exits. */
function die(text) {
  console.error(text)
  process.exit(1)
}

/**
 * Read the API key from the environment or a file.
 * @param {string} [file] - file holding the key.
 * @returns {string} the key.
 */
function readKey(file) {
  if (typeof file === 'string' && file !== '') return readFileSync(file, 'utf8').trim()
  const key = process.env.DEEPSEEK_API_KEY ?? ''
  if (key.trim() === '') die('missing DEEPSEEK_API_KEY (or pass --key-file <path>)')
  return key.trim()
}

/**
 * Build the wire body for one replay variant.
 * @param {any} request - dumped options.
 * @param {string} variant - variant name.
 * @returns {any} Messages API body.
 */
function bodyFor(request, variant, stream = false) {
  const messages = Array.isArray(request?.messages) ? request.messages : []
  const tools = Array.isArray(request?.tools) ? request.tools : []
  const lastUser = [...messages].reverse().find((message) => message?.role === 'user')
  const keepTools = !variant.includes('no-tools')
  const keepSystem = !variant.includes('no-system')
  const system = typeof request?.system === 'string' ? request.system : ''
  const chosen = variant === 'last-user-only' ? (lastUser === undefined ? [] : [lastUser]) : messages
  return {
    model: request?.model,
    max_tokens: typeof request?.maxTokens === 'number' ? request.maxTokens : 4096,
    stream,
    ...(keepSystem && system !== '' ? { system } : {}),
    messages: chosen.map((message) => ({ role: message.role, content: message.content })),
    ...(keepTools && tools.length > 0 ? { tools: tools.map(toWireTool) } : {}),
    ...(variant === 'no-thinking' ? {} : { thinking: { type: 'enabled' } }),
  }
}

/**
 * Project one DSH tool schema onto the wire shape.
 * @param {any} tool - DSH tool definition.
 * @returns {any} wire tool.
 */
function toWireTool(tool) {
  return {
    name: tool?.name,
    description: tool?.description,
    input_schema: tool?.parameters ?? tool?.input_schema ?? { type: 'object', properties: {} },
  }
}

/**
 * One request, one verdict.
 * @param {string} base - API origin + protocol prefix.
 * @param {string} key - API key.
 * @param {any} body - request body.
 * @returns {Promise<{status: number, verdict: string, detail: string}>} the outcome.
 */
async function call(base, key, body, extraHeaders = {}) {
  const response = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (body.stream === true) {
    const refusal = /"stop_reason"\s*:\s*"refusal"/.test(text)
    const verdict = response.ok ? (refusal ? 'REFUSED' : 'ok') : `HTTP ${String(response.status)}`
    const events = text.split('\\n').filter((line) => line.startsWith('event:')).length
    return { status: response.status, verdict, detail: `stream events=${String(events)} bytes=${String(text.length)}` }
  }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  const stop = parsed?.stop_reason ?? ''
  const errorCode = parsed?.error?.type ?? parsed?.error?.code ?? ''
  const verdict = response.ok
    ? (stop === 'refusal' ? 'REFUSED' : 'ok')
    : `HTTP ${String(response.status)} ${String(errorCode)}`
  // Never print the content: lengths and reasons only.
  const detail = response.ok
    ? `blocks=${String((parsed?.content ?? []).length)} tokens=${String(parsed?.usage?.output_tokens ?? '?')}`
    : String(parsed?.error?.message ?? text.slice(0, 120)).replace(/\s+/g, ' ')
  return { status: response.status, verdict, detail }
}

async function main() {
  const argv = process.argv.slice(2)
  const file = argv.find((arg) => !arg.startsWith('--'))
  if (file === undefined) die('usage: node tools/bisect-request.mjs <dump.jsonl> [--list] [--index N] [--dry] [--stream] [--ua <user-agent>] [--key-file <path>]')
  const keyFileIndex = argv.indexOf('--key-file')
  const keyFile = keyFileIndex >= 0 ? argv[keyFileIndex + 1] : undefined
  const base = process.env.DEEPSEEK_BASE_URL ?? DEFAULT_BASE
  const dry = argv.includes('--dry')
  const stream = argv.includes('--stream')
  const uaIndex = argv.indexOf('--ua')
  const ua = uaIndex >= 0 ? argv[uaIndex + 1] : undefined

  let raw = ''
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (/^\d+$/.test(file)) {
      die(`"${file}" looks like an index, not a path — the file argument came from an unset variable.\n`
        + 'Pass the dump path in full quotes, e.g.\n'
        + '  node tools/bisect-request.mjs "D:\\...\\wire.jsonl" --wire --index 1 --variants')
    }
    die(`cannot read ${file}: ${String(error?.code ?? error)}\n`
      + 'Check the path exists; an unset PowerShell variable expands to nothing, which shifts --index into the file slot.')
  }
  const lines = raw.replace(/^\uFEFF/, '').split('\n').filter((line) => line.trim() !== '')
  if (lines.length === 0) die(`no requests in ${file}`)
  // --wire: lines are { url, method, headers, body } captured from the real fetch.
  if (argv.includes('--wire')) {
    const wireNotes = lines.map((line, index) => {
      try {
        const record = JSON.parse(line)
        const body = JSON.parse(record.body)
        return {
          index,
          at: String(record.at ?? ''),
          url: String(record.url ?? ''),
          model: String(body?.model ?? '?'),
          messages: Array.isArray(body?.messages) ? body.messages.length : 0,
          tools: Array.isArray(body?.tools) ? body.tools.length : 0,
          thinking: body?.thinking === undefined ? 'off' : 'on',
          bytes: line.length,
        }
      } catch {
        return { index, at: '?', url: '?', model: '?', messages: 0, tools: 0, thinking: '?', bytes: line.length }
      }
    })
    if (argv.includes('--list')) {
      console.log(`${'#'.padStart(3)}  ${'at'.padEnd(24)} ${'model'.padEnd(16)} ${'messages'.padStart(8)} ${'tools'.padStart(6)} ${'think'.padStart(6)} ${'size'.padStart(9)}`)
      for (const note of wireNotes) {
        console.log(`${String(note.index + 1).padStart(3)}  ${note.at.padEnd(24)} ${note.model.padEnd(16)} ${String(note.messages).padStart(8)} ${String(note.tools).padStart(6)} ${note.thinking.padStart(6)} ${`${String(Math.round(note.bytes / 1024))} KB`.padStart(9)}`)
      }
      return
    }
    const wireIndexFlag = argv.indexOf('--index')
    const wireIndex = wireIndexFlag >= 0 ? Number(argv[wireIndexFlag + 1]) : lines.length
    const chosen = wireNotes[wireIndex - 1]
    if (chosen === undefined) die(`no wire request #${String(wireIndex)} in ${file}`)
    console.log(`using wire request #${String(wireIndex)} of ${String(lines.length)} (model=${chosen.model}, messages=${String(chosen.messages)}, thinking=${chosen.thinking})`)
    const record = JSON.parse(lines[wireIndex - 1])
    // --blocks: test each content block of the user turn on its own.
    //
    // The harness packs a turn into several text blocks. When every whole-body variant
    // still refuses, one of those blocks is the trigger; testing them one at a time names
    // it without printing any of them.
    if (argv.includes('--blocks')) {
      const blockKey = dry ? '' : readKey(keyFile)
      const captured = JSON.parse(record.body)
      const blocks = (Array.isArray(captured.messages) ? captured.messages : [])
        .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      console.log(`${'block'.padEnd(10)} ${'type'.padEnd(10)} ${'chars'.padStart(7)} ${'verdict'.padEnd(12)} detail`)
      for (const [index, block] of blocks.entries()) {
        const body = {
          model: captured.model,
          max_tokens: 1024,
          stream: false,
          messages: [{ role: 'user', content: [block] }],
        }
        const chars = typeof block.text === 'string' ? block.text.length : 0
        if (dry) {
          console.log(`${`#${String(index + 1)}`.padEnd(10)} ${String(block.type).padEnd(10)} ${String(chars).padStart(7)} ${'dry'.padEnd(12)}`)
          continue
        }
        try {
          const response = await fetch(record.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': blockKey },
            body: JSON.stringify(body),
          })
          const responseText = await response.text()
          const refusal = /"stop_reason"\s*:\s*"refusal"/.test(responseText)
          const verdict = response.ok ? (refusal ? 'REFUSED' : 'ok') : `HTTP ${String(response.status)}`
          console.log(`${`#${String(index + 1)}`.padEnd(10)} ${String(block.type).padEnd(10)} ${String(chars).padStart(7)} ${verdict.padEnd(12)} ${String(responseText.length)} bytes`)
        } catch (error) {
          console.log(`${`#${String(index + 1)}`.padEnd(10)} ${String(block.type).padEnd(10)} ${String(chars).padStart(7)} ${'ERROR'.padEnd(12)} ${String(error?.message ?? error)}`)
        }
      }
      return
    }
    // --variants: mutate the captured wire body one field at a time. The captured request
    // is the one the provider refused, so whichever variant passes names the trigger.
    if (argv.includes('--variants')) {
      const wireKey = dry ? '' : readKey(keyFile)
      const baseHeaders = { ...record.headers }
      delete baseHeaders['content-length']
      delete baseHeaders.host
      delete baseHeaders['Content-Length']
      const original = JSON.parse(record.body)
      const variants = [
        ['full', (body) => body],
        ['no-tools', (body) => { delete body.tools; return body }],
        ['no-thinking', (body) => { delete body.thinking; return body }],
        ['no-cache-control', (body) => stripKey(body, 'cache_control')],
        ['no-metadata', (body) => { delete body.metadata; return body }],
        ['no-system-field', (body) => { delete body.system; return body }],
        ['system-as-field', systemAsField],
        ['no-stop', (body) => { delete body.stop_sequences; delete body.stop; return body }],
        ['small-max-tokens', (body) => { body.max_tokens = 4096; return body }],
        ['no-tools-no-thinking', (body) => { delete body.tools; delete body.thinking; return body }],
        ['tools-no-descriptions', toolsWithoutDescriptions],
        ['no-output-config', (body) => { delete body.output_config; return body }],
        ['no-plugin-packages', (body) => { delete body.dsh_plugin_packages; return body }],
      ]
      console.log(`${'variant'.padEnd(24)} ${'verdict'.padEnd(12)} detail`)
      for (const [name, mutate] of variants) {
        const body = mutate(structuredClone(original))
        if (dry) {
          console.log(`${name.padEnd(24)} ${'dry'.padEnd(12)} ${String(JSON.stringify(body).length)} chars`)
          continue
        }
        try {
          const response = await fetch(record.url, { method: record.method ?? 'POST', headers: baseHeaders, body: JSON.stringify(body) })
          const text = await response.text()
          const refusal = /"stop_reason"\s*:\s*"refusal"/.test(text)
          const verdict = response.ok ? (refusal ? 'REFUSED' : 'ok') : `HTTP ${String(response.status)}`
          let detail = `${String(text.length)} bytes`
          if (!response.ok) {
            try {
              detail = String(JSON.parse(text)?.error?.message ?? detail).replace(/\s+/g, ' ').slice(0, 100)
            } catch {
              detail = `${String(text.length)} bytes`
            }
          }
          console.log(`${name.padEnd(24)} ${verdict.padEnd(12)} ${detail}`)
        } catch (error) {
          console.log(`${name.padEnd(24)} ${'ERROR'.padEnd(12)} ${String(error?.message ?? error)}`)
        }
      }
      // Header-side variants: the harness identifies itself on every call, and a plain
      // client sends none of it.
      const headerVariants = [
        ['no-harness-headers', (map) => dropHeaders(map, (name) => name.startsWith('x-deepseek-harness-'))],
        ['no-user-agent', (map) => dropHeaders(map, (name) => name === 'user-agent')],
        ['no-harness-no-ua', (map) => dropHeaders(map, (name) => name.startsWith('x-deepseek-harness-') || name === 'user-agent')],
        ['plain-client', (map) => ({
          'content-type': 'application/json',
          accept: 'application/json',
          'anthropic-version': map['anthropic-version'] ?? '2023-06-01',
          ...(map['x-api-key'] === undefined ? {} : { 'x-api-key': map['x-api-key'] }),
        })],
      ]
      for (const [name, mutateHeaders] of headerVariants) {
        const headers = mutateHeaders({ ...baseHeaders })
        if (dry) {
          console.log(`${name.padEnd(24)} ${'dry'.padEnd(12)} headers=${Object.keys(headers).join(',')}`)
          continue
        }
        try {
          const response = await fetch(record.url, { method: record.method ?? 'POST', headers, body: JSON.stringify(original) })
          const responseText = await response.text()
          const refusal = /"stop_reason"\s*:\s*"refusal"/.test(responseText)
          const verdict = response.ok ? (refusal ? 'REFUSED' : 'ok') : `HTTP ${String(response.status)}`
          console.log(`${name.padEnd(24)} ${verdict.padEnd(12)} ${String(responseText.length)} bytes`)
        } catch (error) {
          console.log(`${name.padEnd(24)} ${'ERROR'.padEnd(12)} ${String(error?.message ?? error)}`)
        }
      }
      return
    }
    const key = dry ? '' : readKey(keyFile)
    const headers = { ...record.headers }
    delete headers['content-length']
    delete headers.host
    delete headers['Content-Length']
    if (dry) {
      console.log(`would POST ${record.url} with ${String(Object.keys(headers).length)} headers, ${String(record.body.length)} bytes body`)
      console.log(`headers: ${Object.keys(headers).join(', ')}`)
      return
    }
    if (headers['x-api-key'] === undefined && headers['authorization'] === undefined && key !== '') headers['x-api-key'] = key
    try {
      const response = await fetch(record.url, { method: record.method ?? 'POST', headers, body: record.body })
      const text = await response.text()
      const refusal = /"stop_reason"\s*:\s*"refusal"/.test(text)
      const asStream = String(record.headers['accept'] ?? record.headers['Accept'] ?? '').includes('event-stream')
      const verdict = response.ok ? (refusal ? 'REFUSED' : 'ok') : `HTTP ${String(response.status)}`
      let detail = `${String(text.length)} bytes`
      if (!asStream) {
        try {
          const parsed = JSON.parse(text)
          detail = `blocks=${String((parsed?.content ?? []).length)} stop=${String(parsed?.stop_reason ?? '?')} tokens=${String(parsed?.usage?.output_tokens ?? '?')}`
        } catch {
          detail = `${String(text.length)} bytes`
        }
      } else {
        detail = `stream bytes=${String(text.length)} stopRefusal=${String(refusal)}`
      }
      console.log(`wire replay ${verdict} ${detail}`)
    } catch (error) {
      console.log(`wire replay ERROR ${String(error?.message ?? error)}`)
    }
    return
  }
  const notes = lines.map((line, index) => {
    try {
      const parsed = JSON.parse(line)
      const options = parsed?.options ?? {}
      const messages = Array.isArray(options.messages) ? options.messages : []
      const tools = Array.isArray(options.tools) ? options.tools : []
      return {
        index,
        at: String(parsed?.at ?? ''),
        provider: String(options.provider ?? '?'),
        model: String(options.model ?? '?'),
        messages: messages.length,
        tools: tools.length,
        bytes: line.length,
      }
    } catch {
      return { index, at: '?', provider: '?', model: '?', messages: 0, tools: 0, bytes: line.length }
    }
  })
  if (argv.includes('--list')) {
    console.log(`${'#'.padStart(3)}  ${'at'.padEnd(24)} ${'provider'.padEnd(18)} ${'messages'.padStart(8)} ${'tools'.padStart(6)} ${'size'.padStart(9)}`)
    for (const note of notes) {
      console.log(`${String(note.index + 1).padStart(3)}  ${note.at.padEnd(24)} ${note.provider.padEnd(18)} ${String(note.messages).padStart(8)} ${String(note.tools).padStart(6)} ${`${String(Math.round(note.bytes / 1024))} KB`.padStart(9)}`)
    }
    return
  }
  const indexFlag = argv.indexOf('--index')
  const index = indexFlag >= 0 ? Number(argv[indexFlag + 1]) : lines.length
  const note = notes[index - 1]
  if (note === undefined) die(`no request #${String(index)} in ${file} (it has ${String(lines.length)})`)
  if (note.bytes > 900_000) {
    die(`request #${String(index)} is ${String(Math.round(note.bytes / 1024))} KB — too large to replay (cost and size limits).`
      + ` Pick a smaller line with --list, or ask the question in a fresh session and dump again.`)
  }
  console.log(`using request #${String(index)} of ${String(lines.length)} (provider=${note.provider}, messages=${String(note.messages)})`)
  const dump = JSON.parse(lines[index - 1])
  const request = dump?.options ?? {}
  const messages = Array.isArray(request.messages) ? request.messages : []
  const tools = Array.isArray(request.tools) ? request.tools : []
  console.log(`request: model=${String(request.model)} messages=${String(messages.length)} tools=${String(tools.length)} systemChars=${String(String(request.system ?? '').length)}`)
  console.log(`at=${String(dump?.at)} preset=${String(dump?.preset)}\n`)

  const variants = ['full', 'no-tools', 'no-system', 'last-user-only', 'no-thinking', 'no-tools-no-system']
  const key = dry ? '' : readKey(keyFile)
  for (const variant of variants) {
    const body = bodyFor(request, variant, stream)
    if (dry) {
      console.log(`${variant.padEnd(20)} would send ${String(JSON.stringify(body).length)} chars, tools=${String(body.tools?.length ?? 0)}, system=${body.system === undefined ? 'no' : 'yes'}, thinking=${body.thinking === undefined ? 'off' : 'on'}`)
      continue
    }
    try {
      const result = await call(base, key, body, ua === undefined ? {} : { 'user-agent': ua })
      console.log(`${variant.padEnd(20)} ${result.verdict.padEnd(12)} ${result.detail}`)
    } catch (error) {
      console.log(`${variant.padEnd(20)} ERROR        ${String(error?.message ?? error)}`)
    }
  }
}


/**
 * Delete one key everywhere in a request body.
 * @param {any} node - body or nested value.
 * @param {string} key - property to delete.
 * @returns {any} the same body, mutated.
 */
function stripKey(node, key) {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) {
    for (const item of node) stripKey(item, key)
    return node
  }
  delete node[key]
  for (const value of Object.values(node)) stripKey(value, key)
  return node
}

/**
 * Move system-role history messages into the top-level `system` field.
 * @param {any} body - request body.
 * @returns {any} the body with the system prompt in its dedicated field.
 */
function systemAsField(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const kept = []
  const texts = []
  for (const message of messages) {
    if (message?.role !== 'system') { kept.push(message); continue }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === 'text') texts.push(String(block.text ?? ''))
    }
  }
  body.messages = kept
  if (texts.length > 0) body.system = [String(body.system ?? ''), ...texts].filter((part) => String(part).trim() !== '').join('\n\n')
  return body
}

/**
 * Keep tool names and schemas, drop their prose descriptions.
 * @param {any} body - request body.
 * @returns {any} the body with description-free tools.
 */
function toolsWithoutDescriptions(body) {
  if (!Array.isArray(body.tools)) return body
  body.tools = body.tools.map((tool) => {
    const next = { ...tool }
    delete next.description
    return next
  })
  return body
}

/**
 * Drop headers by a name predicate.
 * @param {Record<string, string>} headers - header map.
 * @param {(name: string) => boolean} predicate - true for names to drop.
 * @returns {Record<string, string>} the remaining headers.
 */
function dropHeaders(headers, predicate) {
  const out = {}
  for (const [name, value] of Object.entries(headers)) {
    if (predicate(name.toLowerCase())) continue
    out[name] = value
  }
  return out
}

await main()
