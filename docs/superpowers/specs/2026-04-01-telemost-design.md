# Telemost — Modular Channel Gateway for Claude Code

**Date:** 2026-04-01
**Status:** Draft
**Location:** `~/repos/telemost`
**Runtime:** Bun / TypeScript
**Style:** Functional — factories, higher-order functions, closures. No classes.

## Purpose

Telemost is an MCP channel server that multiplexes multiple external message sources into a single Claude Code session. Sources are pluggable adapters (terminal, HTTP, SQS, Telegram, etc.) that conform to a simple interface. Adding a new source means writing one factory function and registering it in the entry point.

## Channel Protocol

`notifications/claude/channel` is a Claude Code extension to the MCP protocol, not part of the MCP standard. Claude Code renders each notification as a `<channel source="..." reply_id="...">content</channel>` tag in the model's context. This is documented in the [channels reference](https://code.claude.com/docs/en/channels-reference). During research preview, custom channels require `--dangerously-load-development-channels` to bypass the allowlist. If this flag or the channel protocol changes, only `channel.ts` needs updating.

## Architecture Overview

```
┌─────────────────┐
│ terminal source  │──┐
└─────────────────┘  │
┌─────────────────┐  │    ┌─────────────────┐    ┌────────────┐
│ http source      │──┼──▶ │  channel core    │──▶ │ Claude Code│
└─────────────────┘  │    │  (MCP server)    │◀── │ (stdio)    │
┌─────────────────┐  │    └─────────────────┘    └────────────┘
│ sqs source       │──┘           │
└─────────────────┘              ▼
                        source.reply(id, text)
```

Each source calls a callback when a message arrives. The channel core forwards it to Claude Code as a `notifications/claude/channel` MCP notification. When Claude calls the `reply` tool, the core routes the response back to the originating source by name.

## Core Interfaces

```typescript
interface SourceMessage {
  content: string
  meta?: Record<string, string>
  replyId?: string
}

interface OnMessage {
  (msg: SourceMessage): Promise<void>
}

interface Source {
  name: string
  start: (onMessage: OnMessage) => Promise<void>
  stop: () => Promise<void>
  reply?: (replyId: string, text: string) => Promise<void>
}
```

- `Source` is the adapter contract. A plain object returned by a factory function.
- `SourceMessage` is what sources produce. `content` becomes the `<channel>` tag body. `meta` entries become tag attributes. `replyId` is an opaque ID for routing replies back.
- `OnMessage` is the callback the channel core passes to each source on start.
- `reply` is optional. Sources that support outbound implement it; one-way sources omit it.

## Project Structure

```
~/repos/telemost/
├── src/
│   ├── index.ts            # entry point — create sources, wire up, start
│   ├── channel.ts          # MCP channel core
│   ├── types.ts            # SourceMessage, OnMessage, Source interfaces
│   └── sources/
│       └── terminal.ts     # TCP terminal source factory
├── package.json
└── tsconfig.json
```

## Channel Core (`channel.ts`)

Exports `createChannel(sources: Source[])` which returns `{ start, stop }`.

**`start()`:**
1. Creates an MCP `Server` with `claude/channel` experimental capability and `tools` capability.
2. Registers the `reply` tool (see Reply Tool section).
3. Builds a `Map<string, Source>` from the sources array for reply routing.
4. Connects to Claude Code over stdio transport.
5. Starts all sources sequentially. If any source fails `start()`, tears down all already-started sources (calls their `stop()`) and throws. The whole `start()` fails atomically — no partial startup.
6. Each source gets an `onMessage` callback that:
   - Injects `source: sourceName` and `reply_id: msg.replyId` into `meta`. These keys are **reserved** — if a source sets `source` or `reply_id` in its own `meta`, the core overwrites them silently. Sources should not set these keys.
   - Calls `mcp.notification({ method: "notifications/claude/channel", params: { content, meta } })`.
   - If the notification send fails (e.g., Claude Code crashed), the error propagates back to the source as a rejected promise. The source can handle or ignore it. The core also initiates shutdown on MCP transport errors.

**`stop()`:**
1. Calls `stop()` on every source (all in parallel, errors logged but not thrown).
2. Closes the MCP connection.

**Shutdown handling:**
- Listens for stdin EOF (Claude Code closed the connection), SIGTERM, and SIGINT.
- Calls `stop()` and exits cleanly.

## Reply Tool

A single MCP tool named `reply` that Claude calls to send messages back through a source.

**Schema:**
```typescript
{
  name: 'reply',
  description: 'Send a message back through a source channel',
  inputSchema: {
    type: 'object',
    properties: {
      source:   { type: 'string', description: 'Source name to reply through' },
      reply_id: { type: 'string', description: 'The reply_id from the inbound message' },
      text:     { type: 'string', description: 'The message to send' },
    },
    required: ['source', 'text'],
  },
}
```

