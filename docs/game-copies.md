# Game Copies (Design)

Status: phases 1 and 2 shipped. Phase 3 in progress: the Copies filter, the Copy location filter, bulk Set copies, the LaunchBox review page, matching from the game page and file names on copies are built. Still open: a forced scan from the app (not planned for now).

## Goal

For every Collection game, answer one question: **do I have a copy of this game somewhere?**

A copy can live in many places:

- **LaunchBox** on the gaming PC, which is the biggest single source:
  - emulated games whose files are on the NAS
  - games in PC emulators (Vita3k, Xenia, Azahar, …)
  - storefront libraries imported into LaunchBox (Steam, GOG, Epic, Amazon, EA, Ubisoft)
- **Real hardware**: games on a PS Vita, 3DS, DS, or PSP (cartridges, UMDs, memory cards, internal storage).
- **Console libraries**: digital purchases such as the PSN library on a PS5.

Game Shelf uses the answer to:

- show where a game's copies are on the game detail page
- filter the game list by "has a copy", "no known copy", or a specific location
- label Series rows: a Collection game is "Owned" with a copy that counts, "No known copy" without
- list Collection games with no known copy (the backup-validation view), plus LaunchBox-specific problems: missing files, entries not in Game Shelf, and matches to review

A copy from any source satisfies validation. A Vita game that isn't set up in Vita3k but is on the real Vita counts as owned.

### Non-goals

- Writing to LaunchBox, devices, or stores. Every automatic source is read-only.
- Launching games from Game Shelf.
- Syncing ratings, completion, or other user data back to any source.

## Concepts

- **Copy**: evidence that a playable copy of a game exists in one place.
- **Location**: where a copy lives, e.g. "PS Vita", "Nintendo 3DS", "PS5", or LaunchBox.
- **Origin**: copies are either
  - **automatic**: written by the server from a source scan (LaunchBox), never edited by hand
  - **manual**: added by the user on any device (real hardware, console libraries, anything without an automatic source)

### What counts as having a copy

A game has a copy when it has at least one manual copy, or at least one automatic copy whose status is not `fileMissing`, unless its platform is manual-only (see below). Specifically:

| Copy                                                 | Counts? |
| ---------------------------------------------------- | ------- |
| Manual copy at any location                          | Yes     |
| LaunchBox entry with its file found on the NAS       | Yes     |
| LaunchBox storefront entry, installed or only owned  | Yes     |
| LaunchBox entry in a PC emulator (can't be verified) | Yes     |
| LaunchBox entry marked hidden in LaunchBox           | Yes     |
| Hidden disc of a multi-disc game (see below)         | No      |
| LaunchBox entry whose NAS file is missing            | No      |
| Any automatic copy on a manual-only platform         | No      |

### Manual-only platforms

For some platforms only one copy is the source of truth. For example, a Vita game counts as owned only if it's on the real PS Vita, not because it's set up in Vita3k. For these platforms, automatic copies are turned off:

- A synced setting, `copyManualOnlyPlatformIgdbIds`, lists the platforms. Initial value: PS Vita (46), Nintendo 3DS (37), PSP (38), and Nintendo DS (20).
- It applies to whole platform groups, so turning off 3DS also covers New 3DS, and DS also covers DSi.
- Games on these platforms count as owned only through manual copies.
- The LaunchBox scan still matches them and still writes `sourceCopies`. The game page shows those copies dimmed as "not counted", so turning a platform back on needs no rescan.
- These platforms are left out of the LaunchBox validation lists (file missing, LaunchBox only, review), where they would only be noise.
- The setting is edited in Settings next to copy locations. The client uses it to derive "has a copy", and the server reads it from the settings table for the validation lists.

## Payload fields

Copies live on the game payload, so they sync to every device and the filters work offline.

```ts
/** Manual copies. Client-owned: edited on any device and synced like tags. */
copies?: GameCopy[] | null;

interface GameCopy {
  locationId: string; // id from the copy-locations setting
  addedAt: string; // ISO timestamp
}

/** Automatic copies. Server-owned: written only by source scans. */
sourceCopies?: SourceCopy[] | null;

interface SourceCopy {
  source: 'launchbox';
  entryId: string; // LaunchBox game id, so "not this copy" can reject this exact match
  title: string; // LaunchBox title, which tells editions apart
  kind: 'nas' | 'pc' | 'store';
  label: string; // display text: "LaunchBox", a storefront such as "Steam", or "PC"
  status: 'present' | 'installed' | 'owned' | 'unverified' | 'fileMissing';
  fileName?: string; // file name only, never the folder; absent for store links and empty paths
}
```

- "Has a copy" is derived on the client from these two fields. It isn't stored.
- `copies` is merged like `priority`: the sync upsert keeps the stored `copies` underneath the incoming payload, so a device on an older build that omits the field can't clear it, and a pull without the field keeps the local list. Removing every copy pushes `[]`.
- `sourceCopies` is written through `applyGamePayloadPatch`, which also writes the `sync_events` row.
- **Server-owned guard:** the sync upsert in `server/src/sync.ts` always keeps the server's `sourceCopies` and ignores the value a client sends: it's dropped from a new game's payload and the stored value wins on update. Otherwise a device pushing a stale payload would overwrite or clear it. This is stricter than the existing `compatStatus` rule, which keeps the server value only when the client sends `null`.
- Each Collection game gets one `SourceCopy` per active `auto` or `confirmed` match, or `null` when it has none. A game a device moves out of the Collection has its `sourceCopies` cleared to `null` by the sync push itself. A game added to the Collection (or deleted and re-added, which also deletes its decisions) gets its copies on the next scan, within `LAUNCHBOX_SCAN_INTERVAL_MINUTES`.
- `sourceCopies` is rewritten after every scan (`server/src/launchbox/copies.ts`) and right after each decision from the CLI or the API, so "not this copy" doesn't wait for the next scan. Both rewrites hold the scan lock, so a decision and a scan's rewrite never overwrite each other with stale copies. A failed rewrite after a committed decision is logged, not reported as a failure; the next scan writes the copies again.

### Copy locations

Manual locations are a small user-managed list, stored as one synced setting (`copyLocations`):

```ts
interface CopyLocation {
  id: string; // stable slug, e.g. "ps-vita"
  name: string; // "PS Vita"
  kind: 'hardware' | 'consoleLibrary' | 'other';
  platformIgdbIds: number[]; // platforms this location can hold, e.g. PS Vita: Vita, PSP, PS1
}
```

- `platformIgdbIds` limits which locations the UI offers for a game. For example, a PSP game offers "PS Vita" and "PSP" but not "Nintendo 3DS".
- Deleting a location leaves copies that point at it. The UI shows them as "Unknown location" so nothing disappears silently.
- Starting list: PS Vita, PSP, Nintendo 3DS, Nintendo DS, PS5, PS4, Nintendo Switch, Nintendo Switch 2. The user can edit it.
- One copy per location per game.
- Fix Match carries manual copies over with their dates, except at a location that can't hold the platform the game ends up on (its custom platform, which Fix Match keeps along with a custom title, or else the new match's). The toast names those copies. A copy at a deleted location is kept.
- Physical and digital copies are not distinguished.

## App

- **Game detail, "Copies" section:**
  - Automatic copies are shown read-only with their LaunchBox title, status (e.g. "LaunchBox · file found", "Steam · owned", "PC · on PC") and file name.
  - Each automatic copy has a "Not this copy" action. It asks for confirmation, then rejects that match through the API.
  - "Find in LaunchBox" (not offered on manual-only platforms, where LaunchBox copies never count) opens a picker of active, visible LaunchBox entries on the game's platform group (custom platform included) that don't already count for it, closest name first, with search. Each row shows the entry's title, platform, status and file name, which other games it already counts for, and whether it was rejected for this game before. Picking an entry confirms the match and shows it right away with an Undo toast. An entry that already counts for another game is allowed (one entry can hold a bundle) but asks first; the other game keeps its match. Undo restores an earlier rejection rather than clearing it, so the scan doesn't match the pair again. If the server refuses the pair (for example a scan removed the entry while the picker was open), the list is reloaded.
  - Manual copies are shown as chips, with add and remove actions limited to locations that fit the game's platform.
