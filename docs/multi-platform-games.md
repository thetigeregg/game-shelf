# Multi-Platform Games (Design)

Status: design agreed, not built.

## Goal

Show a game you own on several platforms as **one card** in the Collection list. Each platform's own data stays as it is: status, rating, price, review score, copies, compatibility.

Example: Life is Strange on PC and PlayStation 4 is one card with both platforms on it, not two cards.

### Non-goals

- Changing the data model. Each game + platform stays its own row, keyed by `(igdb_game_id, platform_igdb_id)` as today.
- Grouping the Wishlist. A Wishlist row's platform is a decision about where to buy, and prices differ by platform, so Wishlist rows stay separate.
- Grouping Discover. Discovery rows also live in `games` (`listType = 'discovery'`) and stay as they are.

## Why rows stay separate

Three options were considered:

- **A. One row per game with a list of platforms.** Rejected:
  - It re-keys the `games` primary key, the eight tables that point at it, sync entity keys (`igdbId::platformId`), both client databases (Dexie and SQLite) and every route with `:igdbGameId/:platformIgdbId`.
  - It needs a merge migration with conflict rules.
  - About half the payload depends on the platform anyway (see below).
- **B. Keep the rows and group them in the UI.** Chosen. Nothing changes in the schema, sync or migrations, and it ships to iOS as a client update.
- **C. An "also on" list of platforms on one row.** Rejected. The extra platforms would have no price, review, compatibility or copies of their own.

Data that depends on the platform, and why the rows must stay separate:

| Data                                               | Depends on platform                                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| IGDB summary, genres, cover, series, similar games | No                                                                                                          |
| Release date                                       | Yes: IGDB gives a date for each platform, and the release monitor watches each platform separately          |
| How Long to Beat                                   | Mostly no, but the lookup and its lock belong to one row                                                    |
| Review and Metacritic scores                       | Yes                                                                                                         |
| Price (Steam, PS Store, eShop)                     | Yes: each store covers only its own platforms                                                               |
| Emulation compatibility, manuals, ROMs             | Yes                                                                                                         |
| Copies and LaunchBox matches                       | Yes: copy locations hold certain platforms, and manual-only platforms such as Vita count only manual copies |
| Status, rating, priority, notes, tags              | Yes, by choice (see Concepts)                                                                               |

## Concepts

- **Group:** the Collection rows that share an `igdbGameId`, unless the game is marked "don't group". A group with one row is an ordinary card.
- **Primary platform:** the version you'll play next. It decides what an **unfiltered** card shows (status, rating, priority, cover, title) and which platform the game page opens on.
- **Secondary platforms:** the group's other rows. They keep their own status, rating and notes. A status on a secondary row is real history (Breath of the Wild was completed on Switch), not a placeholder. A secondary row can also have no status.
- **Don't group:** a game marked this way shows a separate card for each platform, as it does today. It's for pairs you treat as different games, such as Cotton on Neo Geo Pocket Color and PlayStation.

### Picking the primary platform

You pick the primary on the game page. Until you do, the app picks one by this rule:

1. a row whose status is anything other than Dropped
2. otherwise a row with no status
3. otherwise a Dropped row
4. ties go to the row added first (`createdAt`)

Your choice always wins. If the chosen row is deleted, or moves to the Wishlist, the rule applies again.

### Stopping the "Dropped" workaround

Today a PC copy you don't intend to play is often marked Dropped so it stays out of the way. Recommendations treat Dropped as a negative taste signal (`STATUS_SIGNAL.dropped = -0.75`, scaled by `statusSignalWeight`, default 0.25), so these rows count as dislikes. With grouping, the unwanted version is simply a secondary row with no status, which sends no signal. Clearing the placeholder statuses is a manual cleanup in the app once grouping ships. Nothing is migrated automatically.

## Settings

Both choices are stored as synced settings, following the copy settings pattern (`game-shelf:copies:manual-only-platforms`), not as fields on the game payload:

- `game-shelf:multi-platform:primary`: an object mapping `igdbGameId` to `platformIgdbId`.
- `game-shelf:multi-platform:ungrouped`: an array of `igdbGameId`.

