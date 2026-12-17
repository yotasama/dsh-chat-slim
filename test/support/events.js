/** Small wire-event builders shared by the tests. */

export function event(type, seq, data, extra = {}) {
  return { type, seq, time: seq * 1000, data, ...extra }
}

export function record(value) {
  return { type: 'event', event: value }
}

export function records(events) {
  return events.map(record)
}

export function toolCall(seq, callId, name = 'bash', args = '{}') {
  return event('tool/call', seq, {
    turn: 1,
    step: 1,
    callId,
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  })
}

export function toolResult(seq, callId, text = 'ok', options = {}) {
  const data = {
    turn: 1,
    message: {
      role: 'tool',
      toolCallId: callId,
      source: { kind: 'tool', callId },
      content: [{ type: 'text', text }],
      isError: options.isError === true,
    },
  }
  if (options.isError === true) {
    data.error = { code: 'tool-failed', message: 'failed' }
  }
  return event('tool/result', seq, data, { surfaceOp: 'append' })
}

export function assistantMessage(seq, text = 'Done', extraData = {}) {
  return event('assistant/message', seq, {
    turn: 1,
    step: 1,
    stream: [{ chunk: 'ignored' }],
    message: {
      id: `message-${seq}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: { provider: 'deepseek', model: 'deepseek-chat' },
    },
    ...extraData,
  }, { surfaceOp: 'append' })
}

export function turnStart(seq, turn = 1) {
  return event('turn/start', seq, { turn })
}

export function turnEnd(seq, turn = 1) {
  return event('turn/end', seq, { turn })
}

export function stepStart(seq, turn = 1, step = 1) {
  return event('step/start', seq, { turn, step })
}

export function stepEnd(seq, turn = 1, step = 1) {
  return event('step/end', seq, { turn, step })
}