- **Game list filter:** a Copies filter on the Collection with All, "Has a copy" and "No known copy". A game has a copy when it has any manual copy, or an automatic copy that counts (file not missing, platform not manual-only, using the custom platform when set). It's stored in saved views and list preferences.
- **Copy location filter:** a multi-select next to it: LaunchBox (NAS), LaunchBox (PC), Storefronts, then each copy location. A game matches when it has a manual copy at a selected location, or an automatic copy of a selected kind that counts. Stored as `copyLocations` (manual location ids, or `auto:nas`, `auto:pc`, `auto:store`).
- **Bulk Set copies:** multi-select on the Collection offers Set copies. It lists the locations covering at least one selected game; Add or Remove applies each location only to games whose platform it covers, and the toast reports games no chosen location covers.
- **Bulk actions:** in multi-select, "Add copy at…" and "Remove copy at…", reusing the bulk-tag modal pattern. This is the practical way to mark a whole Vita or 3DS library at once.
- **Settings:**
  - Settings → Data → Copies (`/settings/copies`) manages copy locations (add, rename, platforms, delete) and manual-only platforms
  - Review LaunchBox opens Settings → Copies → LaunchBox (`/settings/copies/launchbox`): source health and staleness, then a segment with the three LaunchBox lists below
    - **Review**: confirm or reject each suggestion; once an entry is confirmed for one game, its other suggestions drop off the list
    - **File missing** (the Missing tab): read only; the fix is in LaunchBox or on the NAS, and the next scan picks it up
    - **LaunchBox only** (the Unmatched tab): search, then match an entry to a Collection game picked from those on its platform group, closest title first. Entries on unknown platforms are left out, since they can't be matched (the source status lists those platforms)
    - every decision shows a toast with Undo: a pair the scan matched goes back to the state the scan gave it (so an undone suggestion is back on the Review list), and a manual match is removed
    - manual-only platforms, and the platforms equivalent to them, are left out of all three lists
- No runtime feature flag: the server side shipped first and was verified in production, and the UI is reviewed in the dev server before merging.

### Validation lists

| List                   | Contents                                                                 |
| ---------------------- | ------------------------------------------------------------------------ |
| No known copy          | Collection games without any counting copy (manual-only rules applied)   |
| LaunchBox file missing | Collection games whose only LaunchBox entries point at missing NAS files |
| LaunchBox only         | LaunchBox entries not matched to any Game Shelf game                     |
| Review                 | Suggested LaunchBox matches awaiting confirmation                        |

The Wishlist is excluded from validation. "No known copy" is the Copies filter on the Collection, not a list on the review page. LaunchBox only leaves out hidden entries: they are mostly discs of a playlist, which are never matched on their own.

## Source: LaunchBox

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
| `InstallationState`                                     | `Installed`, `NotInstalled`, `Unknown`, `NeedsUpdating`: used for storefront games.                             |
| `Source`                                                | Storefront name for imported games (Steam, GOG, Amazon Games, …). Used as the copy label.                       |
| `Hide`                                                  | Stored for the review UI. Hidden entries still count as copies, except hidden playlist discs (not matched).     |
| `Broken`                                                | Stored only. Set manually by the user to mean "emulator runs this poorly". It is **not** a missing-file signal. |
| `PlayCount`, `PlayTime`, `LastPlayedDate`               | Stored for a possible later phase (not displayed in v1).                                                        |

