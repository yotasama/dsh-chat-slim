import { compactLiveEvent, compactRecords } from './transform.js'

export const name = 'dsh-chat-slim'
export const inject = ['sessionController']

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

export function apply(ctx) {
  const controller = ctx.sessionController
  if (controller === undefined) {
    warn(ctx, 'dsh-chat-slim: sessionController is unavailable; nothing was trimmed')
    return
  }
  // Host plugin is active; trimming failures fall through to original frames in patched methods.
  const restores = []

  restores.push(patchMethod(ctx, controller, 'follow', original => function patchedFollow(...args) {
    const source = original.apply(controller, args)
    return (async function* patchedFollowStream() {
      for await (const frame of source) {
        try {
          if (frame !== null && typeof frame === 'object' && frame.type === 'snapshot' && Array.isArray(frame.records)) {
            yield {
              ...frame,
              records: compactRecords(frame.records, { keepLatestReasoning: true }),
            }
            continue
          }
          if (frame !== null && typeof frame === 'object' && frame.type === 'event'
            && frame.event !== null && typeof frame.event === 'object') {
            yield { ...frame, event: compactLiveEvent(frame.event) }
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
            records: compactRecords(result.records, { keepLatestReasoning: false }),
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
}
