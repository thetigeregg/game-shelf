# Game Shelf MCP server

A local, read-only [MCP](https://modelcontextprotocol.io) server that lets Claude Desktop answer
questions about your library, like "what should I play next?", using your Claude subscription.
It runs on your computer and reads the game-shelf API; it never writes.

## Tools

| Tool                   | What it returns                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `get_library_overview` | Counts by list, status and platform, plus rating stats                                                            |
| `search_library`       | Collection and Wishlist games, filtered by title, status, platform, genre, tag, rating, HLTB length or owned copy |
| `get_game`             | Full details for one game (summary, genres, themes, series, HLTB, notes, copies)                                  |
| `get_recent_activity`  | Games in progress and recent status changes (completed, dropped, …)                                               |
| `get_recommendations`  | The Discover ranking for Backlog, Wishlist or Discovery, with the reasons                                         |
| `get_similar_games`    | The engine's "More like this" for one library game, from the backlog, Wishlist or Discovery                       |

## How it reads data

- **Library:** it replays the sync log (`POST /v1/sync/pull`) the way the app does, so it needs
  the app's client token. It keeps the library in memory and pulls only new events on each call.
  It never calls sync push.
- **Recommendations:** `GET /v1/recommendations/top`, which needs no token. Like the Discover
  page, a read can queue a rebuild when the ranking is stale.
- **Similar games:** `GET /v1/recommendations/similar/:id`, the ranking behind More Like This on
  the game page.
- **Games outside the library** (mostly Discovery picks) aren't in the sync log, so their title,
  platforms, genres and summary come from `GET /v1/games/:id`, the cached lookup the Discover
  page uses (4 at a time; the route allows 50 requests a minute).
- **Owned** follows the app's "Has a copy": a manual copy, or a LaunchBox copy whose file isn't
  missing, on a platform that isn't in the synced manual-only platforms setting.
- **Completion dates** (`completedAt`) are the app's own record of when a game was marked
  Completed. The app started recording them in December 2026, so older completions have none.
- **Status change times** come from the sync log's server timestamps, so they're approximate. A
  game whose status hasn't changed since it entered the log has none.

## Setup (Claude Desktop)

1. Install dependencies: `npm --prefix mcp ci`
2. Open Claude Desktop → Settings → Developer → Edit Config, and add the server to
   `claude_desktop_config.json`:

   ```json
   {
     "mcpServers": {
       "game-shelf": {
         "command": "/absolute/path/to/node",
         "args": ["/absolute/path/to/game-shelf/mcp/bin/start.mjs"],
         "env": {
           "GAME_SHELF_API_URL": "https://your-game-shelf-host/api",
           "GAME_SHELF_CLIENT_TOKEN": "your-client-token"
         }
       }
     }
   }
   ```

   - `command`: the output of `which node` (Node 24). Claude Desktop doesn't load your shell
     profile, so a bare `node` may not be found.
   - `GAME_SHELF_API_URL`: the same API base the app uses (the site's `/api` path).
   - `GAME_SHELF_CLIENT_TOKEN`: the token from Settings → Device Write Token in the app (one of the server's `CLIENT_WRITE_TOKENS`).
   - Optional `GAME_SHELF_REQUEST_TIMEOUT_MS` (default 30000).

3. Restart Claude Desktop. The tools appear under the connectors menu in a new chat.

The config file stores the token in plain text on your computer; keep it out of the repo. The
connector only reads, but the server has no read-only tokens, so this token can also write: the
server accepts it for sync pushes and the admin routes. Give the connector its own entry in
`CLIENT_WRITE_TOKENS` rather than reusing a device's, so you can revoke it on its own.

## Development

```sh
npm run typecheck:mcp
npm run test:mcp
npm --prefix mcp run test:coverage
```

Logs go to stderr (stdout carries the MCP protocol). Claude Desktop writes them to
`~/Library/Logs/Claude/mcp-server-game-shelf.log`.
