export interface SSEEvent {
  event?: string
  data: string
}

/**
 * Parses a text/event-stream body into discrete events.
 * Handles \n, \r\n, multi-line `data:` fields and comment lines.
 */
export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const EVENT_END = /\r?\n\r?\n/
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let match: RegExpExecArray | null
      while ((match = EVENT_END.exec(buffer)) !== null) {
        const raw = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        const ev = parseEvent(raw)
        if (ev) yield ev
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      const ev = parseEvent(buffer)
      if (ev) yield ev
    }
  } finally {
    reader.releaseLock()
  }
}

function parseEvent(raw: string): SSEEvent | null {
  let event: string | undefined
  const data: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    const i = line.indexOf(':')
    const field = i === -1 ? line : line.slice(0, i)
    let value = i === -1 ? '' : line.slice(i + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  if (data.length === 0 && event === undefined) return null
  return { event, data: data.join('\n') }
}
