import { describe, it, expect } from 'vitest'

// Runtime correctness check for the MCP wiring path used by GeminiAgentAdapter.
// Imports the real (un-mocked) @google/gemini-cli-core@nightly and asserts that
// the SDK's transport-construction logic (createTransport, "Visible for Testing")
// accepts the exact MCPServerConfig the adapter builds and returns a
// StreamableHTTPClientTransport.
//
// This locks two invariants:
//   1. MCPServerConfig positional signature (url at slot 5, type at slot 9)
//   2. The SDK's createUrlTransport priority logic still routes
//      url + type:'http' through StreamableHTTPClientTransport.
// If the nightly SDK changes either, this test fails before adapter behavior
// silently regresses.

describe('Gemini SDK MCP transport wiring', () => {
  it('constructs StreamableHTTPClientTransport from adapter-style MCPServerConfig', async () => {
    const sdk = await import('@google/gemini-cli-core') // CI-allow-literal
    const mcpClient = await import(
      '@google/gemini-cli-core/dist/src/tools/mcp-client.js' // CI-allow-literal
    )

    // Mirrors src/agents/adapters/gemini.ts MCPServerConfig wiring.
    const cfg = new sdk.MCPServerConfig(
      undefined, // command
      undefined, // args
      undefined, // env
      undefined, // cwd
      'http://127.0.0.1:9999/mcp', // url
      undefined, // httpUrl (deprecated)
      undefined, // headers
      undefined, // tcp
      'http',    // type
    )

    expect(cfg.url).toBe('http://127.0.0.1:9999/mcp')
    expect(cfg.httpUrl).toBeUndefined()
    expect(cfg.type).toBe('http')
    expect(mcpClient.hasNetworkTransport(cfg)).toBe(true)

    // Minimal McpContext stub — createTransport only needs sanitization +
    // diagnostic emit + isTrustedFolder for the URL/type:'http' path; it does
    // not perform a network connect.
    const cliCtx = {
      sanitizationConfig: {} as any,
      emitMcpDiagnostic: () => {},
      isTrustedFolder: () => true,
    }

    const transport = await mcpClient.createTransport(
      'chanakya',
      cfg,
      /* debugMode */ false,
      cliCtx as any,
    )

    expect(transport.constructor.name).toBe('StreamableHTTPClientTransport')
  })

  it('falls back to deprecated httpUrl path if only httpUrl is set', async () => {
    const sdk = await import('@google/gemini-cli-core') // CI-allow-literal
    const mcpClient = await import(
      '@google/gemini-cli-core/dist/src/tools/mcp-client.js' // CI-allow-literal
    )

    const cfg = new sdk.MCPServerConfig(
      undefined, undefined, undefined, undefined,
      undefined, // url
      'http://127.0.0.1:9999/mcp', // httpUrl
    )

    const transport = await mcpClient.createTransport(
      'chanakya', cfg, false,
      { sanitizationConfig: {} as any, emitMcpDiagnostic: () => {}, isTrustedFolder: () => true } as any,
    )

    expect(transport.constructor.name).toBe('StreamableHTTPClientTransport')
  })
})
