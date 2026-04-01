// src/channel.ts
import type { Source, SourceMessage, OnMessage } from './types'

export const buildMeta = (sourceName: string, msg: SourceMessage): Record<string, string> => {
  const meta: Record<string, string> = { ...msg.meta, source: sourceName }
  if (msg.replyId !== undefined) {
    meta.reply_id = msg.replyId
  }
  return meta
}

interface ToolResult {
  isError?: boolean
  content: Array<{ type: 'text'; text: string }>
}

export const routeReply = async (
  sources: Map<string, Source>,
  sourceName: string,
  replyId: string,
  text: string,
): Promise<ToolResult> => {
  const source = sources.get(sourceName)
  if (!source) {
    return { isError: true, content: [{ type: 'text', text: `Unknown source: '${sourceName}'` }] }
  }
  if (!source.reply) {
    return { isError: true, content: [{ type: 'text', text: `Source '${sourceName}' is one-way and cannot receive replies` }] }
  }
  try {
    await source.reply(replyId, text)
    return { content: [{ type: 'text', text: 'sent' }] }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { isError: true, content: [{ type: 'text', text: message }] }
  }
}

export const startSources = async (
  sources: Source[],
  makeCallback: (source: Source) => OnMessage,
): Promise<void> => {
  const started: Source[] = []
  for (const source of sources) {
    try {
      await source.start(makeCallback(source))
      started.push(source)
    } catch (err) {
      await stopSources(started)
      throw err
    }
  }
}

export const stopSources = async (sources: Source[]): Promise<void> => {
  await Promise.allSettled(sources.map(s => s.stop()))
}
