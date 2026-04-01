# Telemost Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a modular MCP channel server that multiplexes pluggable message sources into a Claude Code session, starting with a TCP terminal source.

**Architecture:** Functional factories with closure-based state. A channel core creates the MCP server and wires sources via callbacks. Each source is a plain object conforming to the `Source` interface. Reply routing uses a name-indexed map. Pure helper functions (`buildMeta`, `routeReply`) are extracted for testability.

**Tech Stack:** Bun runtime, TypeScript, `@modelcontextprotocol/sdk`, `bun:test`

**Spec:** `docs/superpowers/specs/2026-04-01-telemost-design.md`

---

### Task 1: Project Scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`

- [ ] **Step 1: Install Bun**

```bash
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc
```

Verify: `bun --version` should print `1.x.x`.

- [ ] **Step 2: Initialize the project**

```bash
cd ~/repos/telemost
bun init -y
```

- [ ] **Step 3: Replace `package.json`**

Replace the generated `package.json` with:

```json
{
  "name": "telemost",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "start": "bun run src/index.ts",
    "test": "bun test"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.29.0"
  }
}
```

- [ ] **Step 4: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["bun-types"]
  },
  "include": ["src"]
}
```

- [ ] **Step 5: Install dependencies**

```bash
cd ~/repos/telemost
bun install
```

Expected: `node_modules/` created, `bun.lockb` generated.

- [ ] **Step 6: Create source directories**

```bash
mkdir -p src/sources
```

- [ ] **Step 7: Commit**

```bash
cd ~/repos/telemost
git add package.json tsconfig.json bun.lockb src/
echo "node_modules/" > .gitignore
git add .gitignore
git commit -m "feat: project scaffolding with bun and mcp sdk"
```

---

### Task 2: Core Types

**Files:**
- Create: `src/types.ts`

- [ ] **Step 1: Write the type definitions**

```typescript
// src/types.ts

export interface SourceMessage {
  content: string
  meta?: Record<string, string>
  replyId?: string
}

export interface OnMessage {
  (msg: SourceMessage): Promise<void>
}

export interface Source {
  name: string
  start: (onMessage: OnMessage) => Promise<void>
  stop: () => Promise<void>
  reply?: (replyId: string, text: string) => Promise<void>
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd ~/repos/telemost
bunx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
cd ~/repos/telemost
git add src/types.ts
git commit -m "feat: add core Source, SourceMessage, OnMessage interfaces"
```

---

### Task 3: Terminal Source — Connection and Message Handling

**Files:**
- Create: `src/sources/terminal.ts`
- Create: `src/sources/terminal.test.ts`

- [ ] **Step 1: Write the failing test — prompt on connect**

```typescript
// src/sources/terminal.test.ts
import { describe, test, expect, afterEach } from 'bun:test'
import { createTerminalSource } from './terminal'
import type { Source } from '../types'

let source: Source | null = null

afterEach(async () => {
  if (source) {
    await source.stop()
    source = null
  }
})

const connect = (port: number): Promise<{ socket: ReturnType<typeof Bun.connect> extends Promise<infer T> ? T : never; received: string[] }> => {
  const received: string[] = []
  return new Promise((resolve) => {
    const socketPromise = Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        open(socket) {
          resolve({ socket, received })
        },
        data(_socket, data) {
          received.push(Buffer.from(data).toString())
        },
        close() {},
        error() {},
      },
    })
  })
}

const wait = (ms = 50) => new Promise(r => setTimeout(r, ms))