Why settings, not payload fields:

- One value per game. Two rows can't both claim to be primary after edits on two devices.
- Nothing changes in the game payload, sync upserts or server normalization.
- An entry that no longer matches a Collection row (the game was deleted, or the platform moved to the Wishlist) is ignored, and the default rule applies. Entries are small, so they aren't pruned.

## Game list

### Filters

One rule for every filter (ratings add one exception, below): **a card shows if at least one of its platform rows matches all active filters, and the card shows only the rows that match.**

- Every filter is checked against one row at a time. With Status = Completed and Platform = Wii U, Breath of the Wild (Completed on Switch, Want to Play on Wii U) doesn't show, because no single row is a completed Wii U copy.
- Want to Play shows Breath of the Wild with only its Wii U row. Completed shows it with only its Switch row.
- Status, rating, priority, platform, tags, copies, copy location, compatibility, genres, release status, How Long to Beat and release-date filters all follow this rule. Price filters and sorts are Wishlist-only today (`discounted` only applies to Wishlist rows), so they don't affect grouping. Exclusion filters remove a row, not the card. A card is hidden only when it has no rows left.
- **Ratings are shared within a group.** A platform with no rating counts as having the group's: the primary's, or else the next rated platform's. So Rating = None hides a game rated on any platform, and Rating = 4 + Platform = Wii U shows a game rated 4 on Switch. A platform's own rating always wins, and "don't group" games share nothing. The rating is worked out when the list is filtered and never copied to other rows, so recommendations still count it once.
- Game-level fields (genres, developers, franchises, series) are the same on every row, so they match all rows or none.
- There's no "include other platforms" toggle.

### What a card shows

- **Unfiltered:** the primary row's status, rating, priority, cover and title, plus a platform line listing every row, comma separated (for example "PC, PS4"), each using your custom platform name when one is set. Secondary rows' statuses don't appear on the card. They're shown on the game page only.
- **Filtered:** only the matching rows. The card shows the primary row if it matched, or else the first matching row by the primary rule.
- **How Long to Beat and review score** come from the row the card shows. When it has none, the card uses the primary's, then another platform's (How Long to Beat only when no hours filter is active, since that filter judged each platform on its own times), each set copied whole from one platform. Sorting uses the same values, so a card's number matches its position. The game page always shows each platform's own values.
- **Rating** follows the shared rule above, so a card can show a star next to a priority when the shown platform isn't finished but another one is rated. The platform that holds a shared rating shows it too, even after it moves to Replay or Playing.
- **Cover** comes from the row the card shows (custom cover first), so a platform-specific box art, such as TheGamesDB covers for Cotton, follows the shown platform. The game page shows the selected platform's cover.

### Sorting

| Sort                                                       | Value used                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Release date, Releasing soon                               | Earliest release date across the group's rows                         |
| Title                                                      | Title of the row the card shows                                       |
| Date added                                                 | `createdAt` of the row the card shows                                 |
| Review, Metacritic, How Long to Beat, time-adjusted scores | Value the card shows: its own, or another platform's when it has none |
| Priority, platform                                         | Value of the row the card shows                                       |

Price sort is Wishlist-only, so it never applies to a grouped card.

### Group by platform

- A grouped game appears under **every** platform group it has, and each copy of the card shows that group's platform.
- Group headers count rows, so Breath of the Wild counts once under Switch and once under Wii U.
- The list total counts games, so it never counts a group twice.

### Selection and bulk actions

Selecting a card selects the rows it shows: every row when unfiltered, only the matching rows when filtered.

