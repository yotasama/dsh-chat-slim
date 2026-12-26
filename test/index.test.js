import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, Config, inject, name } from '../index.js'
import {
  assistantMessage,
  records,
  stepStart,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
} from './support/events.js'

function controllerFor(followFrames, pageRecords) {
  const follow = async function* () {
    yield* followFrames
  }
  const page = async () => ({ records: pageRecords, hasMore: false })
  const events = async () => ({ records: pageRecords, hasMore: false })
  return { follow, page, events }
}

function toolRun() {
  return records([
    turnStart(1),
    toolCall(2, 'call-a', 'bash', { description: 'List files', command: 'ls' }),
    toolResult(3, 'call-a', 'a'.repeat(1000)),
    toolCall(4, 'call-b', 'read', { file_path: '/tmp/file' }),
    toolResult(5, 'call-b', 'b'.repeat(1000)),
    turnEnd(6),
  ])
}

/** Minimal Cordis context: collect effects so a test can unload the plugin. */
function activate(controller, config) {
  const warnings = []
  const cleanups = []
  const ctx = {
    sessionController: controller,
    logger: { warn: message => warnings.push(message) },
    effect(setup) {
      const cleanup = setup()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
  }
  apply(ctx, config)
  return {
    warnings,
    dispose() {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
    },
  }
}

test('the bundle exports the expected identity', () => {
  assert.equal(name, 'dsh-chat-slim')
  assert.deepEqual(inject, ['sessionController'])
})

test('Config has documented defaults and rejects invalid values', () => {
  assert.deepEqual(Config({}), {
    language: 'en',
    maxToolResultChars: 300,
    maxFailedToolResultChars: 1024,
    maxReasoningPreviewChars: 80,
    maxUserTextChars: 50000,
  })
  assert.throws(() => Config({ language: 'fr' }), /language/)
  assert.throws(() => Config({ maxToolResultChars: 0 }), /maxToolResultChars/)
})

test('follow, page, and events are wrapped and restored', async () => {
  const pageRecords = toolRun()
  const originalFollow = async function* () {
    yield { type: 'snapshot', cursor: 6, records: pageRecords, hasMore: false }
    yield { type: 'event', event: toolResult(7, 'call-c', 'b'.repeat(1000)) }
    yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: 'raw' } }
  }
  const originalPage = async () => ({ records: pageRecords, hasMore: false })
  const originalEvents = async () => ({ records: pageRecords, hasMore: false })
  const controller = { follow: originalFollow, page: originalPage, events: originalEvents }

  const { dispose, warnings } = activate(controller)

  assert.notEqual(controller.follow, originalFollow)
  assert.notEqual(controller.page, originalPage)
  assert.notEqual(controller.events, originalEvents)

  const frames = []
  for await (const frame of controller.follow({}, new AbortController().signal)) frames.push(frame)

  assert.equal(frames[0].type, 'snapshot')
  assert.equal(frames[0].records.length, pageRecords.length)
  assert.equal(frames[0].records[1].event.data.name, 'Tool call summary')
  assert.equal(frames[1].event.data.message.content[0].text.length,
    `${'b'.repeat(300)}…[omitted 700 chars]`.length)
  assert.deepEqual(frames[2], { type: 'assistant-stream', frame: { type: 'chunk', chunk: 'raw' } })

  for (const method of ['page', 'events']) {
    const result = await controller[method]({})
    assert.equal(result.records.length, pageRecords.length)
    assert.equal(result.records[1].event.data.name, 'Tool call summary')
  }

  dispose()

  assert.equal(controller.follow, originalFollow)
  assert.equal(controller.page, originalPage)
  assert.equal(controller.events, originalEvents)
  assert.deepEqual(warnings, [])

  const restoredPage = await controller.page({})
  assert.equal(restoredPage.records[1].event.data.name, 'bash')
  assert.equal(restoredPage.records[2].event.type, 'tool/result')
})

test('apply uses the validated Config values', async () => {
  const pageRecords = records([
    toolResult(2, 'call-a', 'a'.repeat(100)),
  ])
  const controller = controllerFor([], pageRecords)

  const { dispose } = activate(controller, {
    language: 'zh',
    maxToolResultChars: 10,
  })
  const result = await controller.page({})
  assert.equal(result.records[0].event.type, 'tool/result')
  assert.equal(result.records[0].event.data.message.content[0].text, `${'a'.repeat(10)}…[已省略 90 字符]`)

  dispose()
  const restored = await controller.page({})
  assert.equal(restored.records[0].event.data.message.content[0].text, 'a'.repeat(100))
})

test('prototype methods are shadowed and then uncovered on cleanup', async () => {
  const pageRecords = toolRun()
  const proto = controllerFor([], pageRecords)
  const controller = Object.create(proto)

  const { dispose } = activate(controller)

  assert.equal(Object.hasOwn(controller, 'follow'), true)
  assert.equal(Object.hasOwn(controller, 'page'), true)
  assert.equal(Object.hasOwn(controller, 'events'), true)
  const wrappedPage = await controller.page({})
  assert.equal(wrappedPage.records[1].event.data.name, 'Tool call summary')

  dispose()

  assert.equal(Object.hasOwn(controller, 'follow'), false)
  assert.equal(Object.hasOwn(controller, 'page'), false)
  assert.equal(Object.hasOwn(controller, 'events'), false)
  assert.equal(controller.page, proto.page)
})

