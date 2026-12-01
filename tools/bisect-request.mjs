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
function bodyFor(request, variant) {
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
    stream: false,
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
async function call(base, key, body) {
  const response = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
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
  if (file === undefined) die('usage: node tools/bisect-request.mjs <dump.jsonl> [--last] [--dry] [--key-file <path>]')
  const keyFileIndex = argv.indexOf('--key-file')
  const keyFile = keyFileIndex >= 0 ? argv[keyFileIndex + 1] : undefined
  const base = process.env.DEEPSEEK_BASE_URL ?? DEFAULT_BASE
  const dry = argv.includes('--dry')

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split('\n').filter((line) => line.trim() !== '')
  if (lines.length === 0) die(`no requests in ${file}`)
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
    const body = bodyFor(request, variant)
    if (dry) {
      console.log(`${variant.padEnd(20)} would send ${String(JSON.stringify(body).length)} chars, tools=${String(body.tools?.length ?? 0)}, system=${body.system === undefined ? 'no' : 'yes'}, thinking=${body.thinking === undefined ? 'off' : 'on'}`)
      continue
    }
    try {
      const result = await call(base, key, body)
      console.log(`${variant.padEnd(20)} ${result.verdict.padEnd(12)} ${result.detail}`)
    } catch (error) {
      console.log(`${variant.padEnd(20)} ERROR        ${String(error?.message ?? error)}`)
    }
  }
}

await main()
