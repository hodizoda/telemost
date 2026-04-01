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
})