- **Status and priority** (the app has no bulk rating) change only the row the card shows: the primary when unfiltered, or the shown match when filtered. That way, a bulk edit can't overwrite another platform's history. When a filter matched several rows of a card, they still change only the shown row; edit the others on the game page.
- **The sheet and toast say so.** With one grouped card selected, the sheet reads, for example, "Only Wii U changes for Breath of the Wild. Its other platforms stay as they are." With several: "3 of them are on more than one platform: only the platform each card shows changes." The toast adds "Other platforms unchanged." or "Shown platform only for 3 games."
- **Tags, copies, move to Wishlist, delete and the refresh actions** (metadata, How Long to Beat, review) apply to every selected row. Delete and move count both, for example "Delete 2 games (3 platforms)?". Copies only use locations that cover each row's platform, as before.
- **CSV export** writes one line per row, as today.
- **Group by platform** lists each platform of a grouped game as its own row, so there each row is selected on its own and actions apply only to the rows highlighted.
- **Row actions** (the ⋯ menu or swipe on a card): Delete, Move to Wishlist and Set tags cover every platform on the card, like the bulk versions. Delete and Move name the platforms ("Delete Hades on PC and Switch?"). When a filter left only some of a game's platforms on the card, they also say the rest stay ("Delete Hades on Switch? Its other platform stays in your Collection."). Set tags on a grouped card opens the bulk tag picker, so a tag on only some platforms starts mixed. Set status, priority and rating change only the platform the card shows, and the prompt says so ("Only PC changes. Its other platforms stay as they are."). When the card shows another platform's rating, Set rating edits it on that platform ("This changes your rating on Switch, which Wii U uses too.").

## Game page

- A **Platforms** section above Copies, styled like Copies and Series, lists every Collection row of the game (grouped or not): platform name, its status, a star with "Primary", and a check on the platform being shown. Tapping a row switches to it. It opens on the row the card shows, and appears only for games with two or more Collection platforms.
- The switcher shows each platform's status next to its name ("Switch · Completed", "Wii U · Want to Play"). This is the only place a secondary row's status appears.
- Everything below the switcher works on the selected row, exactly as today: status, rating, notes, tags, copies, price, review, compatibility, manuals, ROMs and metadata refresh.
- **Rating:** a platform using another's rating shows its source ("4 · from Switch"). On a completed or dropped platform, editing gives that platform its own rating. On any other, it edits the source, since only finished platforms get their own. The Discover page follows the same rules. Deleting or moving the only rated platform says the rest will be unrated.
- **Delete and Move to Wishlist** on the game page act on the platform being shown. For a game on more than one Collection platform they name it and say the rest stay ("Delete Hades on Switch? Its other platform stays in your Collection.").
- "Make <platform> primary", at the bottom of the section, writes the primary setting for the platform being shown.
- "Don't group this game" adds the game to the ungrouped setting. When the game is ungrouped, the option reads "Group this game".
- **Add another platform** (the ⋯ menu on a Collection game) loads the game's IGDB platforms and opens the same platform picker as search, which offers only platforms not yet in the library. After adding, the page switches to the new platform.

## Other features

- **Recommendations:** each row's own status and rating count, and a row with no status sends no signal. Ranking already filters out duplicates of the same game (`dedupeByGameId`). Backlog leaves out a platform with no status when the game is completed or dropped on another platform. A Want to Play platform still counts, as does one you picked as primary, and "don't group" games are judged per platform. A leftover Dropped placeholder therefore hides the game's other platforms until it's cleared, or one is set to Want to Play or picked as primary.
- **Series:** unchanged. The Series library index already merges a game's platforms (`series-data.service.ts`).
- **Copies validation lists:** stay per row, because validation is about a specific copy.
- **Counts:** the app has no stats page today. The list's total counts games, not rows. A future stats page would count a group once as owned, and as completed if any row is completed.
- **Views:** saved filters work unchanged, because filters keep their meaning and only how rows are combined into cards changes.
- **Import/export:** unchanged. Rows stay rows.
- **Wishlist and Discover:** no grouping.

## Implementation outline

Client only, in the existing services. No server or schema changes.

