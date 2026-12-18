import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compactArguments,
  compactLiveEvent,
  compactRecords,
  createTransform,
  SYNTHETIC_TOOL_NAME,
  pruneUserMessage,
} from '../transform.js'
import {
  assistantMessage,
  event,
  record,
  records,
  stepEnd,
  stepStart,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
} from './support/events.js'

test('compactArguments keeps the useful bash fields', () => {
  const compacted = compactArguments('bash', JSON.stringify({
    description: 'List the project files',
    command: 'ls -la',
    filler: 'x'.repeat(2000),
  }))
  assert.deepEqual(JSON.parse(compacted), {
    description: 'List the project files',
    command: 'ls -la',
  })
})

test('compactArguments falls back safely for malformed JSON', () => {
  assert.equal(compactArguments('read', '{not json'), '{not json')
})

test('successful live tool results are capped at 300 characters', () => {
  const compacted = compactLiveEvent(toolResult(2, 'call-1', 'a'.repeat(400)))
  const text = compacted.data.message.content[0].text
  assert.equal(text, `${'a'.repeat(300)}…[omitted 100 chars]`)
  assert.equal(compacted.data.turn, 1)
})

test('failed tool results keep the error and a larger 1024-character cap', () => {
  const compacted = compactLiveEvent(toolResult(2, 'call-1', 'b'.repeat(2000), { isError: true }))
  const text = compacted.data.message.content[0].text
  assert.match(text, /^b{1024}…\[omitted 976 chars\]$/)
  assert.deepEqual(compacted.data.error, { code: 'tool-failed', message: 'failed' })
})

test('compactLiveEvent prunes injected context messages', () => {
  const compacted = pruneUserMessage(event('user/message', 1, {
    source: { kind: 'runtime-context' },
    content: [{ type: 'text', text: 'context'.repeat(100) }],
  }))
  assert.match(compacted.data.content[0].text, /injected context omitted: 700 chars \(runtime-context\)/)
  assert.deepEqual(compacted.data.source, { kind: 'runtime-context' })
})

test('compactRecords folds a contiguous successful tool run into one summary pair', () => {
  const input = records([
    turnStart(1),
    stepStart(2),
    toolCall(3, 'call-a', 'bash', { description: 'List files', command: 'ls' }),
    toolResult(4, 'call-a', 'a'.repeat(1000)),
    toolCall(5, 'call-b', 'read', { file_path: '/tmp/file' }),
    toolResult(6, 'call-b', 'b'.repeat(1000)),
    stepEnd(7),
    assistantMessage(8, 'Done'),
    turnEnd(9),
  ])

  const output = compactRecords(input, { keepLatestReasoning: true })

  // The client journal requires one entry per seq, so the length must not change.
  assert.equal(output.length, input.length)
  assert.deepEqual(output.map(entry => entry.event.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(output.map(entry => entry.event.type), [
    'turn/start',
    'step/start',
    'tool/call',
    'x',
    'x',
    'tool/result',
    'step/end',
    'assistant/message',
    'turn/end',
  ])

  const syntheticCall = output[2].event
  assert.equal(syntheticCall.data.name, SYNTHETIC_TOOL_NAME)
  const parsed = JSON.parse(syntheticCall.data.arguments)
  assert.equal(parsed.fromSeq, 3)
  assert.equal(parsed.toSeq, 6)
  assert.equal(parsed.description, '2 tool calls/1 step: bash×1,read×1')

  const syntheticResult = output[5].event
  assert.equal(syntheticResult.data.message.toolCallId, 'c3-6')
  assert.deepEqual(syntheticResult.data.message.content, [])

  for (const index of [3, 4]) {
    assert.equal(output[index].event.type, 'x')
    assert.equal(output[index].event.ignorable, true)
  }
})

test('failed tool pairs are kept instead of folded', () => {
  const input = records([
    turnStart(1),
    toolCall(2, 'call-a'),
    toolResult(3, 'call-a', 'c'.repeat(2000), { isError: true }),
    turnEnd(4),
  ])

  const output = compactRecords(input)

  assert.deepEqual(output.map(entry => entry.event.type), [
    'turn/start',
    'tool/call',
    'tool/result',
    'turn/end',
  ])
  assert.equal(output[2].event.data.message.toolCallId, 'call-a')
  assert.match(output[2].event.data.message.content[0].text, /^c{1024}…\[omitted 976 chars\]$/)
})

test('a single successful call stays visible and its result keeps the normal cap', () => {
  const input = records([
    turnStart(1),
    toolCall(2, 'call-a'),
    toolResult(3, 'call-a', 'a'.repeat(400)),
    turnEnd(4),
  ])

  const output = compactRecords(input)

  assert.equal(output[1].event.type, 'tool/call')
  assert.equal(output[1].event.data.name, 'bash')
  assert.equal(output[2].event.type, 'tool/result')
  assert.equal(output[2].event.data.message.content[0].text, `${'a'.repeat(300)}…[omitted 100 chars]`)
})

test('text dropped after the cap still gets an omission marker', () => {
  const compacted = compactLiveEvent(event('tool/result', 1, {
    turn: 1,
    message: {
      role: 'tool',
      toolCallId: 'call-a',
      source: { kind: 'tool', callId: 'call-a' },
      content: [
        { type: 'text', text: 'a'.repeat(300) },
        { type: 'text', text: 'b'.repeat(500) },
      ],
      isError: false,
    },
  }))
  assert.deepEqual(compacted.data.message.content.map(block => block.text), [
    'a'.repeat(300),
    '…[omitted 500 chars]',
  ])
})

test('a repeated header that starts a new series or changes reason is kept', () => {
  const header = (seq, extra = {}) => event('request/header', seq, {
    reason: 'resume',
    header: {
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      tools: [{ name: 'bash' }],
    },
    ...extra,
  })
  const input = records([
    header(1),
    assistantMessage(2, 'First'),
    header(3, { startsSeries: true }),
    assistantMessage(4, 'Second'),
    header(5, { reason: 'compaction' }),
    assistantMessage(6, 'Third'),
  ])

  const output = compactRecords(input)

  assert.deepEqual(output.map(entry => entry.event.type), [
    'request/header',
    'assistant/message',
    'request/header',
    'assistant/message',
    'request/header',
    'assistant/message',
  ])
})

test('repeated request headers are dropped after the first one', () => {
  const header = (seq) => event('request/header', seq, {
    reason: 'resume',
    header: {
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      tools: [{ name: 'bash', description: 'Run commands' }],
    },
  })
  const input = records([
    header(1),
    assistantMessage(2, 'First'),
    header(3),
    assistantMessage(4, 'Second'),
  ])

  const output = compactRecords(input)

  assert.equal(output[0].event.type, 'request/header')
  assert.equal(output[0].event.data.header.config.model, 'deepseek-chat')
  assert.equal(output[1].event.type, 'assistant/message')
  assert.equal(output[2].event.type, 'x')
  assert.equal(output[2].event.ignorable, true)
  assert.equal(output[3].event.type, 'assistant/message')
})

test('runtime-context user messages are dropped from history pages', () => {
  const input = records([
    event('user/message', 1, {
      source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: 'injected' }],
    }),
    assistantMessage(2, 'Answer'),
  ])

  const output = compactRecords(input)
  assert.equal(output[0].event.type, 'x')
  assert.equal(output[0].event.ignorable, true)
  assert.equal(output[1].event.type, 'assistant/message')
})

