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

  test('reply throws when no active connection', async () => {
    source = createTerminalSource(14006)
    await source.start(async () => {})

    // No connection made
    expect(source.reply!('1', 'test')).rejects.toThrow('No active terminal connection')
  })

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
})