1. **Grouping helper** in `src/app/core/utils/`: build groups from Collection rows by `igdbGameId`, apply the ungrouped setting, resolve the primary (setting, then rule), and compute the earliest release date. Generalize what `series-data.service.ts` already does. Unit tests cover the cases under Test data.
2. **Settings service** for the two settings, synced like `CopySettingsService`.
3. **List filtering and sorting:** run filters on rows (`game-list-filtering.ts`), then group the surviving rows into cards, then sort cards with the rules above. Group by platform puts a card under each of its platforms.
4. **Card UI:** platform chips and the displayed-row choice.
5. **Selection and bulk actions:** map cards to rows with the rules above, and name the affected platforms in the bulk sheets and toasts.
6. **Game page:** platform switcher, make primary, don't group.
7. **E2E fixtures:** a grouped pair, an ungrouped pair and a three-way filter case.

Each step can ship on its own behind the grouping helper. Until step 3 lands, nothing is visible.

## Test data

Production Collection on 2026-12-12: **36 games on more than one platform, every one a pair (72 rows), none split across lists.** All 36 ("–" = no status; ratings from an earlier query):

| Game                                                                                                                                            | Platforms (status)                                  | Case                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------- |
| The Legend of Zelda: Breath of the Wild                                                                                                         | Switch: Completed · Wii U: –                        | Completed on secondary; you set Wii U as primary to play next |
| Bayonetta                                                                                                                                       | PC: Dropped · Xbox 360: –                           | Dropped placeholder; rule picks Xbox 360                      |
| Metal Gear Rising: Revengeance                                                                                                                  | PC: Dropped · Xbox 360: –                           | Dropped placeholder                                           |
| Mass Effect 2                                                                                                                                   | PC: Dropped · Xbox 360: –                           | Dropped placeholder                                           |
| Psychonauts                                                                                                                                     | PC: Dropped · Xbox: –                               | Dropped placeholder                                           |
| Resident Evil 6                                                                                                                                 | PC: Dropped · PS3: –                                | Dropped placeholder                                           |
| Steins;Gate                                                                                                                                     | PC: Dropped · Vita: –                               | Dropped placeholder; Vita is manual-only for copies           |
| Metal Slug                                                                                                                                      | Neo Geo AES: Completed (3.5) · PC: Dropped          | Rated primary; AES compatibility and NAS copy vs. Steam copy  |
| Metal Slug X                                                                                                                                    | Neo Geo AES: – · PC: Dropped                        | Rule picks AES                                                |
| Metal Slug 2, Metal Slug 3                                                                                                                      | Neo Geo AES: – · PC: –                              | No status on either row; tie goes to the row added first      |
| Life Is Strange                                                                                                                                 | PC: Want to Play · PS4: –                           | Rule picks PC; you set PS4 as primary                         |
| Lake                                                                                                                                            | PC: Completed · PS5: –                              | Completed on PC, console preferred                            |
| Half-Life                                                                                                                                       | PC: Completed · PS2: –                              |                                                               |
| Scribblenauts Unlimited                                                                                                                         | PC: Completed · Wii U: –                            |                                                               |
| Overcooked! 2                                                                                                                                   | Switch: Completed · PC: Replay                      | Both statuses real; Replay is a positive signal               |
| Lovers in a Dangerous Spacetime                                                                                                                 | Switch: – · PC: Replay                              | Rule picks PC                                                 |
| Sonic & All-Stars Racing Transformed                                                                                                            | Vita: Completed (2) · Xbox 360: –                   | Rating on one row                                             |
| Cotton: Fantastic Night Dreams                                                                                                                  | Neo Geo Pocket Color: Want to Play · PlayStation: – | Candidate for "don't group"                                   |
| Pocket Fighter                                                                                                                                  | PlayStation: – · WonderSwan: Want to Play           | Candidate for "don't group"                                   |
| Garou: Mark of the Wolves                                                                                                                       | Dreamcast: – · Neo Geo AES: –                       | Two non-PC platforms, no status                               |
| Sega Superstars Tennis                                                                                                                          | Wii: – · Xbox 360: –                                | Two non-PC platforms, no status                               |
| The Elder Scrolls III: Morrowind                                                                                                                | PC: – · Xbox: –                                     | No status on either row                                       |
| Bastion, Call of Duty: Modern Warfare 2, Saints Row IV, The Elder Scrolls IV: Oblivion                                                          | PC: Completed · Xbox 360: Completed                 | Completed on both rows                                        |
| Grand Theft Auto: San Andreas                                                                                                                   | PC: Completed · Xbox: Completed                     | Completed on both rows                                        |
| Destiny 2, Far Cry 4, Minecraft                                                                                                                 | PC: Completed · PS4: Completed                      | Completed on both rows                                        |
| Danganronpa: Trigger Happy Havoc, Danganronpa 2: Goodbye Despair, Danganronpa Another Episode: Ultra Despair Girls, Terraria, The Wolf Among Us | PC: Completed · Vita: Completed                     | Completed on both rows; Vita manual-only                      |

