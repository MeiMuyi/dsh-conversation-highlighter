/** Host half of the conversation highlighter bundle: durable file persistence. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Durable store location: a per-user folder that survives app-data deletion.
 * `DSH_HIGHLIGHTER_FILE` (an environment variable) overrides it, e.g. to place
 * the file on another drive.
 * @returns the absolute path of the highlights JSON file.
 */
function highlightsFile() {
  const override = process.env.DSH_HIGHLIGHTER_FILE
  if (typeof override === 'string' && override.trim() !== '') return override
  return join(homedir(), '.dsh-highlights', 'highlights.json')
}

/**
 * Read the current store; a missing file is an empty store, malformed JSON
 * throws so the client keeps its localStorage mirror instead of clearing data.
 * @param file - resolved store path.
 * @returns the parsed per-session highlight map.
 */
function readStore(file) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return {}
    throw error
  }
  if (raw.trim() === '') return {}
  const parsed = JSON.parse(raw)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

/**
 * Write the whole store atomically-enough for a personal annotation file.
 * @param file - resolved store path.
 * @param value - per-session highlight map supplied by the browser.
 */
function writeStore(file, value) {
  const safe = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(safe, null, 2), 'utf8')
}

/**
 * Register an exact `/api/highlighter` route the browser can POST load/save to.
 * Uses `connection.fetch` (an exact Fetch route) rather than `connection.rpc.handle`,
 * because the latter dereferences the caller's `webServer` service and throws
 * "cannot get property 'webServer' without inject" in this DSH build.
 * @param ctx - Host plugin context carrying the Connection service.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/highlighter',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try {
        body = await request.json()
      } catch {
        return Response.json({
          ok: false,
          error: { code: 'highlighter/bad-request', message: 'body is not JSON', details: {} },
        })
      }
      const endpoint = body && body.endpoint
      const file = highlightsFile()
      try {
        if (endpoint === 'load') return Response.json({ ok: true, value: readStore(file) })
        if (endpoint === 'save') {
          writeStore(file, body.payload)
          return Response.json({ ok: true, value: true })
        }
        return Response.json({
          ok: false,
          error: { code: 'highlighter/unknown-endpoint', message: String(endpoint), details: {} },
        })
      } catch (error) {
        return Response.json({
          ok: false,
          error: {
            code: 'highlighter/io',
            message: error instanceof Error ? error.message : String(error),
            details: {},
          },
        })
      }
    },
  }), 'conversation-highlighter: persistence route')
}

/** Services required by the Host half. */
export const inject = ['connection']