**Behavior:**
1. Validate `source` exists in the source map.
2. Validate the source has a `reply` function. If not, return an error: `"Source '<name>' is one-way and cannot receive replies"`.
3. Call `source.reply(reply_id ?? "", text)`. The source defines what an empty `reply_id` means — for terminal, it sends to the active connection (there's only one). For a multi-conversation source like Telegram, an empty `reply_id` would be an error that the source itself raises.
4. If `source.reply()` throws (e.g., connection dropped), return the error to Claude: `{ isError: true, content: [{ type: 'text', text: error.message }] }`. Claude sees the failure and can inform the user or retry.
5. On success, return `{ content: [{ type: 'text', text: 'sent' }] }`.

## Instructions String

Injected into Claude's system prompt via the MCP server constructor:

```
Messages from external sources arrive as <channel source="..." reply_id="..."> tags.
The source attribute identifies the origin. Your transcript output does NOT reach
the sender — only the reply tool does. To respond, call the reply tool with the
source name, reply_id (if present), and your text. Some sources are one-way and
cannot receive replies — the tool will tell you if so.
```

The `<channel>` tag format is how Claude Code renders `notifications/claude/channel` params — confirmed in the channels reference documentation.

## Terminal Source (`sources/terminal.ts`)

Exports `createTerminalSource(port?: number)` returning a `Source`. Name: `"terminal"`.

Claude Code owns the MCP server's stdin/stdout for JSON-RPC, so user input cannot come from process stdin. Instead, the terminal source listens on a local TCP port. You connect from another terminal with `nc localhost <port>` or a companion client script.

**Behavior:**
- Listens on `127.0.0.1:<port>` (default 3333).
- Accepts one connection at a time. A **new connection replaces the old one** — the previous socket is closed gracefully. This handles the common case of reconnecting after a dropped `nc` session without needing to restart the server.
- On connect, sends the `>>> ` prompt.
- Reads lines from the socket. A trailing backslash (`\`) signals continuation — sends `... ` and keeps reading.
- On submit (Enter without trailing `\`), joins accumulated lines and calls `onMessage`.
- `replyId` is a **monotonic** auto-incrementing string counter (`"1"`, `"2"`, ...) that does **not** reset on reconnect. This prevents stale replies from a previous session being delivered to a new connection.
- `reply(replyId, text)` writes to the **current** active socket with a `<<< ` prefix, then re-displays `>>> `. If the socket that originated the replyId is gone (reconnected), the reply is still delivered to the current connection — the terminal has a single user, so this is the right behavior. If there is no active connection, `reply()` throws (the reply tool surfaces this to Claude).
- `reply("", text)` (empty replyId from omitted `reply_id` in tool call) sends to the active connection. For terminal this is unambiguous — there's only one.
- `stop()` closes the TCP server and any active connection.

**Example session (from a second terminal):**
```
$ nc localhost 3333
>>> tell me what files are in this directory\
... and sort them by size
<<< Here are the files sorted by size:
<<< ...
>>>
```

## Adding a New Source

To add a source (e.g., HTTP webhook):

1. Create `src/sources/http.ts`.
2. Export a factory: `createHttpSource(port: number): Source`.
3. Implement `start(onMessage)` — spin up an HTTP server, forward POSTs as messages.
4. Optionally implement `reply` — e.g., hold request open and respond, or use SSE.
5. In `src/index.ts`, import and add to the sources array.

No other files need to change. The channel core discovers the source by its `name` property.

## Backpressure

v1 has no backpressure. Messages from all sources are forwarded to Claude Code as notifications without queuing or rate limiting. For the terminal source this is fine — human typing speed is the bottleneck. Sources that produce high-throughput messages (SQS at scale, firehose webhooks) should implement their own throttling or batching before calling `onMessage`. The `Source` interface does not enforce this — it's the source author's responsibility.

## Permission Relay

Not implemented in v1. The architecture is compatible: a future `createChannel` option could accept a permission handler, register the `claude/channel/permission` capability, and forward `permission_request` notifications to sources that support it. No current interfaces need to change.

## Dependencies

- `@modelcontextprotocol/sdk` — MCP server, stdio transport, tool schemas. Brings `zod` as a transitive dependency (used internally by the SDK for notification handler schemas).

No other direct dependencies. Bun built-ins for TCP, HTTP, etc.

## Testing Strategy

1. **Manual round-trip:** Start with `--dangerously-load-development-channels server:telemost`, connect from another terminal with `nc localhost 3333`, type a message, verify Claude receives the `<channel>` notification, send a reply, verify it appears in the netcat session.
2. **Unit tests:** Each source factory can be tested in isolation — call `start()` with a mock `onMessage`, simulate input, assert messages. Call `reply()`, assert output.
3. **Integration:** Wire up the channel core with a test source, verify notifications flow end-to-end without Claude Code (mock the MCP transport).
