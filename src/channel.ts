// src/channel.ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { Source, SourceMessage, OnMessage } from './types'

export const buildMeta = (sourceName: string, msg: SourceMessage): Record<string, string> => {
  const meta: Record<string, string> = { ...msg.meta, source: sourceName }
  if (msg.replyId !== undefined) {
    meta.reply_id = msg.replyId
  }
  return meta
}

interface ToolResult {
  [key: string]: unknown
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

const INSTRUCTIONS = [
  'Messages from external sources arrive as <channel source="..." reply_id="..."> tags.',
  'The source attribute identifies the origin. Your transcript output does NOT reach',
  'the sender — only the reply tool does. To respond, call the reply tool with the',
  'source name, reply_id (if present), and your text. Some sources are one-way and',
  'cannot receive replies — the tool will tell you if so.',
].join('\n')

const REPLY_TOOL = {
  name: 'reply',
  description: 'Send a message back through a source channel',
  inputSchema: {
    type: 'object' as const,
    properties: {
      source: { type: 'string' as const, description: 'Source name to reply through' },
      reply_id: { type: 'string' as const, description: 'The reply_id from the inbound message' },
      text: { type: 'string' as const, description: 'The message to send' },
    },
    required: ['source', 'text'],
  },
}

export const createChannel = (sources: Source[]) => {
  const sourceMap = new Map(sources.map(s => [s.name, s]))
  let mcp: Server | null = null
  let stopped = false

  const shutdown = async () => {
    if (stopped) return
    stopped = true
    await stopSources(sources)
    await mcp?.close()
    process.exit(0)
  }

  const start = async () => {
    mcp = new Server(
      { name: 'telemost', version: '0.1.0' },
      {
        capabilities: {
          experimental: { 'claude/channel': {} },
          tools: {},
        },
        instructions: INSTRUCTIONS,
      },
    )

    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [REPLY_TOOL],
    }))

    mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
      if (req.params.name !== 'reply') {
        throw new Error(`Unknown tool: ${req.params.name}`)
      }
      const args = req.params.arguments as Record<string, unknown>
      const sourceName = args.source as string
      const replyId = (args.reply_id as string) ?? ''
      const text = args.text as string
      return routeReply(sourceMap, sourceName, replyId, text)
    })

    await mcp.connect(new StdioServerTransport())

    await startSources(sources, (source) => async (msg) => {
      const meta = buildMeta(source.name, msg)
      await mcp!.notification({
        method: 'notifications/claude/channel' as any,
        params: { content: msg.content, meta },
      })
    })

    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  }

  const stop = async () => {
    await shutdown()
  }

  return { start, stop }
}