Unknown elements are ignored, so new LaunchBox fields don't break parsing.

### Pipeline

This follows the emulation-compatibility pattern (`server/src/emulation-compat/`): a background job ingests an external source and matches it to `games` rows. It records results in its own tables, then patches the game payload.

```
Syncthing copy (NAS) ──ro mount──> worker-general: launchbox_scan job
                                     ├─ parse XML → launchbox_entries (snapshot)
                                     ├─ check files → launchbox_entries.file_exists
                                     ├─ match → launchbox_matches
                                     ├─ build copies → games.payload.sourceCopies (+ sync_events)
                                     └─ launchbox_source_state (health, counts)
```

### Scheduling and change detection

- A background job type, `launchbox_scan`, with concurrency 1. When `LAUNCHBOX_SCAN_ENABLED` is on, `worker-general` enqueues it at startup and then every `LAUNCHBOX_SCAN_INTERVAL_MINUTES` (default 15), deduplicated so only one scan is pending.
- The job builds a fingerprint of `Platforms/*.xml` (name, size, mtime). Syncthing artifacts are ignored: `*.sync-conflict-*`, `.syncthing.*.tmp`, `~syncthing~*`.
- If the fingerprint is unchanged, the job skips reading the XML and checking files, and only rematches the stored snapshot against the current Collection, so a newly added or retitled game is matched within one interval. Matches are rewritten only when they changed. A full scan with file-existence checks still runs once a day, because ROM files can disappear without the XML changing.
- Snapshot writes take a Postgres advisory lock, so a manual CLI scan and the worker job never interleave.
- A full rescan can be forced with `npm run launchbox:report -- scan --force`, and later from the API.

### Snapshot semantics

Each successful scan is a full snapshot:

- Entries in the snapshot are upserted.
- Entries missing from the snapshot get `removed_at` set. They are soft-deleted so a manual match survives an entry briefly disappearing, for example during a LaunchBox re-import.

### Safety guard

A broken mount must not wipe every game's LaunchBox copies. The job aborts, keeps the previous snapshot, and records the error in `launchbox_source_state` when:

- the directory is missing or unreadable
- no platform XML files are found
- any XML file fails to parse (Syncthing renames files atomically, so a half-written file indicates a real problem)
- the active entry count drops by more than `LAUNCHBOX_MAX_ENTRY_DROP_RATIO` (default 0.5) compared with the last successful snapshot
- a mapped folder from `LAUNCHBOX_PATH_MAP` is missing or empty (otherwise an unmounted ROM share would mark every NAS game as a missing file)

The entry-drop guard doesn't clear on its own: after an intentional large removal in LaunchBox (for example deleting a whole platform), every scheduled scan keeps failing until `npm run launchbox:report -- scan --force` accepts the new count once.

### Staleness

`launchbox_source_state.last_source_change_at` records the newest XML mtime. The validation page shows it and warns when it is older than `LAUNCHBOX_STALE_AFTER_DAYS` (default 7), since a stalled Syncthing folder would otherwise go unnoticed.

### Platform resolution

Each LaunchBox entry resolves to a set of IGDB platform ids:

1. A `__pid-N` segment in `ApplicationPath` (the existing ROM-folder convention parsed by `parsePlatformIdFromFolderName` in `server/src/roms.ts`).
2. A static table mapping LaunchBox platform names to IGDB ids, e.g. `Sony Playstation 2 → 8`, `SNK Neo Geo MVS → 79`, `Windows → 6`, `Sega CD 32X → [78, 30]`.

Unknown platform names are reported in `launchbox_source_state` instead of being silently dropped.

#### Same-platform groups

The same platform often exists as separate IGDB platforms and separate folders or LaunchBox platforms. Matching compares platform _groups_, not raw ids:

