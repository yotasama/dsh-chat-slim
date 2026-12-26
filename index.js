import Schema from '@deepseek-ai/schemastery'
import { createTransform, DEFAULT_OPTIONS, SUPPORTED_LANGUAGES } from './transform.js'

export const name = 'dsh-chat-slim'
export const inject = ['sessionController']

export const Config = Schema.object({
  language: Schema.union([...SUPPORTED_LANGUAGES]).default(DEFAULT_OPTIONS.language)
    .description('Label language for summaries and omitted markers: en or zh.'),
  maxToolResultChars: Schema.natural().min(1).max(1_000_000).default(DEFAULT_OPTIONS.maxToolResultChars)
    .description('Character cap for successful tool output.'),
  maxFailedToolResultChars: Schema.natural().min(1).max(1_000_000).default(DEFAULT_OPTIONS.maxFailedToolResultChars)
    .description('Character cap for failed tool output.'),
  maxReasoningPreviewChars: Schema.natural().min(1).max(10_000).default(DEFAULT_OPTIONS.maxReasoningPreviewChars)
    .description('Character cap for reasoning previews in live frames and follow snapshots.'),
  maxUserTextChars: Schema.natural().min(1).max(10_000_000).default(DEFAULT_OPTIONS.maxUserTextChars)
    .description('Character cap for real user text.'),
})

const PAGE_METHODS = ['page', 'events']

/** Per-request aggressive mode requested by clients (e.g. the mobile app). */
function wantsMinimal(request) {
  if (request === null || typeof request !== 'object') return false
  const mode = request.chatSlim
  return mode === true || mode === 'minimal' || mode === 'aggressive' || mode === 'max'
}

// DSH's gateway strips undeclared request fields before plugins see them, so
// clients also signal minimal mode through this harmless standard window.
const SLIM_SENTINEL_MAX_MESSAGES = 499
const SLIM_SENTINEL_MIN_MESSAGES = 49
const SLIM_SENTINEL_MIN_TURNS = 2

function isMinimalSentinel(request) {
  return request !== null && typeof request === 'object'
    && request.maxMessages === SLIM_SENTINEL_MAX_MESSAGES
    && request.turnWindow?.minMessages === SLIM_SENTINEL_MIN_MESSAGES
    && request.turnWindow?.minTurns === SLIM_SENTINEL_MIN_TURNS
}

function prepareRequest(request, kind) {
  if (request === null || typeof request !== 'object') return { minimal: false, request }
  const sentinel = isMinimalSentinel(request)
  const minimal = sentinel || wantsMinimal(request)
  if (!minimal) return { minimal: false, request }
  let next = request
  if (sentinel) {
    next = { ...request, maxMessages: 500 }
    if (kind === 'follow') next.turnWindow = { minMessages: 50, minTurns: 2 }
    else delete next.turnWindow
  }
  if (Object.hasOwn(next, 'chatSlim')) {
    if (next === request) next = { ...request }
    delete next.chatSlim
  }
  return { minimal: true, request: next }
}

function warn(ctx, message, error) {
  try {
    if (error === undefined) ctx.logger?.warn?.(message)
    else ctx.logger?.warn?.(`${message}: ${String(error)}`)
  } catch {
    // Logging must never break the stream.
  }
}

function patchMethod(ctx, controller, key, makeWrapper) {
  const original = controller[key]
  if (typeof original !== 'function') {
    warn(ctx, `dsh-chat-slim: sessionController.${key} is unavailable; skipping ${key} trimming`)
    return () => {}
  }
  const hadOwn = Object.hasOwn(controller, key)
  const wrapped = makeWrapper(original)
  controller[key] = wrapped
  return () => {
    if (controller[key] !== wrapped) return
    if (hadOwn) controller[key] = original
    else delete controller[key]
  }
}

export function apply(ctx, config = {}) {
  const controller = ctx.sessionController
  if (controller === undefined) {
    warn(ctx, 'dsh-chat-slim: sessionController is unavailable; nothing was trimmed')
    return
  }
  const transform = createTransform(config)
  // The wrappers are resources owned by this plugin instance; ctx.effect restores them on unload.
  ctx.effect(() => {
    const restores = []

    restores.push(patchMethod(ctx, controller, 'follow', original => function patchedFollow(...args) {
      const { minimal, request } = prepareRequest(args[0], 'follow')
      const minimalState = {}
      const source = original.apply(controller, request === args[0] ? args : [request, ...args.slice(1)])
      return (async function* patchedFollowStream() {
        for await (const frame of source) {
          try {
            if (frame !== null && typeof frame === 'object' && frame.type === 'snapshot' && Array.isArray(frame.records)) {
              const next = {
                ...frame,
                records: minimal
                  ? transform.compactMinimalRecords(frame.records)
                  : transform.compactRecords(frame.records, { keepLatestReasoning: true }),
              }
              if (minimal && frame.assistantStream !== undefined) {
                next.assistantStream = transform.compactMinimalAssistantStreamBaseline(frame.assistantStream)
              }
              yield next
              continue
            }
            if (frame !== null && typeof frame === 'object' && frame.type === 'event'
              && frame.event !== null && typeof frame.event === 'object') {
              const nextEvent = minimal
                ? transform.compactMinimalLiveEvent(frame.event, minimalState)
                : transform.compactLiveEvent(frame.event)
              if (nextEvent === null) continue
              yield { ...frame, event: nextEvent }
              continue
            }
            if (minimal && frame !== null && typeof frame === 'object' && frame.type === 'assistant-stream'
              && frame.frame !== null && typeof frame.frame === 'object') {
              yield { ...frame, frame: transform.compactMinimalStreamFrame(frame.frame) }
              continue
            }
          } catch (error) {
            warn(ctx, 'dsh-chat-slim: follow frame trimming failed; forwarding original frame', error)
          }
          yield frame
        }
      })()
    }))

    for (const key of PAGE_METHODS) {
      restores.push(patchMethod(ctx, controller, key, original => async function patchedPage(...args) {
        const { minimal, request } = prepareRequest(args[0], key)
        const result = await original.apply(controller, request === args[0] ? args : [request, ...args.slice(1)])
        try {
          if (result !== null && typeof result === 'object' && Array.isArray(result.records)) {
            return {
              ...result,
              records: minimal
                ? transform.compactMinimalRecords(result.records)
                : transform.compactRecords(result.records, { keepLatestReasoning: false }),
            }
          }
        } catch (error) {
          warn(ctx, `dsh-chat-slim: ${key} history trimming failed; forwarding original page`, error)
        }
        return result
      }))
    }

    return () => {
      for (const restore of restores.reverse()) restore()
    }
  })
}
