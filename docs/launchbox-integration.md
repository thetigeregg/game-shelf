# LaunchBox Integration (Design)

Status: design proposal, not yet implemented.

## Goal

Let Game Shelf know which games exist in a LaunchBox library, so it can:

- show an "In LaunchBox" marker on a game and offer a LaunchBox filter in the game list
- validate the Collection: list games that are not backed by a LaunchBox entry, entries whose file is missing, and LaunchBox entries that are not in Game Shelf

Matching LaunchBox entries to Game Shelf games is the core of the feature. Everything else is presentation.

### Non-goals

- Writing to LaunchBox in any form. The integration is strictly read-only.
- Launching games from Game Shelf.
- Syncing ratings, completion, or other user data back to LaunchBox.

## Data source

LaunchBox runs on a Windows PC and has no web API. Its library lives in local XML files:

- `LaunchBox/Data/Platforms/<Platform>.xml`: one file per platform. Each holds `<Game>` and `<AlternateName>` elements, plus elements the integration ignores (additional apps, saves, custom fields).

The LaunchBox folder is backed up to the NAS with Syncthing. Game Shelf reads that synced copy through a **read-only bind mount of the `Data/Platforms` directory only**:

```yaml
- ${LAUNCHBOX_PLATFORMS_HOST_DIR}:/data/launchbox/platforms:ro
```

- Mount the directory, not individual files. Syncthing replaces a file by writing a temp file and renaming it, so a single-file bind mount keeps pointing at the old inode.
- Mounting only `Platforms` keeps `Data/GamesDbAccount.json`, settings, and other unrelated data out of the containers.
- `Platforms.xml` is not needed: every `<Game>` carries its platform name.

### Fields used

| XML element                                             | Use                                                                                                             |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `ID`                                                    | Stable LaunchBox game id (GUID). Key for entries and manual matches.                                            |
| `Title`                                                 | Primary match name (LaunchBox database title, not the file name).                                               |
| `AlternateName/Name` (joined on `AlternateName/GameID`) | Secondary match names (regional and Japanese titles).                                                           |
| `Platform`                                              | LaunchBox platform name, resolved to IGDB platform ids.                                                         |
| `ApplicationPath`                                       | File-existence check, `__pid-N` platform hint, file-name match fallback.                                        |
| `InstallationState`                                     | `Installed`, `NotInstalled`, `Unknown`, `NeedsUpdating`: used for store-imported games.                         |
| `Source`                                                | Store name for imported games (Steam, GOG, Amazon Games, …).                                                    |
| `Hide`                                                  | Stored and shown in the review UI; hidden entries still count as present.                                       |
| `Broken`                                                | Stored only. Set manually by the user to mean "emulator runs this poorly". It is **not** a missing-file signal. |
| `PlayCount`, `PlayTime`, `LastPlayedDate`               | Stored for a possible later phase (not displayed in v1).                                                        |

Unknown elements are ignored, so new LaunchBox fields don't break parsing.

## Architecture overview

This follows the emulation-compatibility pattern (`server/src/emulation-compat/`): a background job ingests an external source and matches it to `games` rows. It records results in its own tables, and patches a small status field onto the game payload with `applyGamePayloadPatch`, so the status syncs to every device through `sync_events`.

```
Syncthing copy (NAS) ──ro mount──> worker: launchbox_scan job
                                     ├─ parse XML → launchbox_entries (snapshot)
                                     ├─ check files → launchbox_entries.file_exists
                                     ├─ match → launchbox_matches
                                     ├─ derive status → games.payload.launchboxStatus (+ sync_events)
                                     └─ launchbox_source_state (health, counts)
api: admin/review + validation report endpoints
app: marker + filter (from payload), validation/review page (from api)
```

## Ingestion

### Scheduling and change detection

- A new background job type, `launchbox_scan`, with concurrency 1. A monitor enqueues it on an interval (`LAUNCHBOX_SCAN_INTERVAL_MINUTES`, default 15).
- The job builds a fingerprint of `Platforms/*.xml` (name, size, mtime). Syncthing artifacts are ignored: `*.sync-conflict-*`, `.syncthing.*.tmp`, `~syncthing~*`.
- If the fingerprint is unchanged, the job skips parsing and matching. File-existence checks still run once a day, because ROM files can disappear without the XML changing.
- Admins can force a full rescan from the API.

### Snapshot semantics

Each successful scan is a full snapshot:

- Entries in the snapshot are upserted.
- Entries missing from the snapshot get `removed_at` set. They are soft-deleted so a manual match survives an entry briefly disappearing, for example during a LaunchBox re-import.

### Safety guard

