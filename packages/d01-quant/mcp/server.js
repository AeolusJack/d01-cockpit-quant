#!/usr/bin/env node
// Minimal MCP stdio server exposing D-01 quant's read-only tools.
//
// Launch with: node packages/d01-quant/mcp/server.js
// (Optionally set D01_STATE_DIR to point at the same state dir the web panel uses.)
//
// Protocol: MCP over stdio, JSON-RPC 2.0, one newline-delimited JSON message
// per line. Implements initialize / notifications/initialized / tools/list /
// tools/call — the read-only surface is deliberately limited and never mutates
// local state, starts a session, or places an order.
//
// Spec: D01 统一实施规格书 14.7 (MCP 工具) 只读子集。

import readline from 'node:readline'
import { TOOLS, callTool } from './tools.js'

const SERVER_INFO = { name: 'd01-quant', version: '1.0.0' }
const PROTOCOL_VERSION = '2024-11-05'

function respond(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function fail(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/** Resolve one JSON-RPC message to its response (null for notifications). */
export async function handle(message) {
  const { id, method, params } = message ?? {}
  if (method === 'initialize') {
    return respond(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null // notification: no response
  }
  if (method === 'ping') return respond(id, {})
  if (method === 'tools/list') return respond(id, { tools: TOOLS })
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    const result = await callTool(name, args)
    if (result.ok) {
      return respond(id, {
        content: [{ type: 'text', text: JSON.stringify(result.data) }],
        isError: false,
      })
    }
    return respond(id, {
      content: [{ type: 'text', text: result.error }],
      isError: true,
    })
  }
  return fail(id, -32601, `Method not found: ${method}`)
}

export function main() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let message
    try {
      message = JSON.parse(trimmed)
    } catch {
      return // ignore malformed lines
    }
    if (message?.jsonrpc !== '2.0') return
    handle(message)
      .then((payload) => {
        if (payload) process.stdout.write(`${JSON.stringify(payload)}\n`)
      })
      .catch((error) => {
        if (message.id !== undefined) {
          process.stdout.write(`${JSON.stringify(fail(message.id, -32603, String(error?.message ?? error)))}\n`)
        }
      })
  })
}

// Run as a CLI process when executed directly.
if (process.argv[1] && /[\\/]server\.js$/.test(process.argv[1])) {
  main()
}
