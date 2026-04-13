import { ChanakayaStdioServer } from '../../runtime/chanakaya-stdio-server'

export async function serveCommand(opts: { stdio?: boolean }): Promise<void> {
  if (!opts.stdio) {
    console.error("Only --stdio mode is supported. Use: chanakya serve --stdio")
    process.exit(1)
  }
  const server = new ChanakayaStdioServer()
  await server.serve()
}