A broken mount must not mark every game as "not in LaunchBox". The job aborts, keeps the previous snapshot, and records the error in `launchbox_source_state` when:

- the directory is missing or unreadable
- no platform XML files are found
- any XML file fails to parse (Syncthing renames files atomically, so a half-written file indicates a real problem)
- the active entry count drops by more than `LAUNCHBOX_MAX_ENTRY_DROP_RATIO` (default 0.5) compared with the last successful snapshot

### Staleness

`launchbox_source_state.last_source_change_at` records the newest XML mtime. The validation page shows it and warns when it is older than a configurable number of days (default 7), since a stalled Syncthing folder would otherwise go unnoticed.

## Platform resolution

Each LaunchBox entry resolves to a set of IGDB platform ids:

1. A `__pid-N` segment in `ApplicationPath` (the existing ROM-folder convention parsed by `parsePlatformIdFromFolderName` in `server/src/roms.ts`).
2. A static table mapping LaunchBox platform names to IGDB ids, e.g. `Sony Playstation 2 → 8`, `SNK Neo Geo MVS → 79`, `Windows → 6`, `Sega CD 32X → [78, 30]`.

Unknown platform names are reported in `launchbox_source_state` instead of being silently dropped.

### Same-platform groups

The same platform often exists as separate IGDB platforms and separate folders or LaunchBox platforms. Matching compares platform _groups_, not raw ids:

- Existing `PLATFORM_ROM_ALIAS_TO_CANONICAL` aliases in `roms.ts`: Famicom (99) and Famicom Disk System (51) → NES (18), Super Famicom (58) → SNES (19), New 3DS (137) → 3DS (37), DSi (159) → DS (20), e-Reader (510) → GBA (24).
- Additions for LaunchBox: Neo Geo MVS (79) ↔ Neo Geo AES (80), WonderSwan (57) ↔ WonderSwan Color (123).

The alias table should move to a shared module used by both the ROM catalog and LaunchBox matching, so the groups can't drift apart.

## Matching

Validation runs from the Collection toward LaunchBox: for each Collection game, find its LaunchBox entries within the same platform group. A game's platform ids are `platformIgdbId` plus `customPlatformIgdbId` when set. The game's names are `title` plus `customTitle` when set.

### Names and normalization

- Entry names, in priority order: `Title`, then alternate names, then the `ApplicationPath` file name (non-URI paths only). When several candidates tie, the higher-priority name wins. Alternate names caused one-to-many collisions in the prototype: LaunchBox lists "Osu! Tatakae! Ouendan" as an alternate name of "Elite Beat Agents".
- Base normalization reuses `normalizeRomTitle` and `scoreRomTitleMatch` from `roms.ts` (No-Intro and TOSEC tag stripping, region and disc noise, accents, token Jaccard plus trigram Dice).
- Before normalizing: `&` → `and`, apostrophes removed, standalone roman numerals II–XVI → digits ("Shin Megami Tensei IV" = "4").
- A romanization-insensitive compact form for an equality check: `wo`→`o`, `he`→`e`, `ha`→`wa`, `ou`/`oo`→`o`, `uu`→`u`, all spaces and hyphens removed. "Bushi Seiryuu-den" = "Bushi Seiryuuden" and "Kami wo Tsugu Shoujo" = "Kami o Tsugu Shōjo".

### Guards

- **Sequel numbers must agree.** If the sets of numeric tokens differ (excluding 4-digit years), or the ordinals differ (1st/2nd/3rd), the fuzzy score is capped at 0.3. Without this, "Castlevania: Lords of Shadow 2" matched "Castlevania: Lords of Shadow" at 0.87.
- **Subtitle prefix.** When one normalized name is a whole-word prefix of the other ("Ehrgeiz" vs "Ehrgeiz: God Bless the Ring"), the score is raised to at least the review threshold, never to auto-match.

### Tiers

| Tier           | Rule                                   | Effect                        |
| -------------- | -------------------------------------- | ----------------------------- |
| `exact`        | Normalized names equal                 | Auto-match                    |
| `romanization` | Compact forms equal                    | Auto-match                    |
| `strong`       | Score ≥ 0.85, no guard tripped         | Auto-match                    |
| `review`       | 0.6 ≤ score < 0.85, or subtitle prefix | Suggested; needs confirmation |
| none           | Below 0.6                              | Unmatched                     |

### Manual decisions

The user can confirm a suggestion, reject it, or pick any entry by hand. Decisions are stored with `state = confirmed` or `rejected` and are never overwritten by automatic runs. A rejected pair is not suggested again.

### Cardinality

Matches are many-to-many:

- **One game → several entries**: multi-disc sets, regional copies, duplicates.
- **One entry → several games**: bundles. The prototype found one "Assassin's Creed Chronicles" entry covering China, India and Russia, and "Fire Emblem Fates: Special Edition" covering all three Fates games.

Automatic matching prefers one-to-one: when several games claim the same entry, the highest-priority, highest-scoring claim keeps it as `auto`, and the others drop to `review`. Many-to-one links come from manual confirmation.

## File existence and status

### Path classification

| `ApplicationPath`                                                           | Kind    | Check                                                                      |
| --------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------- |
| Starts with a mapped NAS prefix                                             | `nas`   | `fs.stat` on the translated path (files and directories, e.g. PS3 folders) |
| URI scheme (`steam://`, `com.epicgames.launcher://`, `amazon-games://`, …)  | `store` | Use `InstallationState`                                                    |
| Relative or a local drive (Vita3k, Xenia stubs, emulator folders on the PC) | `pc`    | Cannot verify from the NAS                                                 |
| Empty                                                                       | `empty` | Cannot verify                                                              |

Prefix mapping comes from `LAUNCHBOX_PATH_MAP`, a `;`-separated list of `windowsPrefix=containerPath` pairs, e.g. `\\nas\Games\roms=/data/roms`. Matching is case-insensitive, and backslashes become forward slashes. The ROM share is already mounted read-only at `/data/roms`, so no new mount is needed for most games.

### Derived game status

Each matched Collection game gets one status. When it has several entries, the best one wins, in this order:

1. `available`: a `nas` entry whose file exists
2. `storeInstalled`: a `store` entry with `InstallationState = Installed`
3. `unverified`: a `pc` or `empty` entry
4. `storeOwned`: a `store` entry that is not installed
5. `fileMissing`: only `nas` entries, all missing

The status is patched onto the game payload as `launchboxStatus` through `applyGamePayloadPatch`, which also writes the `sync_events` row. Unmatched games get `launchboxStatus: null`. `applyGamePayloadPatch` skips unchanged payloads, so only real changes produce sync traffic after the first run (about 2,200 events).

## Data model

