// Entry point for MCP clients such as Claude Desktop, which start the server with an
// unrelated working directory: tsx is resolved from this file, not from the cwd.
import { register } from 'tsx/esm/api';

register();
await import('../src/index.ts');