The 13 games completed on both rows show one card under Completed, with both platforms on it. They're the main check that filtering by status doesn't show a game twice.

Filter cases to cover:

- Want to Play shows Breath of the Wild (Wii U row only) and Life is Strange (PC row only).
- Completed shows Breath of the Wild (Switch row only), Overcooked! 2 (Switch only) and Metal Slug (AES only).
- Completed + Platform Wii U doesn't show Breath of the Wild.
- Dropped shows Bayonetta with only its PC row, until the placeholders are cleared.
- Platform PS4 shows Life is Strange even with PC as primary.
- Group by platform shows Metal Slug under both Neo Geo AES and PC.
- Ungrouped Cotton shows two cards.
- Completed shows Oblivion once, with both PC and Xbox 360 on the card.
- A bulk status change on an unfiltered Breath of the Wild card changes only Wii U, and the sheet says so.

## Decisions

- **2026-12-12: option B.** Keep rows, group in the UI, Collection only.
- **2026-12-12: "Don't group this game"** is a per-game choice.
- **2026-12-12: secondary rows keep real statuses.** "Primary" means the version to play next, not the only status that counts.
- **2026-12-12: filters match any row.** Every filter is checked against one row at a time, the card shows only matching rows, and there's no "include other platforms" toggle.
- **2026-12-12: sorting.** Release date uses the earliest date in the group. Title and date added use the displayed row.
- **2026-12-12: group by platform** lists the game under every platform it has.
- **2026-12-12: recommendations** stay per row.
- **2026-12-12: bulk status and priority** change only the row a card shows, and the bulk sheet and toast say so. (Simplified during build from "primary when unfiltered, every matching row when filtered".)
- **2026-12-12: sorting by review, Metacritic, How Long to Beat** and other per-row values uses the row the card shows. Price sort is Wishlist-only, so it doesn't apply.
- **2026-12-12: secondary statuses** show on the game page only, not on the card.
- **2026-12-12: "Add another platform" deferred.** Adding through search already works for a new platform.
- **2026-12-16: "Add another platform" built** as a ⋯ menu item on Collection games, reusing the search add flow.
- **2026-12-12: How Long to Beat and review fallback.** A card with no value of its own uses the primary's, then another platform's, for display and sorting. The game page keeps each platform's own values.
- **2026-12-12: platform line** is comma separated and uses custom platform names.
- **2026-12-13: row-menu tags** cover every platform on the card, like bulk tags. Tags describe the game far more often than one copy, and adding a tag overwrites nothing. Status, priority and rating from the row menu stay on the shown platform and say so. Tags for one platform are set on the game page.
- **2026-12-13: the mixed state is for editors only.** Pickers that edit several platforms show a tag on some of them as mixed. Filters keep checking one platform at a time, since that's what keeps combined filters such as Completed + Wii U correct.
- **2026-12-13: single-platform Delete and Move name the platform** whenever the game has other Collection platforms (game page, filtered card, ungrouped card), so it's clear the rest stay.
- **2026-12-17: Backlog recommendations skip finished games.** A platform with no status isn't recommended when the game is completed or dropped on another platform, because no status means a secondary copy, not a plan to play it. A platform you picked as primary is the exception: that's the version to play next.
- **2026-12-17: ratings are shared within a group.** You rate a game once, so an unrated platform uses another's rating for filters, the card and the game page. This is the one exception to filters checking a single row. Status and every other filter stay per platform.