- Existing `PLATFORM_ROM_ALIAS_TO_CANONICAL` aliases in `roms.ts`: Famicom (99) and Famicom Disk System (51) → NES (18), Super Famicom (58) → SNES (19), New 3DS (137) → 3DS (37), DSi (159) → DS (20), e-Reader (510) → GBA (24).
- Addition: Neo Geo MVS (79) ↔ Neo Geo AES (80). WonderSwan and WonderSwan Color stay separate, like Game Boy and Game Boy Color.
- Deliberately **separate**: Game Boy (33) and Game Boy Color (22), and TurboGrafx-16 (86) and TurboGrafx-CD (150).

The alias table should move to a shared module used by both the ROM catalog and LaunchBox matching, so the groups can't drift apart.

### Matching

Matching runs from the Collection toward LaunchBox: for each Collection game, find its LaunchBox entries within the same platform group. A game's platform ids are `platformIgdbId` plus `customPlatformIgdbId` when set. The game's names are `title` plus `customTitle` when set.

#### Names and normalization

- Entry names, in priority order: `Title`, then alternate names, then the `ApplicationPath` file name (non-URI paths only). When several candidates tie, the higher-priority name wins. Alternate names caused one-to-many collisions in the prototype: LaunchBox lists "Osu! Tatakae! Ouendan" as an alternate name of "Elite Beat Agents".
- Base normalization reuses `normalizeRomTitle` and `scoreRomTitleMatch` from `roms.ts` (No-Intro and TOSEC tag stripping, region and disc noise, accents, token Jaccard plus trigram Dice).
- Before normalizing: `&` → `and`, apostrophes removed, standalone roman numerals II–XVI → digits ("Shin Megami Tensei IV" = "4").
- A romanization-insensitive compact form for an equality check: `wo`→`o`, `he`→`e`, `ha`→`wa`, `ou`/`oo`→`o`, `uu`→`u`, all spaces and hyphens removed. "Bushi Seiryuu-den" = "Bushi Seiryuuden" and "Kami wo Tsugu Shoujo" = "Kami o Tsugu Shōjo".

#### Guards

- **Sequel numbers must agree.** If the sets of numeric tokens differ (excluding 4-digit years), or the ordinals differ (1st/2nd/3rd), the fuzzy score is capped at 0.3. Without this, "Castlevania: Lords of Shadow 2" matched "Castlevania: Lords of Shadow" at 0.87.
- **Subtitle prefix.** When one normalized name is a whole-word prefix of the other ("Ehrgeiz" vs "Ehrgeiz: God Bless the Ring"), the score is raised to at least the review threshold, never to auto-match.

#### Tiers

| Tier           | Rule                                                                            | Effect                        |
| -------------- | ------------------------------------------------------------------------------- | ----------------------------- |
| `exact`        | Normalized names equal                                                          | Auto-match                    |
| `romanization` | Compact forms equal                                                             | Auto-match                    |
| `strong`       | Same game in another edition (score 0.9), or score ≥ 0.85 with no guard tripped | Auto-match                    |
| `review`       | 0.6 ≤ score < 0.85, or subtitle prefix                                          | Suggested; needs confirmation |
| none           | Below 0.6                                                                       | Unmatched                     |

- **Editions.** When no exact or romanization match exists, names that are equal once trailing edition words are removed ("Game of the Year Edition", "Remastered", "Complete Story", "Director's Cut", "Dual Shock Ver.", "International Edition" and similar) match as `strong`: owning any edition counts as owning the game. "Ultimate" alone and add-ons like "Striker Pack" are not edition words, so those stay in review. Reject a pair to count only a specific edition.
- **Lone X and V.** A standalone "X" or "V" against a digit ("Mega Man X" vs "Mega Man 10") is only suggested.
- **No redundant suggestions.** A game with an automatic match gets no `review` suggestions, for example from two entries that list each other's titles as alternate names.

#### Manual decisions

The user can confirm a suggestion, reject any match (automatic ones included), or pick any entry by hand. Decisions are stored with `state = confirmed` or `rejected` and are never overwritten by automatic runs. A rejected pair is not suggested again.

