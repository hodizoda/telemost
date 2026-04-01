// src/sources/terminal.ts
import type { Source, OnMessage } from '../types'

export const createTerminalSource = (port = 3333): Source => {
  let server: { stop: (closeActiveConnections?: boolean) => void } | null = null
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