test('a missing events method is skipped without breaking the other methods', async () => {
  const pageRecords = toolRun()
  const originalFollow = async function* () {
    yield { type: 'snapshot', cursor: 4, records: pageRecords, hasMore: false }
  }
  const originalPage = async () => ({ records: pageRecords, hasMore: false })
  const controller = { follow: originalFollow, page: originalPage }

  const { dispose, warnings } = activate(controller)

  assert.equal(controller.follow === originalFollow, false)
  assert.equal(controller.page === originalPage, false)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /sessionController\.events is unavailable/)

  const frames = []
  for await (const frame of controller.follow({}, new AbortController().signal)) frames.push(frame)
  assert.equal(frames[0].records[1].event.data.name, 'Tool call summary')

  dispose()
  assert.equal(controller.follow, originalFollow)
  assert.equal(controller.page, originalPage)
})

test('a missing session controller is reported and does not throw', () => {
  const warnings = []
  const result = apply({ logger: { warn: message => warnings.push(message) } })
  assert.equal(result, undefined)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /sessionController is unavailable/)
})

test('trimming failures fall back to the original frame and page', async () => {
  const badPageRecords = new Array(1)
  Object.defineProperty(badPageRecords, 0, {
    get() {
      throw new Error('unreadable record')
    },
  })
  const snapshot = { type: 'snapshot', cursor: 1, records: badPageRecords, hasMore: false }
  const pageResult = { records: badPageRecords, hasMore: false }
  const originalPage = async () => pageResult
  const originalFollow = async function* () {
    yield snapshot
  }
  const controller = {
    follow: originalFollow,
    page: originalPage,
    events: async () => ({ records: badPageRecords, hasMore: false }),
  }

  const { dispose, warnings } = activate(controller)

  const frames = []
  for await (const frame of controller.follow({}, new AbortController().signal)) frames.push(frame)
  const page = await controller.page({})
  assert.equal(frames[0], snapshot)
  assert.equal(page, pageResult)
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /follow frame trimming failed/)
  assert.match(warnings[1], /page history trimming failed/)

  dispose()
})

test('chatSlim: minimal enables aggressive per-request trimming for follow and history', async () => {
  const snapshotRecords = records([
    turnStart(1),
    stepStart(2),
    toolCall(3, 'call-a'),
    toolResult(4, 'call-a', 'a'.repeat(1000)),
    assistantMessage(5, 'Final reply'),
    turnEnd(6),
  ])
  const originalFollow = async function* () {
    yield { type: 'snapshot', cursor: 6, records: snapshotRecords, hasMore: false }
    yield { type: 'event', event: stepStart(7) }
    yield {
      type: 'assistant-stream',
      frame: { type: 'chunk', attemptId: 'a', revision: 1, chunk: { type: 'reasoning-delta', index: 0, text: 'secret' } },
    }
  }
  const originalPage = async () => ({ records: snapshotRecords, hasMore: false })
  const controller = { follow: originalFollow, page: originalPage, events: originalPage }

  const { dispose } = activate(controller)

  const minimalFrames = []
  for await (const frame of controller.follow({ chatSlim: 'minimal' }, new AbortController().signal)) {
    minimalFrames.push(frame)
  }
  assert.deepEqual(minimalFrames[0].records.map(entry => entry.event.type), [
    'turn/start',
    'assistant/message',
    'turn/end',
  ])
  assert.equal(minimalFrames[0].records[1].event.data.message.content[0].text, 'Final reply')
  assert.equal(minimalFrames[1].event.type, 'chat-slim/status')
  assert.equal(minimalFrames[1].event.data.status, 'thinking')
  assert.equal(minimalFrames[2].frame.chunk.type, 'reasoning-delta')
  assert.equal(minimalFrames[2].frame.chunk.text, '')

  const minimalPage = await controller.page({ chatSlim: 'minimal' })
  assert.deepEqual(minimalPage.records.map(entry => entry.event.type), [
    'turn/start',
    'assistant/message',
    'turn/end',
  ])

  const normalFrames = []
  for await (const frame of controller.follow({}, new AbortController().signal)) normalFrames.push(frame)
  assert.equal(normalFrames[0].records[1].event.type, 'step/start')
  assert.equal(normalFrames[0].records[2].event.type, 'tool/call')

  dispose()
})

test('minimal sentinel restores the standard window before calling the original controller', async () => {
  const seen = []
  const snapshot = { type: 'snapshot', cursor: 0, records: [], hasMore: false }
  const controller = {
    follow(request) {
      seen.push(['follow', request])
      return (async function* () {
        yield snapshot
      })()
    },
    page(request) {
      seen.push(['page', request])
      return { records: [], hasMore: false }
    },
    events(request) {
      seen.push(['events', request])
      return { records: [], hasMore: false }
    },
  }
  const { dispose } = activate(controller)
  const sentinel = {
    address: { kind: 'session', sessionId: 's' },
    maxMessages: 499,
    turnWindow: { minMessages: 49, minTurns: 2 },
    chatSlim: 'minimal',
  }

  for await (const _ of controller.follow(sentinel, new AbortController().signal)) {
    // drain
  }
  await controller.page(sentinel)
  await controller.events(sentinel)

  assert.deepEqual(seen[0][1], {
    address: { kind: 'session', sessionId: 's' },
    maxMessages: 500,
    turnWindow: { minMessages: 50, minTurns: 2 },
  })
  assert.deepEqual(seen[1][1], {
    address: { kind: 'session', sessionId: 's' },
    maxMessages: 500,
  })
  assert.deepEqual(seen[2][1], {
    address: { kind: 'session', sessionId: 's' },
    maxMessages: 500,
  })
  assert.equal(Object.hasOwn(sentinel, 'chatSlim'), true)

  dispose()
})
