// src/channel.test.ts
import { describe, test, expect } from 'bun:test'
import { buildMeta, routeReply, startSources, stopSources } from './channel'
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
    expect(captured!).toEqual({ replyId: '5', text: 'hello' })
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