describe('createTerminalSource', () => {
  test('sends prompt on connect', async () => {
    source = createTerminalSource(14001)
    await source.start(async () => {})

    const { received } = await connect(14001)
    await wait()

    expect(received.join('')).toBe('>>> ')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd ~/repos/telemost
bun test src/sources/terminal.test.ts
```

Expected: FAIL — `createTerminalSource` does not exist yet.

- [ ] **Step 3: Write the failing test — single line message**

Add to the `describe` block in `src/sources/terminal.test.ts`:

```typescript
  test('calls onMessage with content and replyId for a single line', async () => {
    const messages: Array<{ content: string; replyId?: string }> = []
    source = createTerminalSource(14002)
    await source.start(async (msg) => {
      messages.push({ content: msg.content, replyId: msg.replyId })
    })

    const { socket } = await connect(14002)
    await wait()

    socket.write('hello world\n')
    await wait()

    expect(messages).toHaveLength(1)
    expect(messages[0].content).toBe('hello world')
    expect(messages[0].replyId).toBe('1')

    socket.end()
  })
```

- [ ] **Step 4: Write the failing test — backslash continuation**

Add to the `describe` block:

```typescript
  test('supports backslash line continuation', async () => {
    const messages: Array<{ content: string }> = []
    source = createTerminalSource(14003)
    await source.start(async (msg) => {
      messages.push({ content: msg.content })
    })

    const { socket, received } = await connect(14003)
    await wait()

    socket.write('first line\\\n')
    await wait()

    // Should show continuation prompt, no message yet
    expect(received.join('')).toContain('... ')
    expect(messages).toHaveLength(0)

    socket.write('second line\n')
    await wait()

    expect(messages).toHaveLength(1)
    expect(messages[0].content).toBe('first line\nsecond line')

    socket.end()
  })
```

- [ ] **Step 5: Write the failing test — monotonic replyId**

Add to the `describe` block:

```typescript
  test('increments replyId monotonically', async () => {
    const ids: string[] = []
    source = createTerminalSource(14004)
    await source.start(async (msg) => {
      ids.push(msg.replyId ?? '')
    })

    const { socket } = await connect(14004)
    await wait()

    socket.write('msg1\n')
    await wait()
    socket.write('msg2\n')
    await wait()

    expect(ids).toEqual(['1', '2'])

    socket.end()
  })
```

- [ ] **Step 6: Implement the terminal source**

```typescript
// src/sources/terminal.ts
import type { Source, OnMessage } from '../types'

export const createTerminalSource = (port = 3333): Source => {
  let server: ReturnType<typeof Bun.listen> | null = null
  let activeSocket: { write: (data: string) => void; end: () => void } | null = null
  let onMessageCb: OnMessage | null = null
  let nextId = 1
  let lines: string[] = []
  let buffer = ''

  const write = (text: string) => {
    activeSocket?.write(text)
  }

  const prompt = () => write('>>> ')

  const processBuffer = () => {
    while (true) {
      const idx = buffer.indexOf('\n')
      if (idx === -1) break

      let line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)

      // Strip \r for Windows-style line endings
      if (line.endsWith('\r')) {
        line = line.slice(0, -1)
      }

      if (line.endsWith('\\')) {
        lines.push(line.slice(0, -1))
        write('... ')
      } else {
        lines.push(line)
        const content = lines.join('\n')
        lines = []

        if (content.trim()) {
          const replyId = String(nextId++)
          onMessageCb?.({ content, replyId })
        }
        prompt()
      }
    }
  }

  return {
    name: 'terminal',

    start: async (onMessage) => {
      onMessageCb = onMessage
      server = Bun.listen({
        hostname: '127.0.0.1',
        port,
        socket: {
          open(socket) {
            if (activeSocket) {
              (activeSocket as any).end()
            }
            activeSocket = socket
            lines = []
            buffer = ''
            prompt()
          },
          data(_socket, data) {
            buffer += Buffer.from(data).toString()
            processBuffer()
          },
          close(socket) {
            if (activeSocket === socket) {
              activeSocket = null
            }
          },
          error(_socket, _err) {},
        },
      })
    },

    stop: async () => {
      activeSocket?.end()
      activeSocket = null
      server?.stop()
      server = null
    },

    reply: async (replyId: string, text: string) => {
      if (!activeSocket) {
        throw new Error('No active terminal connection')
      }
      write(`<<< ${text}\n`)
      prompt()
    },
  }
}
```

- [ ] **Step 7: Run the tests**

```bash
cd ~/repos/telemost
bun test src/sources/terminal.test.ts
```

Expected: all 4 tests PASS.

- [ ] **Step 8: Commit**

```bash
cd ~/repos/telemost
git add src/sources/terminal.ts src/sources/terminal.test.ts
git commit -m "feat: terminal source with TCP server, line continuation, monotonic ids"
```

---

### Task 4: Terminal Source — Reply, Reconnect, Edge Cases

**Files:**
- Modify: `src/sources/terminal.test.ts`

- [ ] **Step 1: Write the failing test — reply writes to socket**

Add to the `describe` block in `src/sources/terminal.test.ts`:

```typescript
  test('reply writes to socket with <<< prefix', async () => {
    source = createTerminalSource(14005)
    await source.start(async () => {})

    const { received } = await connect(14005)
    await wait()

    await source.reply!('1', 'hello back')
    await wait()

    const output = received.join('')
    expect(output).toContain('<<< hello back\n')
    // Should re-display prompt after reply
    expect(output).toEndWith('>>> ')
  })
```

- [ ] **Step 2: Write the failing test — reply with no connection throws**

```typescript
  test('reply throws when no active connection', async () => {
    source = createTerminalSource(14006)
    await source.start(async () => {})

    // No connection made
    expect(source.reply!('1', 'test')).rejects.toThrow('No active terminal connection')
  })
```

- [ ] **Step 3: Write the failing test — new connection replaces old**

```typescript
  test('new connection replaces the old one', async () => {
    const messages: string[] = []
    source = createTerminalSource(14007)
    await source.start(async (msg) => {
      messages.push(msg.content)
    })

    // First connection
    const first = await connect(14007)
    await wait()

    // Second connection replaces first
    const second = await connect(14007)
    await wait()

    // Send on second connection
    second.socket.write('from second\n')
    await wait()

    expect(messages).toEqual(['from second'])

    second.socket.end()
  })
```

- [ ] **Step 4: Write the failing test — replyId does not reset on reconnect**

```typescript
  test('replyId counter does not reset on reconnect', async () => {
    const ids: string[] = []
    source = createTerminalSource(14008)
    await source.start(async (msg) => {
      ids.push(msg.replyId ?? '')
    })

    // First connection — send a message
    const first = await connect(14008)
    await wait()
    first.socket.write('msg1\n')
    await wait()
    first.socket.end()
    await wait()

    // Second connection — send another message
    const second = await connect(14008)
    await wait()
    second.socket.write('msg2\n')
    await wait()

    // IDs should be monotonic across connections
    expect(ids).toEqual(['1', '2'])

    second.socket.end()
  })
```

- [ ] **Step 5: Write the failing test — empty lines are ignored**

```typescript
  test('empty lines are ignored', async () => {
    const messages: string[] = []
    source = createTerminalSource(14009)
    await source.start(async (msg) => {
      messages.push(msg.content)
    })

    const { socket } = await connect(14009)
    await wait()

    socket.write('\n')
    await wait()
    socket.write('   \n')
    await wait()
    socket.write('actual message\n')
    await wait()

    expect(messages).toEqual(['actual message'])

    socket.end()
  })
```

- [ ] **Step 6: Run all tests to verify they fail or pass**

```bash
cd ~/repos/telemost
bun test src/sources/terminal.test.ts
```

Expected: all tests PASS (the implementation from Task 3 already handles these cases). If any fail, fix the terminal source implementation.

- [ ] **Step 7: Commit**

```bash
cd ~/repos/telemost
git add src/sources/terminal.test.ts
git commit -m "test: terminal source reply, reconnect, edge cases"
```

---

### Task 5: Channel Core — Pure Helpers

**Files:**
- Create: `src/channel.ts`
- Create: `src/channel.test.ts`

These are the extracted pure functions that do meta injection and reply routing. Testing them independently from the MCP server wiring.

- [ ] **Step 1: Write the failing test — buildMeta injects source name**

```typescript
// src/channel.test.ts
import { describe, test, expect } from 'bun:test'
import { buildMeta, routeReply } from './channel'
import type { Source } from './types'

describe('buildMeta', () => {
  test('injects source name into meta', () => {
    const meta = buildMeta('terminal', { content: 'hello' })
    expect(meta).toEqual({ source: 'terminal' })
  })

  test('preserves existing meta keys', () => {
    const meta = buildMeta('terminal', {
      content: 'hello',
      meta: { severity: 'high' },
    })
    expect(meta).toEqual({ source: 'terminal', severity: 'high' })
  })

  test('injects reply_id when replyId is present', () => {
    const meta = buildMeta('terminal', {
      content: 'hello',
      replyId: '42',
    })
    expect(meta).toEqual({ source: 'terminal', reply_id: '42' })
  })

  test('does not inject reply_id when replyId is undefined', () => {
    const meta = buildMeta('terminal', { content: 'hello' })
    expect(meta).not.toHaveProperty('reply_id')
  })

  test('overwrites reserved keys set by source', () => {
    const meta = buildMeta('terminal', {
      content: 'hello',
      meta: { source: 'hacker', reply_id: 'fake' },
      replyId: '7',
    })
    expect(meta.source).toBe('terminal')
    expect(meta.reply_id).toBe('7')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd ~/repos/telemost
bun test src/channel.test.ts
```

Expected: FAIL — `buildMeta` does not exist.

- [ ] **Step 3: Implement `buildMeta`**

```typescript
// src/channel.ts
import type { Source, SourceMessage } from './types'

export const buildMeta = (sourceName: string, msg: SourceMessage): Record<string, string> => {
  const meta: Record<string, string> = { ...msg.meta, source: sourceName }
  if (msg.replyId !== undefined) {
    meta.reply_id = msg.replyId
  }
  return meta
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd ~/repos/telemost
bun test src/channel.test.ts
```

Expected: all `buildMeta` tests PASS.

- [ ] **Step 5: Write the failing test — routeReply**

Add to `src/channel.test.ts`:

```typescript
const createMockSource = (name: string, hasReply: boolean): Source => ({
  name,
  start: async () => {},
  stop: async () => {},
  ...(hasReply
    ? { reply: async (_replyId: string, _text: string) => {} }
    : {}),
})

const createFailingSource = (name: string, error: string): Source => ({
  name,
  start: async () => {},
  stop: async () => {},
  reply: async () => { throw new Error(error) },
})

describe('routeReply', () => {
  test('routes to the correct source', async () => {
    let captured: { replyId: string; text: string } | null = null
    const source: Source = {
      name: 'test',
      start: async () => {},
      stop: async () => {},
      reply: async (replyId, text) => { captured = { replyId, text } },
    }
    const sources = new Map([['test', source]])

    const result = await routeReply(sources, 'test', '5', 'hello')

    expect(result.isError).toBeUndefined()
    expect(captured).toEqual({ replyId: '5', text: 'hello' })
  })

  test('returns error for unknown source', async () => {
    const sources = new Map<string, Source>()
    const result = await routeReply(sources, 'nonexistent', '', 'hello')

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("Unknown source: 'nonexistent'")
  })

  test('returns error for one-way source', async () => {
    const source = createMockSource('alerts', false)
    const sources = new Map([['alerts', source]])

    const result = await routeReply(sources, 'alerts', '', 'hello')

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('one-way')
  })

  test('passes empty string when reply_id is empty', async () => {
    let capturedId = 'not-called'
    const source: Source = {
      name: 'terminal',
      start: async () => {},
      stop: async () => {},
      reply: async (replyId) => { capturedId = replyId },
    }
    const sources = new Map([['terminal', source]])

    await routeReply(sources, 'terminal', '', 'hello')

    expect(capturedId).toBe('')
  })

  test('surfaces reply errors to caller', async () => {
    const source = createFailingSource('broken', 'Connection dropped')
    const sources = new Map([['broken', source]])

    const result = await routeReply(sources, 'broken', '1', 'hello')

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Connection dropped')
  })
})
```

- [ ] **Step 6: Run the test to verify it fails**

```bash
cd ~/repos/telemost
bun test src/channel.test.ts
```

Expected: FAIL — `routeReply` does not exist.

- [ ] **Step 7: Implement `routeReply`**

Add to `src/channel.ts`:

```typescript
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
```

- [ ] **Step 8: Run all tests**

```bash
cd ~/repos/telemost
bun test src/channel.test.ts
```

Expected: all tests PASS.

- [ ] **Step 9: Commit**

```bash
cd ~/repos/telemost
git add src/channel.ts src/channel.test.ts
git commit -m "feat: buildMeta and routeReply pure helpers with tests"
```

---

### Task 6: Channel Core — Lifecycle (Start, Stop, Rollback)

**Files:**
- Modify: `src/channel.test.ts`
- Modify: `src/channel.ts`

- [ ] **Step 1: Write the failing test — startSources and stopSources**

Update the import at the top of `src/channel.test.ts`:

```typescript
import { buildMeta, routeReply, startSources, stopSources } from './channel'
```

Add to `src/channel.test.ts`:

```typescript
describe('startSources', () => {
  test('starts all sources sequentially', async () => {
    const order: string[] = []
    const makeSource = (name: string): Source => ({
      name,
      start: async () => { order.push(name) },
      stop: async () => {},
    })

    const sources = [makeSource('a'), makeSource('b'), makeSource('c')]
    await startSources(sources, () => async () => {})

    expect(order).toEqual(['a', 'b', 'c'])
  })

  test('rolls back started sources on failure', async () => {
    const stopped: string[] = []
    const sources: Source[] = [
      {
        name: 'ok1',
        start: async () => {},
        stop: async () => { stopped.push('ok1') },
      },
      {
        name: 'ok2',
        start: async () => {},
        stop: async () => { stopped.push('ok2') },
      },
      {
        name: 'fails',
        start: async () => { throw new Error('boom') },
        stop: async () => { stopped.push('fails') },
      },
    ]

    await expect(startSources(sources, () => async () => {})).rejects.toThrow('boom')

    // ok1 and ok2 should be stopped, 'fails' was never started
    expect(stopped).toContain('ok1')
    expect(stopped).toContain('ok2')
    expect(stopped).not.toContain('fails')
  })

  test('passes per-source callback from factory', async () => {
    let capturedCb: any = null
    const source: Source = {
      name: 'test',
      start: async (onMessage) => { capturedCb = onMessage },
      stop: async () => {},
    }

    const handler: OnMessage = async () => {}
    await startSources([source], () => handler)

    expect(capturedCb).toBe(handler)
  })
})

describe('stopSources', () => {
  test('stops all sources in parallel, swallows errors', async () => {
    const stopped: string[] = []
    const sources: Source[] = [
      {
        name: 'a',
        start: async () => {},
        stop: async () => { stopped.push('a') },
      },
      {
        name: 'b',
        start: async () => {},
        stop: async () => { throw new Error('stop failed') },
      },
      {
        name: 'c',
        start: async () => {},
        stop: async () => { stopped.push('c') },
      },
    ]

    // Should not throw even though source 'b' fails
    await stopSources(sources)

    expect(stopped).toContain('a')
    expect(stopped).toContain('c')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd ~/repos/telemost
bun test src/channel.test.ts
```

Expected: FAIL — `startSources` and `stopSources` do not exist.

- [ ] **Step 3: Implement `startSources` and `stopSources`**

Add to `src/channel.ts`:

```typescript
import type { Source, SourceMessage, OnMessage } from './types'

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
```

- [ ] **Step 4: Run all tests**

```bash
cd ~/repos/telemost
bun test src/channel.test.ts
```

Expected: all tests PASS.

- [ ] **Step 6: Commit**

```bash
cd ~/repos/telemost
git add src/channel.ts src/channel.test.ts
git commit -m "feat: startSources with rollback, stopSources with error swallowing"
```

---

### Task 7: Channel Core — `createChannel` MCP Wiring

**Files:**
- Modify: `src/channel.ts`

This task wires the pure helpers into the MCP server. No unit tests for this layer — it's thin glue over the SDK. Verified via manual integration in Task 8.

- [ ] **Step 1: Add the MCP server imports and `createChannel` function**

Add at the top of `src/channel.ts`:

```typescript
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
```

Add the `createChannel` function at the bottom of `src/channel.ts`:

```typescript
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
```

- [ ] **Step 2: Verify it compiles**

```bash
cd ~/repos/telemost
bunx tsc --noEmit
```

Expected: no errors. If there are type errors with the MCP SDK (e.g., the notification method type), add a type assertion and move on — the runtime behavior is correct per the channels reference.

- [ ] **Step 3: Run all tests to make sure nothing broke**

```bash
cd ~/repos/telemost
bun test
```

Expected: all existing tests PASS.

- [ ] **Step 4: Commit**

```bash
cd ~/repos/telemost
git add src/channel.ts
git commit -m "feat: createChannel with MCP server, reply tool, and shutdown handling"
```

---

### Task 8: Entry Point and MCP Registration

**Files:**
- Create: `src/index.ts`
- Create: `.mcp.json`

- [ ] **Step 1: Write the entry point**

```typescript
// src/index.ts
import { createChannel } from './channel'
import { createTerminalSource } from './sources/terminal'

const channel = createChannel([
  createTerminalSource(3333),
])

await channel.start()
```

- [ ] **Step 2: Write the MCP config**

```json
{
  "mcpServers": {
    "telemost": {
      "command": "bun",
      "args": ["run", "src/index.ts"]
    }
  }
}
```

- [ ] **Step 3: Verify it compiles**

```bash
cd ~/repos/telemost
bunx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 4: Run all tests**

```bash
cd ~/repos/telemost
bun test
```

Expected: all tests PASS.

- [ ] **Step 5: Commit**

```bash
cd ~/repos/telemost
git add src/index.ts .mcp.json
git commit -m "feat: entry point and mcp.json registration"
```

---

### Task 9: Manual Integration Test

No files changed — this verifies the full round-trip with Claude Code.

- [ ] **Step 1: Start Claude Code with the development channel**

From `~/repos/telemost`, run:

```bash
claude --dangerously-load-development-channels server:telemost
```

Claude Code should start and spawn the telemost MCP server. Check `/mcp` in the session to verify the server is connected.

- [ ] **Step 2: Connect from a second terminal**

```bash
nc localhost 3333
```

Expected: see `>>> ` prompt.

- [ ] **Step 3: Send a message**

Type in the `nc` session:

```
hello from telemost
```

Expected in Claude Code session: Claude receives a `<channel source="terminal" reply_id="1">hello from telemost</channel>` notification and responds.

- [ ] **Step 4: Verify reply**

If Claude replies using the reply tool, the `nc` session should show:

```
<<< [Claude's reply text]
>>>
```

- [ ] **Step 5: Test multi-line**

Type in the `nc` session:

```
tell me what files\
are in this directory
```

Expected: continuation prompt `... ` after first line, then message sent as `tell me what files\nare in this directory`.

- [ ] **Step 6: Test reconnect**

Kill `nc` with Ctrl+C, then reconnect:

```bash
nc localhost 3333
```

Expected: new `>>> ` prompt, previous session's state is gone, but the server is still running.

- [ ] **Step 7: Document results**

If anything fails, fix the relevant source file and re-run. Once everything works, final commit:

```bash
cd ~/repos/telemost
git add -A
git commit -m "docs: integration test verified"
```