test('the snapshot option keeps only the latest reasoning preview', () => {
  const reasoning = (seq, text) => assistantMessage(seq, 'visible', {
    message: {
      id: `message-${seq}`,
      role: 'assistant',
      content: [
        { type: 'reasoning', text },
        { type: 'text', text: 'visible' },
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' },
    },
  })
  const input = records([
    reasoning(1, 'first reasoning line\nmore'),
    reasoning(2, 'second reasoning line\nmore'),
  ])

  const snapshot = compactRecords(input, { keepLatestReasoning: true })
  assert.equal(snapshot[0].event.data.message.content.some(block => block.type === 'reasoning'), false)
  assert.equal(snapshot[1].event.data.message.content[0].text, 'second reasoning line')

  const page = compactRecords(input, { keepLatestReasoning: false })
  assert.equal(page[0].event.data.message.content.some(block => block.type === 'reasoning'), false)
  assert.equal(page[1].event.data.message.content.some(block => block.type === 'reasoning'), false)
})

test('non-event frames and malformed records pass through unchanged', () => {
  const entries = [
    { type: 'other', value: 1 },
    { type: 'event', event: null },
    record(turnStart(1)),
  ]
  const output = compactRecords(entries)
  assert.equal(output[0], entries[0])
  assert.equal(output[1], entries[1])
  assert.equal(output[2].event.type, 'turn/start')
})

test('createTransform applies custom limits and the requested language', () => {
  const zh = createTransform({
    language: 'zh',
    maxToolResultChars: 10,
    maxFailedToolResultChars: 20,
    maxReasoningPreviewChars: 5,
    maxUserTextChars: 15,
  })

  const success = zh.compactLiveEvent(toolResult(2, 'call-a', 'a'.repeat(100)))
  assert.equal(success.data.message.content[0].text, `${'a'.repeat(10)}…[已省略 90 字符]`)

  const failed = zh.compactLiveEvent(toolResult(3, 'call-b', 'b'.repeat(100), { isError: true }))
  assert.equal(failed.data.message.content[0].text, `${'b'.repeat(20)}…[已省略 80 字符]`)

  const user = zh.compactLiveEvent(event('user/message', 4, {
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'x'.repeat(40) }],
  }))
  assert.equal(user.data.content[0].text, `${'x'.repeat(15)}…[已省略 25 字符]`)

  const reasoning = zh.compactLiveEvent(assistantMessage(5, 'visible', {
    message: {
      id: 'message-5',
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'reasoning text\nmore' },
        { type: 'text', text: 'visible' },
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' },
    },
  }))
  assert.equal(reasoning.data.message.content[0].text, 'reaso…')

  const folded = zh.compactRecords(records([
    turnStart(1),
    toolCall(2, 'call-a'),
    toolResult(3, 'call-a', 'ok'),
    toolCall(4, 'call-b'),
    toolResult(5, 'call-b', 'ok'),
    turnEnd(6),
  ]))
  assert.equal(folded[1].event.data.name, '工具调用汇总')
  assert.match(folded[1].event.data.arguments, /2 次工具调用\/1 步/)
})
