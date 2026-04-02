#!/usr/bin/env bun
// Simple TCP client for the telemost terminal source.
// Usage: bun run client.ts [port]

const port = Number(process.argv[2] || 3333)

const socket = await Bun.connect({
  hostname: '127.0.0.1',
  port,
  socket: {
    open() {
      process.stderr.write(`Connected to localhost:${port}\n`)
    },
    data(_socket, data) {
      process.stdout.write(Buffer.from(data).toString())
    },
    close() {
      process.stderr.write('Disconnected.\n')
      process.exit(0)
    },
    error(_socket, err) {
      process.stderr.write(`Error: ${err.message}\n`)
      process.exit(1)
    },
  },
})

for await (const chunk of Bun.stdin.stream()) {
  socket.write(chunk)
}
