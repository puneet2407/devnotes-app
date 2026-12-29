// runStdio: the MCP server over stdin/stdout, over ~/devnotes (or $DEVNOTES_HOME).
// Used by `devnotes-mcp`, the plugin's bundled mcp.js and `devnotes mcp`.
// stdout carries the protocol, so anything for humans goes to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Devnotes, SearchIndex, watchNotes } from '@devnotes/core';
import { createServer } from './server.js';

export async function runStdio(): Promise<void> {
  const dn = new Devnotes();
  await dn.init();
  const index = new SearchIndex(dn);
  await index.rebuild();

  // Keep the index fresh when files change in the dashboard, an editor, or another process.
  const stopWatching = watchNotes(dn, (e) => {
    index.reindexFile(e.rel).catch((err) => console.error(`devnotes-mcp: reindex failed for ${e.rel}: ${err.message}`));
  });

  const server = createServer({ dn, index, credentials: (await dn.getSettings()).credentials === true });
  await server.connect(new StdioServerTransport());
  console.error(`devnotes-mcp: serving ${dn.root}`);

  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    await stopWatching().catch(() => undefined);
    await server.close().catch(() => undefined);
    index.close();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', shutdown);
}