#### Cardinality

Matches are many-to-many:

- **One game → several entries**: multi-disc sets, regional copies, duplicates, or the same game in an emulator and a storefront.
- **One entry → several games**: bundles. The prototype found one "Assassin's Creed Chronicles" entry covering China, India and Russia, and "Fire Emblem Fates: Special Edition" covering all three Fates games.

Automatic matching prefers one-to-one: when several games claim the same entry, the highest-priority, highest-scoring claim keeps it as `auto`, and the others drop to `review`. Many-to-one links come from manual confirmation.

### From entries to copies

Each matched LaunchBox entry becomes one `SourceCopy` on the game:

| `ApplicationPath`                                                          | `kind`  | `status`                                                     | `label`                 |
| -------------------------------------------------------------------------- | ------- | ------------------------------------------------------------ | ----------------------- |
| Starts with a mapped NAS prefix                                            | `nas`   | `present` or `fileMissing` (`fs.stat`)                       | "LaunchBox"             |
| Network path (`\\host\share\…`) with no mapping                            | `nas`   | `unverified`                                                 | "LaunchBox"             |
| URI scheme (`steam://`, `com.epicgames.launcher://`, `amazon-games://`, …) | `store` | `installed` if `InstallationState = Installed`, else `owned` | `Source` (e.g. "Steam") |
| Relative or a local drive (PC emulators such as Vita3k, Xenia, Azahar)     | `pc`    | `unverified`                                                 | "PC"                    |
| Empty                                                                      | `pc`    | `unverified`                                                 | "PC"                    |

