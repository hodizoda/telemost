// src/index.ts
import { createChannel } from './channel'
import { createTerminalSource } from './sources/terminal'

const channel = createChannel([
  createTerminalSource(3333),
])

await channel.start()
