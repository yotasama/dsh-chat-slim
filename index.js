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
      const source = original.apply(controller, args)
      return (async function* patchedFollowStream() {
        for await (const frame of source) {
          try {
            if (frame !== null && typeof frame === 'object' && frame.type === 'snapshot' && Array.isArray(frame.records)) {
              yield {
                ...frame,
                records: transform.compactRecords(frame.records, { keepLatestReasoning: true }),
              }
              continue
            }
            if (frame !== null && typeof frame === 'object' && frame.type === 'event'
              && frame.event !== null && typeof frame.event === 'object') {
              yield { ...frame, event: transform.compactLiveEvent(frame.event) }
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
        const result = await original.apply(controller, args)
        try {
          if (result !== null && typeof result === 'object' && Array.isArray(result.records)) {
            return {
              ...result,
              records: transform.compactRecords(result.records, { keepLatestReasoning: false }),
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
