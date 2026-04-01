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
