// src/channel.test.ts
import { describe, test, expect } from 'bun:test'
import { buildMeta, routeReply } from './channel'
import type { Source, OnMessage } from './types'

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
