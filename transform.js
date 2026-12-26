// Wire-level trimming helpers for dsh-chat-slim.
// Disk logs, host sessions, and model context stay untouched.

export const DEFAULT_OPTIONS = Object.freeze({
  language: 'en',
  maxToolResultChars: 300,
  maxFailedToolResultChars: 1024,
  maxReasoningPreviewChars: 80,
  maxUserTextChars: 50000,
})

export const SUPPORTED_LANGUAGES = Object.freeze(['en', 'zh'])

const LABELS = Object.freeze({
  en: Object.freeze({
    syntheticToolName: 'Tool call summary',
    omitted: chars => `…[omitted ${chars} chars]`,
    injectedContext: (chars, kind) => `…[injected context omitted: ${chars} chars (${kind || 'context'})]`,
    steps: count => `/${count} step${count === 1 ? '' : 's'}`,
    toolCalls: count => `${count} tool call${count === 1 ? '' : 's'}`,
    thinking: 'Thinking…',
    callingTool: 'Calling tool…',
  }),
  zh: Object.freeze({
    syntheticToolName: '工具调用汇总',
    omitted: chars => `…[已省略 ${chars} 字符]`,
    injectedContext: (chars, kind) => `…[注入上下文已省略 ${chars} 字符（${kind || 'context'}）]`,
    steps: count => `/${count} 步`,
    toolCalls: count => `${count} 次工具调用`,
    thinking: '正在思考…',
    callingTool: '正在调用工具…',
  }),
})

/** Event type sent to clients that request `chatSlim: 'minimal'`. */
export const SLIM_STATUS_EVENT = 'chat-slim/status'

function positiveLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function normalizeOptions(input) {
  const language = SUPPORTED_LANGUAGES.includes(input?.language)
    ? input.language
    : DEFAULT_OPTIONS.language
  return {
    language,
    maxToolResultChars: positiveLimit(input?.maxToolResultChars, DEFAULT_OPTIONS.maxToolResultChars),
    maxFailedToolResultChars: positiveLimit(input?.maxFailedToolResultChars, DEFAULT_OPTIONS.maxFailedToolResultChars),
    maxReasoningPreviewChars: positiveLimit(input?.maxReasoningPreviewChars, DEFAULT_OPTIONS.maxReasoningPreviewChars),
    maxUserTextChars: positiveLimit(input?.maxUserTextChars, DEFAULT_OPTIONS.maxUserTextChars),
  }
}

/**
 * Create trimming helpers bound to one configuration.
 * @param {Partial<typeof DEFAULT_OPTIONS>} input config; missing values use defaults.
 * @returns {object} trimming helpers for one snapshot/page/live stream.
 */
