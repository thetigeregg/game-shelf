import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GameShelfApiClient } from './api-client.js';
import { readConfig } from './config.js';
import { LibraryStore } from './library-store.js';
import { createGameShelfServer } from './tools.js';

// stdout carries the MCP protocol, so diagnostics go to stderr only.
try {
  const config = readConfig(process.env);
  const api = new GameShelfApiClient(config);
  const server = createGameShelfServer(new LibraryStore(api), api);
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(
    '[game-shelf-mcp] failed to start:',
    error instanceof Error ? error.message : error
  );
  process.exit(1);
}