- `fs.stat` handles both files and directories (e.g. PS3 game folders). A failed check other than "not found" (permissions, I/O) leaves the status unknown rather than `fileMissing`.
- LaunchBox reaches the files over SMB, which ignores case, but the container mount doesn't. A path that isn't found exactly is retried one folder at a time ignoring case before it counts as missing.
- Prefix mapping comes from `LAUNCHBOX_PATH_MAP`, a `;`-separated list of `windowsPrefix=containerPath` pairs, e.g. `//<nas-host>/<share>/roms=/data/roms` (forward or back slashes). Matching is case-insensitive and stops at folder boundaries, and a path that escapes the mapped folder with `..` counts as unmapped. The ROM share is already mounted read-only at `/data/roms`, so most games need no new mount.
- In `launchbox_entries.path_kind`, an unmapped network path is stored as `unmapped` (for example a second share that isn't mounted), so it's never reported as a missing file.
- Each copy carries the file's name from `ApplicationPath` (never the folder), so editions and dumps can be told apart on the game page. Store links and empty paths have none. Copies written before the field existed get it on the next scan, which rewrites every changed game (one sync event each).
- Copies are not collapsed: each carries its entry id and title, so two editions of one game show as two copies, each with its own "not this copy".
- Unmatched games get `sourceCopies: null`. Only games whose copies changed are patched, so after the first run (about 2,200 events) only real changes produce sync traffic.

### Data model

```sql
CREATE TABLE IF NOT EXISTS launchbox_entries (
  launchbox_game_id TEXT PRIMARY KEY,          -- <ID> GUID
  title TEXT NOT NULL,
  alternate_names TEXT[] NOT NULL DEFAULT '{}',
  platform_name TEXT NOT NULL,
  platform_igdb_ids INTEGER[] NOT NULL,        -- resolved, before grouping
  application_path TEXT NOT NULL,
  path_kind TEXT NOT NULL CHECK (path_kind IN ('nas', 'unmapped', 'store', 'pc', 'empty')),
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
  last_full_scan_at TIMESTAMPTZ,
  files_fingerprint TEXT,
  last_source_change_at TIMESTAMPTZ,
  file_count INTEGER,
  active_entry_count INTEGER,
  matched_game_count INTEGER,
  unknown_platform_names TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

- `launchbox_matches.launchbox_game_id` intentionally has no foreign key, so manual decisions outlive soft-deleted or briefly missing entries.
- Manual copies and copy locations need no tables: they live in the game payload and the settings table.
- Schema changes go into the existing statement list in `server/src/db.ts`.

### API

All endpoints use the existing mutating-request authorization (bearer token or device write token), like Discovery Match Admin.

| Method   | Path                                                                              | Purpose                                       |
| -------- | --------------------------------------------------------------------------------- | --------------------------------------------- |
| `GET`    | `/v1/admin/launchbox/status`                                                      | Source health and staleness                   |
| `GET`    | `/v1/admin/launchbox/suggestions?excludePlatformIds=&limit=`                      | Review list                                   |
| `GET`    | `/v1/admin/launchbox/file-missing?excludePlatformIds=&limit=`                     | LaunchBox file missing list                   |
| `GET`    | `/v1/admin/launchbox/unmatched-entries?search=&excludePlatformIds=&limit=`        | LaunchBox only list                           |
| `GET`    | `/v1/admin/launchbox/entries/:launchboxGameId/candidates?search=&limit=`          | Collection games an entry could be matched to |
| `GET`    | `/v1/admin/launchbox/games/:igdbGameId/:platformIgdbId/candidates?search=&limit=` | Entries a Collection game could be matched to |
| `POST`   | `/v1/admin/launchbox/matches`                                                     | Confirm, reject, or manually add a match      |
| `DELETE` | `/v1/admin/launchbox/matches`                                                     | Undo a decision                               |
| `POST`   | `/v1/admin/launchbox/scan`                                                        | Enqueue a forced `launchbox_scan` job         |

The `GET` routes and the review page ship in phase 3 (`server/src/launchbox/review.ts`). List routes return `{ total, items }`; `limit` defaults to 200 and is capped at 500, and `excludePlatformIds` is the app's manual-only platforms. Entries carry their file name only, never the folder. The forced scan route isn't built yet. The two `/v1/admin/launchbox/matches` routes ship in phase 2 (`server/src/admin-launchbox-routes.ts`). Both take a JSON body `{ igdbGameId, platformIgdbId, launchboxGameId }`, and `POST` adds `decision: 'confirmed' | 'rejected'`. A pair that isn't a Collection game and an active entry on the same platform is refused with `400`.

`npm run launchbox:report` (`server/src/scripts/launchbox-cli.ts`) checks match quality and records decisions in production before any UI exists:

- `summary`, `scan [--force]`, `list --view=<unmatched|review|launchboxOnly|fileMissing> [--platform=<igdbId>] [--limit=<n>]`
- `matches --game=<igdbGameId> [--platform=<igdbId>]`: every match row for a game, with entry ids
- `confirm | reject | clear --game=<igdbGameId> --platform=<igdbId> --entry=<launchboxGameId>`: set or remove a manual decision (`server/src/launchbox/decisions.ts`, reused by the API later)
- `resend-copies`: appends a sync event with the current payload of every game that has `sourceCopies`, changing nothing. Builds before the Copies section dropped `sourceCopies` from the events they pulled, and the scan only writes a game again when its copies change, so run this once after every device runs a build with the Copies section.

### Configuration

| Variable                          | Default                               | Purpose                                                      |
| --------------------------------- | ------------------------------------- | ------------------------------------------------------------ |
| `LAUNCHBOX_SCAN_ENABLED`          | `false`                               | Turns the scan on                                            |
| `LAUNCHBOX_PLATFORMS_HOST_DIR`    | `<NAS_DATA_ROOT>/launchbox/platforms` | Host path of the synced `Data/Platforms` directory (compose) |
| `LAUNCHBOX_PLATFORMS_DIR`         | `/data/launchbox/platforms`           | Container path                                               |
| `LAUNCHBOX_PATH_MAP`              | unset                                 | Windows prefix → container path pairs                        |
| `LAUNCHBOX_SCAN_INTERVAL_MINUTES` | `15`                                  | Scan interval                                                |
| `LAUNCHBOX_MAX_ENTRY_DROP_RATIO`  | `0.5`                                 | Safety guard threshold                                       |
| `LAUNCHBOX_STALE_AFTER_DAYS`      | `7`                                   | Staleness warning                                            |

The scan doesn't run unless `LAUNCHBOX_SCAN_ENABLED` is on. XML is parsed with `fast-xml-parser` in the server workspace.

## Phases

1. **LaunchBox ingestion and matching (server)**: tables, `launchbox_scan` job and monitor, parser, platform resolution, shared alias groups, matcher, file checks, safety guard, CLI report, compose mount and env. Verify match rates in production with the CLI. No payload patching yet.
2. **Copies on the game**: the `copies` and `sourceCopies` payload fields, the server-owned sync guard, `sourceCopies` patching from LaunchBox, the copy-locations and manual-only-platforms settings, and the game detail "Copies" section with manual add and remove, plus a "not this copy" action on each LaunchBox copy that rejects that match (for example to count only the original release, not a GOTY edition).
3. **Finding gaps**: game list filters, bulk add and remove copy, and the validation and review page with confirm, reject, and manual match.
4. **Later, optional**: LaunchBox play count and play time, an "add to Game Shelf" flow for LaunchBox-only entries, and surfacing the `Broken` flag as an emulation note.

## Prototype results (2026-12-06)

A throwaway prototype ran the LaunchBox matching above against a real library: about 2,500 LaunchBox entries on 41 platforms, and a Collection of about 2,480 games. It reused the `roms.ts` scoring.

| Result                                                             | Games                                             |
| ------------------------------------------------------------------ | ------------------------------------------------- |
| Collection games on platforms LaunchBox doesn't have (PS4, PS5, …) | 61                                                |
| Auto-matched (exact 2,152 / romanization 24 / strong 3)            | 2,179 (90% of the 2,422 matchable)                |
| Review                                                             | 52 (2%)                                           |
| Unmatched                                                          | 191 (8%), mostly real gaps (Xbox 360, Switch, PC) |
| LaunchBox entries not matched to any Collection game               | 285 (about 105 are storefront imports)            |

The review tier was mostly editions and expansions ("GOTY", "Ultimate", "Remastered", "Half-Life 2" episodes), which is what one-time manual confirmation is for. Romanization matching recovered 24 games with no observed false positives.

The unmatched Switch games, and the PS4 and PS5 games on platforms LaunchBox doesn't have, are exactly what manual copies are for: they live on real hardware or in a console library rather than in LaunchBox.

LaunchBox data sizes: the whole `Data` folder is about 21 MB, and a full parse takes well under a second. Matching all pairs naively took about 18 s in the prototype. Production should pre-normalize names once per scan and index candidates by platform group and token.

## Decisions

- Game Boy and Game Boy Color are separate platforms. So are TurboGrafx-16 and TurboGrafx-CD.
- Storefront games count as copies whether installed or only owned.
- Hidden LaunchBox entries count as copies, except hidden discs of a multi-disc game: a hidden entry in the same folder as a visible `.m3u` (or `.m3u8`) entry on the same platform, whose file name matches the playlist's once the disc marker such as "(Disc 2)" is removed, is left out of matching. Other hidden games in a shared folder still count. The user launches the playlist and hides each disc.
- PS Vita, 3DS, PSP, and DS are manual-only platforms: only a copy on the real hardware counts.
- Physical and digital copies are not distinguished.
- No other automatic sources (such as PSN) are planned.
- The existing `Steam` tag is not migrated. It will be deleted by hand once this ships.
- Game Shelf has a single user, so there's no special handling for people without LaunchBox beyond turning the source off.
- Docs, comments, examples, and fixtures never contain real hosts, share names, or machine paths. Use placeholders such as `\\<nas-host>\<share>`.