export function createTransform(input = {}) {
  const options = normalizeOptions(input)
  const labels = LABELS[options.language]
  const SYNTHETIC_TOOL_NAME = labels.syntheticToolName
  const REASONING_PREVIEW_MAX = options.maxReasoningPreviewChars
  const FAILED_RESULT_MAX = options.maxFailedToolResultChars
  const SUCCESS_RESULT_MAX = options.maxToolResultChars
  const COMPACTION_PREVIEW_MAX = 200
  const USER_TEXT_MAX = options.maxUserTextChars

  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  function firstLine(text) {
    const index = text.indexOf('\n')
    return index === -1 ? text : text.slice(0, index)
  }

  function truncateText(text, max) {
    if (typeof text !== 'string' || text.length <= max) return text
    return `${text.slice(0, max)}${labels.omitted(text.length - max)}`
  }

  function previewLine(text, max) {
    const line = firstLine(text).trim()
    if (line === '') return ''
    return line.length > max ? `${line.slice(0, max)}…` : line
  }

  function cloneEnvelope(event, data) {
    const out = { type: event.type, seq: event.seq, time: event.time, data }
    if (Object.hasOwn(event, 'surfaceOp')) out.surfaceOp = event.surfaceOp
    if (event.ignorable === true) out.ignorable = true
    return out
  }

  function pruneValue(value, options = {}, depth = 0) {
    const maxString = options.maxString ?? 300
    const maxArray = options.maxArray ?? 5
    const maxKeys = options.maxKeys ?? 20
    const maxDepth = options.maxDepth ?? 4
    if (typeof value === 'string') return truncateText(value, maxString)
    if (typeof value !== 'object' || value === null) return value
    if (depth >= maxDepth) return '[…]'
    if (Array.isArray(value)) {
      return value.slice(0, maxArray).map(item => pruneValue(item, options, depth + 1))
    }
    const out = {}
    let count = 0
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      if (count >= maxKeys) break
      out[key] = pruneValue(item, options, depth + 1)
      count += 1
    }
    return out
  }

  function compactArguments(name, raw) {
    if (typeof raw !== 'string') return ''
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return truncateText(raw, 300)
    }
    if (!isRecord(parsed)) return truncateText(JSON.stringify(parsed), 200)

    const preferred = {
      bash: ['description', 'command'],
      read: ['path', 'file_path'],
      edit: ['path', 'file_path', 'description'],
      write: ['path', 'file_path'],
      search: ['query', 'pattern', 'description'],
      glob: ['pattern', 'path'],
      code: ['description'],
    }[name]

    const cleaned = pruneValue(parsed, { maxString: 160, maxArray: 3, maxKeys: 12, maxDepth: 3 })
    if (Array.isArray(preferred) && isRecord(cleaned)) {
      const picked = {}
      for (const key of preferred) {
        if (cleaned[key] !== undefined) picked[key] = cleaned[key]
      }
      if (Object.keys(picked).length > 0) {
        const json = JSON.stringify(picked)
        if (json.length <= 700) return json
      }
    }

    const json = JSON.stringify(cleaned)
    if (json.length <= 700) return json

    const summary = pickArgumentSummary(cleaned)
    return JSON.stringify({ description: truncateText(summary, 200) })
  }

  function pickArgumentSummary(cleaned) {
    for (const key of ['description', 'command', 'path', 'file_path', 'query', 'pattern']) {
      const value = cleaned[key]
      if (typeof value === 'string' && value !== '') return firstLine(value)
    }
    for (const value of Object.values(cleaned)) {
      if (typeof value === 'string' && value !== '') return firstLine(value)
    }
    return ''
  }

  function pruneMeta(meta) {
    if (meta === undefined) return undefined
    const pruned = pruneValue(meta, { maxString: 120, maxArray: 3, maxKeys: 10, maxDepth: 3 })
    try {
      if (JSON.stringify(pruned).length > 800) return undefined
    } catch {
      return undefined
    }
    return pruned
  }

  function pruneBlock(block) {
    if (!isRecord(block)) return block
    if (block.type === 'image') return block
    return pruneValue(block, { maxString: 300, maxArray: 3, maxKeys: 12, maxDepth: 3 })
  }

  function pruneContentBlocks(blocks, maxChars) {
    if (!Array.isArray(blocks)) return []
    const out = []
    let remaining = maxChars
    let dropped = 0
    for (const block of blocks) {
      if (!isRecord(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') {
        const text = block.text
        if (remaining <= 0) {
          dropped += text.length
          continue
        }
        if (text.length <= remaining) {
          out.push(block)
          remaining -= text.length
        } else {
          out.push({ ...block, text: `${text.slice(0, remaining)}${labels.omitted(text.length - remaining)}` })
          remaining = 0
        }
        continue
      }
      if (block.type === 'image') {
        out.push(block)
        continue
      }
      out.push(pruneBlock(block))
    }
    // Text blocks arriving after the cap was reached still need a visible marker.
    if (dropped > 0) out.push({ type: 'text', text: labels.omitted(dropped) })
    return out
  }

  function contentTextLength(blocks) {
    if (!Array.isArray(blocks)) return 0
    let total = 0
    for (const block of blocks) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') total += block.text.length
    }
    return total
  }

  function hasReasoning(event) {
    if (event.type !== 'assistant/message') return false
    const content = event.data?.message?.content
    if (!Array.isArray(content)) return false
    return content.some(block => isRecord(block) && block.type === 'reasoning'
      && typeof block.text === 'string' && block.text.trim() !== '')
  }

  function hasVisibleText(event) {
    if (event.type !== 'assistant/message') return false
    const content = event.data?.message?.content
    if (!Array.isArray(content)) return false
    return content.some(block => isRecord(block) && block.type === 'text'
      && typeof block.text === 'string' && block.text.trim() !== '')
  }

  function hasVisibleAssistantContent(event) {
    if (hasVisibleText(event)) return true
    if (event.type !== 'assistant/message') return false
    const content = event.data?.message?.content
    return Array.isArray(content) && content.some(block => isRecord(block) && block.type === 'image')
  }

  function isOrchestratorAssistant(event) {
    const source = event.data?.message?.source
    if (!isRecord(source)) return false
    return source.provider === 'dsh-orchestrator' || source.model === 'orchestrator'
  }

  // The orchestrator model inserts visible progress text before many tool batches,
  // which splits a continuous tool run. Keep the last visible assistant text in
  // each segment (a turn or the text after a human message) as the final answer
  // and fold the other orchestrator progress text into the tool run.
  function findNarrationDrops(events) {
    const drops = new Set()
    let segment = []
    const flush = () => {
      let lastVisible = -1
      for (let pos = segment.length - 1; pos >= 0; pos -= 1) {
        const index = segment[pos]
        const event = events[index]
        if (hasVisibleText(event)) {
          lastVisible = index
          break
        }
      }
      for (const index of segment) {
        if (index === lastVisible) continue
        const event = events[index]
        if (event.data?.interrupted === true) continue
        if (!isOrchestratorAssistant(event)) continue
        if (!hasVisibleText(event)) continue
        drops.add(index)
      }
      segment = []
    }
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]
      if (event === null) continue
      if (event.type === 'turn/start' || event.type === 'turn/end') {
        flush()
        continue
      }
      if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
        flush()
        continue
      }
      segment.push(index)
    }
    flush()
    return drops
  }

  function pruneAssistantSource(source) {
    if (!isRecord(source)) return { provider: '', model: '' }
    return {
      ...(typeof source.kind === 'string' ? { kind: source.kind } : {}),
      provider: typeof source.provider === 'string' ? truncateText(source.provider, 80) : '',
      model: typeof source.model === 'string' ? truncateText(source.model, 80) : '',
    }
  }

  function pruneAssistantMessage(event, options) {
    const keepReasoning = options.keepReasoning === true
    const keepEmpty = options.keepEmpty === true
    const keepMessageId = options.keepMessageId !== false
    const data = event.data ?? {}
    const message = data.message ?? {}
    const originalContent = Array.isArray(message.content) ? message.content : []
    const content = []
    for (const block of originalContent) {
      if (!isRecord(block)) continue
      if (block.type === 'tool-call') continue
      if (block.type === 'reasoning') {
        if (!keepReasoning || typeof block.text !== 'string') continue
        const preview = previewLine(block.text, REASONING_PREVIEW_MAX)
        if (preview !== '') content.push({ ...block, text: preview })
        continue
      }
      if (block.type === 'text' && typeof block.text === 'string') {
        content.push(block)
        continue
      }
      content.push(pruneBlock(block))
    }
    if (content.length === 0 && !keepEmpty && data.interrupted !== true) return null
    const nextMessage = { ...message, content, source: pruneAssistantSource(message.source) }
    if (!keepMessageId) delete nextMessage.id
    const nextData = { ...data, message: nextMessage, stream: [] }
    delete nextData.usage
    return cloneEnvelope(event, nextData)
  }

  function pruneSourceForContext(source) {
    if (!isRecord(source)) return source
    const kind = typeof source.kind === 'string' ? source.kind : ''
    const out = {}
    if (kind !== '') out.kind = kind
    if (kind === 'user' || kind === 'retry') {
      if (typeof source.rpcId === 'string') out.rpcId = source.rpcId
      if (typeof source.clientTimeZone === 'string') out.clientTimeZone = source.clientTimeZone
    } else if (kind === 'session-reference' && Array.isArray(source.references)) {
      out.references = source.references.slice(0, 3).map(reference => (
        isRecord(reference) && typeof reference.label === 'string'
          ? { label: truncateText(reference.label, 80) }
          : {}
      ))
    } else if (kind === 'agent-instructions' && Array.isArray(source.changes)) {
      out.changes = source.changes.slice(0, 3).map(change => (
        isRecord(change) && typeof change.path === 'string'
          ? { path: truncateText(change.path, 100) }
          : {}
      ))
    } else if (kind === 'skill-invocation' && typeof source.name === 'string') {
      out.name = truncateText(source.name, 80)
    } else if (kind === 'compact-checkpoint' && typeof source.compactionId === 'string') {
      out.compactionId = source.compactionId
    }
    return out
  }

  function pruneUserMessage(event) {
    const data = event.data ?? {}
    const source = isRecord(data.source) ? data.source : {}
    const kind = typeof source.kind === 'string' ? source.kind : ''
    let content
    if (kind === 'user') {
      const blocks = Array.isArray(data.content) ? data.content : []
      const total = contentTextLength(blocks)
      if (total <= USER_TEXT_MAX) {
        content = blocks.map((block) => {
          if (!isRecord(block) || block.type === 'text' || block.type === 'image') return block
          return pruneBlock(block)
        })
      } else {
        content = pruneContentBlocks(blocks, USER_TEXT_MAX)
      }
    } else {
      const total = contentTextLength(Array.isArray(data.content) ? data.content : [])
      content = [{ type: 'text', text: labels.injectedContext(total, kind) }]
    }
    const nextData = {
      ...data,
      content,
      ...(isRecord(data.source) ? { source: pruneSourceForContext(data.source) } : {}),
    }
    return cloneEnvelope(event, nextData)
  }

  function pruneToolCall(event) {
    const data = event.data ?? {}
    const nextData = {
      turn: data.turn,
      step: data.step,
      callId: data.callId,
      name: data.name,
      arguments: compactArguments(String(data.name ?? ''), data.arguments),
    }
    return cloneEnvelope(event, nextData)
  }

  function isFailedResult(event) {
    if (event.type !== 'tool/result') return false
    const data = event.data ?? {}
    if (data.error !== undefined) return true
    return data.message?.isError === true
  }

  function resultCallId(event) {
    const message = event.data?.message
    const sourceCallId = message?.source?.callId
    const toolCallId = message?.toolCallId
    const value = sourceCallId ?? toolCallId
    return value === undefined || value === null ? '' : String(value)
  }

  function pruneToolResult(event, options = {}) {
    const failed = options.failed === true
    const live = options.live === true
    const data = event.data ?? {}
    const message = data.message ?? {}
    const maxChars = failed ? FAILED_RESULT_MAX : SUCCESS_RESULT_MAX
    const content = pruneContentBlocks(Array.isArray(message.content) ? message.content : [], maxChars)
    const source = {
      kind: 'tool',
      callId: resultCallId(event),
    }
    const callId = source.callId
    const nextMessage = {
      role: message.role ?? 'tool',
      ...(callId !== '' ? { toolCallId: callId } : {}),
      source,
      content,
      isError: message.isError === true,
    }
    const nextData = {
      turn: data.turn,
      message: nextMessage,
    }
    if (failed && data.error !== undefined) nextData.error = data.error
    if (!failed && (live || options.keepMeta === true)) {
      const meta = pruneMeta(data.meta)
      if (meta !== undefined) nextData.meta = meta
    }
    if (callId === '') {
      // Keep the original source if the call identity was malformed.
      nextMessage.source = pruneValue(message.source ?? {}, { maxString: 100, maxArray: 3, maxKeys: 5 })
    }
    return cloneEnvelope(event, nextData)
  }

  function headerSignature(header, reason, startsSeries) {
    const config = header?.config ?? {}
    const tools = Array.isArray(header?.tools) ? header.tools : []
    const names = tools.map(tool => isRecord(tool) ? String(tool.name ?? '') : '')
    return `${JSON.stringify(config)}::${names.join('|')}::${reason ?? ''}::${startsSeries === true}`
  }

  function pruneHeaderEvent(event) {
    const data = event.data ?? {}
    const header = isRecord(data.header) ? data.header : {}
    const originalTools = Array.isArray(header.tools) ? header.tools : undefined
    const tools = originalTools === undefined
      ? undefined
      : originalTools.filter(isRecord).map(tool => ({ name: String(tool.name ?? '') }))
    const nextHeader = {
      config: pruneValue(header.config ?? {}, { maxString: 120, maxArray: 10, maxKeys: 10, maxDepth: 2 }),
    }
    if (tools !== undefined && tools.length > 0) nextHeader.tools = tools
    if (isRecord(header.adapterDefaults) && Object.keys(header.adapterDefaults).length > 0) {
      nextHeader.adapterDefaults = header.adapterDefaults
    }
    const nextData = {
      ...data,
      header: nextHeader,
      reason: data.reason,
    }
    if (event.data?.startsSeries === true) nextData.startsSeries = true
    return {
      event: cloneEnvelope(event, nextData),
      signature: headerSignature(header, data.reason, data.startsSeries),
      startsSeries: data.startsSeries === true,
    }
  }

  function pruneCompactionSummary(event) {
    const data = event.data ?? {}
    const summary = pruneContentBlocks(Array.isArray(data.summary) ? data.summary : [], COMPACTION_PREVIEW_MAX)
    const nextData = {
      compactionId: data.compactionId,
      summary,
    }
    if (Array.isArray(data.shadowedSeqs)) nextData.shadowedSeqs = data.shadowedSeqs
    if (Number.isSafeInteger(data.shadowedTokenCount)) nextData.shadowedTokenCount = data.shadowedTokenCount
    return cloneEnvelope(event, nextData)
  }

  function pruneJobEvent(event) {
    const data = event.data ?? {}
    const nextData = {
      jobId: data.jobId,
      owner: data.owner,
      kind: data.kind,
      label: truncateText(String(data.label ?? ''), 160),
      startedAt: data.startedAt,
      toolCall: isRecord(data.toolCall) ? {
        callId: data.toolCall.callId,
        rootCallId: data.toolCall.rootCallId,
      } : undefined,
    }
    if (event.type === 'job/settled') {
      nextData.finishedAt = data.finishedAt
      nextData.status = data.status
      nextData.cause = data.cause
      nextData.producerReported = data.producerReported
      if (typeof data.detail === 'string') nextData.detail = truncateText(data.detail, 120)
    }
    return cloneEnvelope(event, nextData)
  }

  function pruneSystemMessage(event) {
    const data = event.data ?? {}
    const message = data.message ?? {}
    const content = pruneContentBlocks(Array.isArray(message.content) ? message.content : [], 300)
    const source = isRecord(message.source)
      ? (() => {
        const cloned = { ...message.source }
        delete cloned.sections
        return pruneValue(cloned, { maxString: 160, maxArray: 4, maxKeys: 10, maxDepth: 2 })
      })()
      : message.source
    const nextMessage = { ...message, content, ...(source === undefined ? {} : { source }) }
    return cloneEnvelope(event, { ...data, message: nextMessage })
  }

  function pruneGenericEvent(event) {
    if (event.type === 'system/message') return pruneSystemMessage(event)
    if (event.type === 'assistant/attempt') {
      const data = event.data ?? {}
      return cloneEnvelope(event, { ...data, stream: [] })
    }
    return cloneEnvelope(event, pruneValue(event.data ?? {}, {
      maxString: 300,
      maxArray: 5,
      maxKeys: 20,
      maxDepth: 4,
    }))
  }

  function compactLiveEvent(event) {
    switch (event.type) {
      case 'assistant/message':
        return pruneAssistantMessage(event, { keepReasoning: true, keepEmpty: true }) ?? event
      case 'user/message':
        return pruneUserMessage(event)
      case 'tool/call':
        return pruneToolCall(event)
      case 'tool/result':
        return pruneToolResult(event, { failed: isFailedResult(event), live: true })
      case 'request/header':
        return pruneHeaderEvent(event).event
      case 'compaction/summary':
        return pruneCompactionSummary(event)
      case 'job/registered':
      case 'job/settled':
        return pruneJobEvent(event)
      default:
        return pruneGenericEvent(event)
    }
  }

  const TRANSPARENT_KEEP_TYPES = new Set([
    'turn/start',
    'turn/end',
    'step/start',
    'step/end',
    'request/header',
    'request/context',
    'compaction/prune',
    'session',
    'session/title',
    'session/title-llm-request',
    'session/end-seed',
    'permission/preset',
    'sandbox/mode',
    'approval/policy',
    'model/selection',
    'workspace/changes',
    'agent/inbox/spliced',
  ])

  function buildSummary(items) {
    const toolCounts = new Map()
    const steps = new Set()
    let callCount = 0
    let resultCount = 0
    for (const item of items) {
      const event = item.event
      const data = event.data ?? {}
      if (typeof data.step === 'number' && Number.isSafeInteger(data.step)) steps.add(data.step)
      if (event.type === 'tool/call') {
        callCount += 1
        const name = String(data.name ?? 'unknown')
        toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1)
      } else if (event.type === 'tool/result') {
        resultCount += 1
      }
    }
    const count = callCount > 0 ? callCount : resultCount
    const stepPart = steps.size > 0 ? labels.steps(steps.size) : ''
    const toolParts = [...toolCounts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, 8)
      .map(([name, n]) => `${truncateText(name, 20)}×${n}`)
    const toolsPart = toolParts.length > 0 ? `: ${toolParts.join(',')}` : ''
    const summary = `${labels.toolCalls(count)}${stepPart}${toolsPart}`
    return { summary: truncateText(summary, 200), callCount: count, stepCount: steps.size }
  }

  function makeSyntheticRunEvents(firstEvent, lastEvent, items) {
    const { summary, callCount, stepCount } = buildSummary(items)
    const firstSeq = firstEvent.seq
    const lastSeq = lastEvent.seq
    const firstTurn = Number.isSafeInteger(firstEvent.data?.turn) ? firstEvent.data.turn : 0
    const firstStep = Number.isSafeInteger(firstEvent.data?.step) ? firstEvent.data.step : 0
    const callId = `c${firstSeq}-${lastSeq}`
    const args = JSON.stringify({
      description: summary,
      fromSeq: firstSeq,
      toSeq: lastSeq,
    })
    const callEvent = {
      type: 'tool/call',
      seq: firstSeq,
      time: firstEvent.time,
      data: {
        turn: firstTurn,
        step: firstStep,
        callId,
        name: SYNTHETIC_TOOL_NAME,
        arguments: args,
      },
    }
    const resultEvent = {
      type: 'tool/result',
      seq: lastSeq,
      time: lastEvent.time,
      surfaceOp: 'append',
      data: {
        turn: firstTurn,
        message: {
          role: 'tool',
          toolCallId: callId,
          source: { kind: 'tool', callId },
          content: [],
          isError: false,
        },
      },
    }
    return [callEvent, resultEvent]
  }

  function pruneIndividualEvent(event) {
    if (event.type === 'tool/call') return pruneToolCall(event)
    if (event.type === 'tool/result') return pruneToolResult(event, { failed: isFailedResult(event), keepMeta: false })
    return pruneGenericEvent(event)
  }

  /**
   * Compact one snapshot/page records window.
   * @param {readonly unknown[]} records wire records ({type:'event', event}).
   * @param {{keepLatestReasoning?: boolean}} options snapshot keeps latest reasoning; older pages omit it.
   * @returns {unknown[]} compacted wire records.
   */
  function compactRecords(records, options = {}) {
    if (!Array.isArray(records)) return records
    const keepLatestReasoning = options.keepLatestReasoning === true

    const events = records.map(entry => (
      isRecord(entry) && entry.type === 'event' && isRecord(entry.event) ? entry.event : null
    ))

    const completedCallIds = new Set()
    const failedCallIds = new Set()
    for (const event of events) {
      if (event === null || event.type !== 'tool/result') continue
      const callId = resultCallId(event)
      if (callId !== '') {
        completedCallIds.add(callId)
        if (isFailedResult(event)) failedCallIds.add(callId)
      }
    }
    const activeCallIds = new Set()
    for (const event of events) {
      if (event === null || event.type !== 'tool/call') continue
      const callId = String(event.data?.callId ?? '')
      if (callId !== '' && !completedCallIds.has(callId)) activeCallIds.add(callId)
    }

    const narrationDrops = findNarrationDrops(events)

    let latestReasoningIndex = -1
    if (keepLatestReasoning) {
      events.forEach((event, index) => {
        if (event !== null && !narrationDrops.has(index) && hasReasoning(event)) latestReasoningIndex = index
      })
    }
    let lastAssistantIndex = -1
    events.forEach((event, index) => {
      if (event !== null && !narrationDrops.has(index) && event.type === 'assistant/message') lastAssistantIndex = index
    })

    const seenHeaderSignatures = new Set()
    const processed = records.map((entry, index) => {
      if (!isRecord(entry) || entry.type !== 'event' || !isRecord(entry.event) || events[index] === null) {
        return { kind: 'transparent-keep', entry }
      }
      const event = entry.event

      if (event.type === 'assistant/message') {
        if (narrationDrops.has(index)) return { kind: 'transparent-drop' }
        const pruned = pruneAssistantMessage(event, {
          keepReasoning: keepLatestReasoning && index === latestReasoningIndex,
          keepMessageId: index === lastAssistantIndex,
        })
        if (pruned === null) return { kind: 'transparent-drop' }
        return { kind: 'boundary-keep', entry, event: pruned }
      }

      if (event.type === 'user/message') {
        const kind = event.data?.source?.kind
        if (kind === 'runtime-context' || kind === 'time-context' || kind === 'skill-catalog') {
          return { kind: 'transparent-drop' }
        }
        return { kind: 'boundary-keep', entry, event: pruneUserMessage(event) }
      }

      if (event.type === 'tool/call') {
        const callId = String(event.data?.callId ?? '')
        if (failedCallIds.has(callId) || activeCallIds.has(callId)) {
          return { kind: 'boundary-keep', entry, event: pruneToolCall(event) }
        }
        return { kind: 'foldable', entry, event }
      }

      if (event.type === 'tool/result') {
        const callId = resultCallId(event)
        const failed = failedCallIds.has(callId) || isFailedResult(event)
        if (failed) {
          return {
            kind: 'boundary-keep',
            entry,
            event: pruneToolResult(event, { failed: true }),
          }
        }
        return { kind: 'foldable', entry, event }
      }

      if (event.type === 'job/registered' || event.type === 'job/settled' || event.type === 'compaction/prune') {
        return { kind: 'transparent-drop' }
      }

      if (event.type === 'request/header') {
        const pruned = pruneHeaderEvent(event)
        const keep = pruned.startsSeries || !seenHeaderSignatures.has(pruned.signature)
        seenHeaderSignatures.add(pruned.signature)
        return keep
          ? { kind: 'transparent-keep', entry, event: pruned.event }
          : { kind: 'transparent-drop' }
      }

      if (event.type === 'compaction/start' || event.type === 'compaction/summary' || event.type === 'compaction/end') {
        const pruned = event.type === 'compaction/summary' ? pruneCompactionSummary(event) : pruneGenericEvent(event)
        return { kind: 'boundary-keep', entry, event: pruned }
      }

      if (TRANSPARENT_KEEP_TYPES.has(event.type)) {
        return { kind: 'transparent-keep', entry, event: pruneGenericEvent(event) }
      }

      return { kind: 'boundary-keep', entry, event: pruneGenericEvent(event) }
    })

    // Collect contiguous foldable runs; transparent entries do not split a run.
    const runs = []
    let currentRun = null
    for (let index = 0; index < processed.length; index += 1) {
      const item = processed[index]
      if (item.kind === 'foldable') {
        if (currentRun === null) currentRun = { items: [] }
        currentRun.items.push({ index, event: item.event })
        continue
      }
      if (item.kind === 'transparent-keep' || item.kind === 'transparent-drop') continue
      if (currentRun !== null) {
        runs.push(currentRun)
        currentRun = null
      }
    }
    if (currentRun !== null) runs.push(currentRun)

    const replacementByIndex = new Map()
    for (const run of runs) {
      const callCount = run.items.filter(item => item.event.type === 'tool/call').length
      if (callCount < 2) {
        for (const item of run.items) {
          replacementByIndex.set(item.index, pruneIndividualEvent(item.event))
        }
        continue
      }
      const first = run.items[0].event
      const last = run.items[run.items.length - 1].event
      const [callEvent, resultEvent] = makeSyntheticRunEvents(first, last, run.items)
      replacementByIndex.set(run.items[0].index, callEvent)
      replacementByIndex.set(run.items[run.items.length - 1].index, resultEvent)
    }

    // Keep step boundaries only for steps that anchor a visible node, a kept header, or a synthetic tool summary.
    const stepPairs = []
    const openSteps = new Map()
    for (let index = 0; index < processed.length; index += 1) {
      const item = processed[index]
      if (item.kind !== 'transparent-keep' || item.event === undefined) continue
      const event = item.event
      if (event.type === 'step/start') {
        const key = `${event.data?.turn}:${event.data?.step}`
        openSteps.set(key, { key, startIndex: index })
      } else if (event.type === 'step/end') {
        const key = `${event.data?.turn}:${event.data?.step}`
        const open = openSteps.get(key)
        if (open !== undefined) {
          stepPairs.push({ key, startIndex: open.startIndex, endIndex: index })
          openSteps.delete(key)
        }
      }
    }
    for (const open of openSteps.values()) {
      stepPairs.push({ key: open.key, startIndex: open.startIndex, endIndex: processed.length - 1, unclosed: true })
    }
    const dropStepIndexes = new Set()
    for (const pair of stepPairs) {
      let keep = false
      for (let index = pair.startIndex; index <= pair.endIndex; index += 1) {
        const item = processed[index]
        if (item.kind === 'boundary-keep') {
          keep = true
          break
        }
        if (item.kind === 'transparent-keep' && item.event?.type === 'request/header') {
          keep = true
          break
        }
        if (replacementByIndex.has(index) && replacementByIndex.get(index)?.type === 'tool/call') {
          keep = true
          break
        }
      }
      if (!keep) {
        dropStepIndexes.add(pair.startIndex)
        if (!pair.unclosed) dropStepIndexes.add(pair.endIndex)
      }
    }

    // The client journal requires strictly contiguous seq entries per page. Emit one
    // tiny inert record for every omitted seq instead of dropping the slot.
    const out = []
    for (let index = 0; index < processed.length; index += 1) {
      const item = processed[index]
      if (item.kind === 'transparent-keep' && item.event === undefined) {
        out.push(item.entry)
        continue
      }
      const originalEvent = events[index]
      if (item.kind === 'transparent-drop' || dropStepIndexes.has(index)) {
        out.push({
          ...item.entry,
          type: 'event',
          event: { type: 'x', seq: originalEvent.seq, time: 0, data: {}, ignorable: true },
        })
        continue
      }
      if (item.kind === 'foldable') {
        const replacement = replacementByIndex.get(index)
        if (replacement !== undefined) {
          out.push({ ...item.entry, type: 'event', event: replacement })
        } else {
          out.push({
            ...item.entry,
            type: 'event',
            event: { type: 'x', seq: originalEvent.seq, time: 0, data: {}, ignorable: true },
          })
        }
        continue
      }
      out.push({ ...item.entry, type: 'event', event: item.event })
    }
    return out
  }

  // ---------------------------------------------------------------------------
  // Minimal ("chatSlim: 'minimal'") mode used by mobile clients.
  // Completed turns keep only human messages + the final reply + turn metadata.
  // An open turn keeps human messages + visible assistant text, and collapses
  // reasoning/tool work into a tiny `chat-slim/status` marker.
  // ---------------------------------------------------------------------------

  const MINIMAL_CONTROL_KEEP = new Set([
    'turn/start',
    'turn/end',
    'session',
    'session/title',
    'model/selection',
    'permission/preset',
    'sandbox/mode',
    'approval/policy',
    'approval/asked',
    'approval/decided',
    'llm/retry',
  ])

  function inertEvent(event) {
    return { type: 'x', seq: event.seq, time: 0, data: {}, ignorable: true }
  }

  function makeStatusEvent(seq, time, turn, status) {
    return {
      type: SLIM_STATUS_EVENT,
      seq,
      time,
      data: {
        ...(Number.isSafeInteger(turn) ? { turn } : {}),
        status,
        text: status === 'tool' ? labels.callingTool : labels.thinking,
      },
    }
  }

  function hasToolCalls(event) {
    if (event.type !== 'assistant/message') return false
    const message = event.data?.message
    if (!isRecord(message)) return false
    if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) return true
    const content = message.content
    return Array.isArray(content) && content.some(block => isRecord(block) && block.type === 'tool-call')
  }

  function keepUserMessageFull(event) {
    const data = event.data ?? {}
    const blocks = Array.isArray(data.content) ? data.content : []
    const content = blocks.map((block) => {
      if (!isRecord(block) || block.type === 'text' || block.type === 'image') return block
      return pruneBlock(block)
    })
    const nextData = {
      ...data,
      content,
      ...(isRecord(data.source) ? { source: pruneSourceForContext(data.source) } : {}),
    }
    return cloneEnvelope(event, nextData)
  }

  function minimalAssistantMessage(event) {
    const data = event.data ?? {}
    const message = data.message ?? {}
    const originalContent = Array.isArray(message.content) ? message.content : []
    const content = []
    for (const block of originalContent) {
      if (!isRecord(block)) continue
      if (block.type === 'text') {
        if (typeof block.text === 'string') content.push(block)
        continue
      }
      if (block.type === 'image') content.push(block)
    }
    if (content.length === 0 && data.interrupted !== true) return null
    const nextMessage = { ...message, content, source: pruneAssistantSource(message.source) }
    delete nextMessage.toolCalls
    delete nextMessage.reasoning
    const nextData = { ...data, message: nextMessage, stream: [] }
    delete nextData.usage
    delete nextData.toolCalls
    return cloneEnvelope(event, nextData)
  }

  function compactMinimalStreamChunk(chunk) {
    if (!isRecord(chunk)) return chunk
    switch (chunk.type) {
      case 'text-delta':
        return chunk
      case 'reasoning-delta':
        return { ...chunk, text: '' }
      case 'tool-call-delta':
        return { type: 'slim/noop', index: chunk.index }
      case 'block-start':
        return chunk.blockType === 'text' || chunk.blockType === 'image'
          ? chunk
          : { type: 'slim/noop', index: chunk.index }
      case 'block-end': {
        const block = chunk.block
        if (isRecord(block) && (block.type === 'text' || block.type === 'image')) return chunk
        return { type: 'slim/noop', index: chunk.index }
      }
      case 'usage':
        return { type: 'slim/noop', index: chunk.index }
      default:
        return chunk
    }
  }

  function compactMinimalStreamFrame(frame) {
    if (!isRecord(frame)) return frame
    if (frame.type !== 'chunk' || !isRecord(frame.chunk)) return frame
    return { ...frame, chunk: compactMinimalStreamChunk(frame.chunk) }
  }

  function compactMinimalAssistantStreamBaseline(baseline) {
    if (!isRecord(baseline) || !isRecord(baseline.activeAttempt)) return baseline
    const attempt = baseline.activeAttempt
    if (!Array.isArray(attempt.stream)) return baseline
    return {
      ...baseline,
      activeAttempt: {
        ...attempt,
        stream: attempt.stream.map(chunk => compactMinimalStreamChunk(chunk)),
      },
    }
  }

  /**
   * Aggressive wire form: for each completed turn keep only human messages,
   * the last visible assistant reply, turn boundaries and tiny control events.
   * For an open turn keep human messages + visible assistant text and collapse
   * reasoning/tool work into one status marker. Omitted events are dropped
   * (sparse seqs), with one inert boundary marker only for an otherwise empty
   * page so pagination can still advance.
   */
  function compactMinimalRecords(records) {
    if (!Array.isArray(records)) return records
    const events = records.map(entry => (
      isRecord(entry) && entry.type === 'event' && isRecord(entry.event) ? entry.event : null
    ))
    const turnOf = new Array(events.length).fill(null)
    const turnIndices = new Map()
    const turnHasEnd = new Set()
    let currentTurn = null
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]
      if (event === null) continue
      const data = event.data ?? {}
      if (Number.isSafeInteger(data.turn)) currentTurn = data.turn
      let turn = Number.isSafeInteger(data.turn) ? data.turn : null
      if (turn === null && event.type === 'user/message' && data.source?.kind === 'user') turn = currentTurn
      if (turn === null) continue
      turnOf[index] = turn
      if (!turnIndices.has(turn)) turnIndices.set(turn, [])
      turnIndices.get(turn).push(index)
      if (event.type === 'turn/end') turnHasEnd.add(turn)
    }

    const finalAssistantIndex = new Map()
    const statusByTurn = new Map()
    for (const [turn, indices] of turnIndices.entries()) {
      if (turnHasEnd.has(turn)) {
        let finalIndex = -1
        for (const index of indices) {
          const event = events[index]
          if (event.type === 'assistant/message' && hasVisibleAssistantContent(event)) finalIndex = index
        }
        finalAssistantIndex.set(turn, finalIndex)
        continue
      }
      let lastHumanUser = -1
      let lastProcessIndex = -1
      let lastProcessIsTool = false
      const openCalls = new Set()
      for (const index of indices) {
        const event = events[index]
        if (MINIMAL_CONTROL_KEEP.has(event.type)) continue
        if (event.type === 'user/message') {
          if (event.data?.source?.kind === 'user') lastHumanUser = index
          continue
        }
        if (event.type === 'assistant/message' && hasVisibleAssistantContent(event)) continue
        lastProcessIndex = index
        lastProcessIsTool = event.type === 'tool/call'
          || (event.type === 'assistant/message' && hasToolCalls(event))
        if (event.type === 'tool/call') {
          const callId = String(event.data?.callId ?? '')
          if (callId !== '') openCalls.add(callId)
        } else if (event.type === 'tool/result') {
          const callId = resultCallId(event)
          if (callId !== '') openCalls.delete(callId)
        }
      }
      if (lastProcessIndex >= 0 && lastProcessIndex > lastHumanUser) {
        const status = openCalls.size > 0 || lastProcessIsTool ? 'tool' : 'thinking'
        statusByTurn.set(turn, { index: lastProcessIndex, status })
      }
    }

    const out = []
    for (let index = 0; index < records.length; index += 1) {
      const entry = records[index]
      const event = events[index]
      if (!isRecord(entry) || entry.type !== 'event' || !isRecord(entry.event) || event === null) {
        out.push(entry)
        continue
      }
      const data = event.data ?? {}
      const turn = turnOf[index]
      let nextEvent = null
      if (MINIMAL_CONTROL_KEEP.has(event.type)) {
        nextEvent = pruneGenericEvent(event)
      } else if (event.type === 'user/message' && data.source?.kind === 'user') {
        nextEvent = keepUserMessageFull(event)
      } else if (event.type === 'user/message') {
        nextEvent = null
      } else if (turn !== null && turnHasEnd.has(turn)) {
        if (finalAssistantIndex.get(turn) === index && event.type === 'assistant/message') {
          nextEvent = minimalAssistantMessage(event)
        }
      } else if (turn !== null) {
        const statusInfo = statusByTurn.get(turn)
        if (statusInfo !== undefined && statusInfo.index === index) {
          nextEvent = makeStatusEvent(event.seq, event.time, turn, statusInfo.status)
        } else if (event.type === 'assistant/message' && hasVisibleAssistantContent(event)) {
          nextEvent = minimalAssistantMessage(event)
        }
      }
      if (nextEvent === null) continue
      out.push({
        ...entry,
        type: 'event',
        event: nextEvent,
      })
    }
    if (out.length === 0) {
      const index = events.findIndex(event => event !== null)
      if (index >= 0) {
        out.push({
          ...records[index],
          type: 'event',
          event: inertEvent(events[index]),
        })
      }
    }
    return out
  }

  /**
   * Aggressive live transform. `state` is per follow stream and coalesces
   * repeated tool/thinking activity into status transitions.
   */
  function compactMinimalLiveEvent(event, state = {}) {
    if (!isRecord(event)) return event
    const data = event.data ?? {}
    const turn = Number.isSafeInteger(data.turn) ? data.turn : null
    const statusEvent = (status) => {
      if (state.status === status) return null
      state.status = status
      return makeStatusEvent(event.seq, event.time, turn, status)
    }
    switch (event.type) {
      case 'turn/start':
        state.status = null
        return pruneGenericEvent(event)
      case 'turn/end':
        state.status = null
        return pruneGenericEvent(event)
      case 'user/message':
        if (data.source?.kind === 'user') {
          state.status = null
          return keepUserMessageFull(event)
        }
        return null
      case 'step/start':
        return statusEvent('thinking')
      case 'tool/call':
      case 'tool/result':
        return statusEvent('tool')
      case 'assistant/message': {
        if (data.interrupted === true && !hasVisibleAssistantContent(event)) {
          state.status = null
          return minimalAssistantMessage(event)
        }
        if (hasVisibleAssistantContent(event)) {
          state.status = null
          return minimalAssistantMessage(event)
        }
        if (hasToolCalls(event)) return statusEvent('tool')
        if (hasReasoning(event)) return statusEvent('thinking')
        return null
      }
      case 'approval/asked':
      case 'approval/decided':
      case 'approval/policy':
      case 'permission/preset':
      case 'sandbox/mode':
      case 'model/selection':
      case 'session/title':
      case 'session':
      case 'llm/retry':
        return pruneGenericEvent(event)
      default:
        return null
    }
  }

  return {
    compactLiveEvent,
    compactRecords,
    compactMinimalLiveEvent,
    compactMinimalRecords,
    compactMinimalStreamFrame,
    compactMinimalAssistantStreamBaseline,
    compactArguments,
    pruneHeaderEvent,
    pruneUserMessage,
    pruneAssistantMessage,
    pruneToolCall,
    pruneToolResult,
    pruneCompactionSummary,
    pruneGenericEvent,
    isFailedResult,
    resultCallId,
    SYNTHETIC_TOOL_NAME,
  }
}

const defaultTransform = createTransform()

export const {
  compactLiveEvent,
  compactRecords,
  compactMinimalLiveEvent,
  compactMinimalRecords,
  compactMinimalStreamFrame,
  compactMinimalAssistantStreamBaseline,
  compactArguments,
  pruneHeaderEvent,
  pruneUserMessage,
  pruneAssistantMessage,
  pruneToolCall,
  pruneToolResult,
  pruneCompactionSummary,
  pruneGenericEvent,
  isFailedResult,
  resultCallId,
} = defaultTransform

export const SYNTHETIC_TOOL_NAME = defaultTransform.SYNTHETIC_TOOL_NAME