```sql
CREATE TABLE IF NOT EXISTS launchbox_entries (
  launchbox_game_id TEXT PRIMARY KEY,          -- <ID> GUID
  title TEXT NOT NULL,
  alternate_names TEXT[] NOT NULL DEFAULT '{}',
  platform_name TEXT NOT NULL,
  platform_igdb_ids INTEGER[] NOT NULL,        -- resolved, before grouping
  application_path TEXT NOT NULL,
  path_kind TEXT NOT NULL CHECK (path_kind IN ('nas', 'store', 'pc', 'empty')),
  file_exists BOOLEAN,                         -- NULL unless path_kind = 'nas'
  file_checked_at TIMESTAMPTZ,
  installation_state TEXT,
  source TEXT,
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  broken BOOLEAN NOT NULL DEFAULT FALSE,
  launchbox_db_id INTEGER,
  play_count INTEGER,
  play_time_seconds INTEGER,
  last_played_at TIMESTAMPTZ,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  removed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS launchbox_matches (
  igdb_game_id TEXT NOT NULL,
  platform_igdb_id INTEGER NOT NULL,
  launchbox_game_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('auto', 'suggested', 'confirmed', 'rejected')),
  tier TEXT NOT NULL CHECK (tier IN ('exact', 'romanization', 'strong', 'review', 'manual')),
  score NUMERIC,
  matched_via TEXT CHECK (matched_via IN ('title', 'alternateName', 'fileName', 'manual')),
  matched_name TEXT,
  matched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (igdb_game_id, platform_igdb_id, launchbox_game_id),
  FOREIGN KEY (igdb_game_id, platform_igdb_id)
    REFERENCES games(igdb_game_id, platform_igdb_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS launchbox_source_state (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_scan_at TIMESTAMPTZ,
  last_scan_status TEXT CHECK (last_scan_status IN ('success', 'skipped', 'error')),
  last_scan_error TEXT,
  files_fingerprint TEXT,
  last_source_change_at TIMESTAMPTZ,
  active_entry_count INTEGER,
  matched_game_count INTEGER,
  unknown_platform_names TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

`launchbox_matches.launchbox_game_id` intentionally has no foreign key, so manual decisions outlive soft-deleted or briefly missing entries. Schema changes go into the existing statement list in `server/src/db.ts`.

## API

All endpoints use the existing mutating-request authorization (bearer token or device write token), like Discovery Match Admin.

| Method   | Path                                                                                     | Purpose                                              |
| -------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `GET`    | `/v1/admin/launchbox/summary`                                                            | Source health, staleness, counts per status and tier |
| `GET`    | `/v1/admin/launchbox/validation?view=notInLaunchbox\|fileMissing\|launchboxOnly\|review` | Validation lists (Collection only)                   |
| `GET`    | `/v1/admin/launchbox/entries?search=&platform=`                                          | Search entries for a manual match                    |
| `POST`   | `/v1/admin/launchbox/matches`                                                            | Confirm, reject, or manually add a match             |
| `DELETE` | `/v1/admin/launchbox/matches`                                                            | Remove a manual decision                             |
| `POST`   | `/v1/admin/launchbox/scan`                                                               | Enqueue a forced `launchbox_scan` job                |

A CLI in `server/src/scripts/`, modeled on `compat-match-cli.ts`, prints the same summary and lists for checking match quality in production before any UI exists.

## App

- **Marker:** game detail shows the LaunchBox status (`available`, `storeInstalled`, `unverified`, `storeOwned`, `fileMissing`). The game list gets a compact badge only if it fits the existing card layout.
- **Filter:** a LaunchBox filter in the game list. It includes and excludes by status plus "Not in LaunchBox", modeled on the compatibility filter in `game-list-filtering.ts`.
- **Validation and review page:** opened from Settings, structured like `/admin/discovery-matches`. It shows source health and staleness, the four validation lists, and confirm, reject, and manual-match actions.
- The feature is hidden behind a runtime feature flag until the server side is verified.

## Configuration

| Variable                          | Default                     | Purpose                                                      |
| --------------------------------- | --------------------------- | ------------------------------------------------------------ |
| `LAUNCHBOX_PLATFORMS_HOST_DIR`    | unset (feature off)         | Host path of the synced `Data/Platforms` directory (compose) |
| `LAUNCHBOX_PLATFORMS_DIR`         | `/data/launchbox/platforms` | Container path                                               |
| `LAUNCHBOX_PATH_MAP`              | unset                       | Windows prefix → container path pairs                        |
| `LAUNCHBOX_SCAN_INTERVAL_MINUTES` | `15`                        | Scan interval                                                |
| `LAUNCHBOX_MAX_ENTRY_DROP_RATIO`  | `0.5`                       | Safety guard threshold                                       |
| `LAUNCHBOX_STALE_AFTER_DAYS`      | `7`                         | Staleness warning                                            |

The scan is skipped entirely when the directory is not configured. Parsing needs an XML parser dependency (for example `fast-xml-parser`) in the server workspace.

## Phases

1. **Server ingestion and matching**: tables, `launchbox_scan` job and monitor, parser, platform resolution, shared alias groups, matcher, file checks, safety guard, CLI report, compose mount and env. Verify match rates in production with the CLI. No payload patching yet.
2. **Status sync, marker and filter**: `launchboxStatus` payload patching, game detail marker, game list filter.
3. **Validation and review page**: admin endpoints and the Settings page with confirm, reject, and manual match.
4. **Later, optional**: play count and play time, an "add to Game Shelf" flow for LaunchBox-only entries, and surfacing the `Broken` flag as an emulation note.

## Prototype results (2026-12-06)

A throwaway prototype ran the matching above against a real library: about 2,500 LaunchBox entries on 41 platforms, and a Collection of about 2,480 games. It reused the `roms.ts` scoring.

| Result                                                             | Games                                             |
| ------------------------------------------------------------------ | ------------------------------------------------- |
| Collection games on platforms LaunchBox doesn't have (PS4, PS5, …) | 61                                                |
| Auto-matched (exact 2,152 / romanization 24 / strong 3)            | 2,179 (90% of the 2,422 matchable)                |
| Review                                                             | 52 (2%)                                           |
| Unmatched                                                          | 191 (8%), mostly real gaps (Xbox 360, Switch, PC) |
| LaunchBox entries not matched to any Collection game               | 285 (about 105 are store-library imports)         |

The review tier was mostly editions and expansions ("GOTY", "Ultimate", "Remastered", "Half-Life 2" episodes), which is what one-time manual confirmation is for. Romanization matching recovered 24 games with no observed false positives.

LaunchBox data sizes: the whole `Data` folder is about 21 MB, and a full parse takes well under a second. Matching all pairs naively took about 18 s in the prototype. Production should pre-normalize names once per scan and index candidates by platform group and token.

## Open questions

- Should Game Boy ↔ Game Boy Color and TurboGrafx-16 ↔ TurboGrafx-CD count as the same platform group? The prototype found single cases of each matching only across those platforms.
- Do `storeOwned` games count as backed up for validation, or only as "known to LaunchBox"?
- Should hidden LaunchBox entries count as present? The current proposal says yes.
- Should `launchboxStatus` stay `null` while the feature is off, so "Not in LaunchBox" doesn't appear for users without LaunchBox?
