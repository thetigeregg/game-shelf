import { expect, test, type Locator, type Page } from '@playwright/test';

type ViewportMode = 'desktop' | 'mobile';

const viewportByMode: Record<ViewportMode, { width: number; height: number }> = {
  desktop: { width: 1280, height: 900 },
  mobile: { width: 390, height: 844 },
};

function isBackendProxyUrl(url: string): boolean {
  return /\/(v1|manuals)\//.test(url);
}

const backendRequestFailuresByPage = new WeakMap<Page, string[]>();

function parseOperationIdsFromSyncPushRequestBody(rawBody: string | null): string[] {
  if (typeof rawBody !== 'string' || rawBody.trim().length === 0) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object') {
      return [];
    }

    const operations = (parsed as { operations?: unknown }).operations;
    if (!Array.isArray(operations)) {
      return [];
    }

    return operations
      .map((operation) =>
        operation && typeof operation === 'object' && 'opId' in operation
          ? (operation as { opId?: unknown }).opId
          : null
      )
      .filter((opId): opId is string => typeof opId === 'string' && opId.trim().length > 0);
  } catch {
    return [];
  }
}

test.beforeEach(async ({ page }) => {
  const backendRequestFailures: string[] = [];
  backendRequestFailuresByPage.set(page, backendRequestFailures);
  page.on('requestfailed', (request) => {
    const url = request.url();
    if (!isBackendProxyUrl(url)) {
      return;
    }

    const failure = request.failure()?.errorText ?? 'unknown';
    backendRequestFailures.push(`${request.method()} ${url} :: ${failure}`);
  });

  await page.route('**/v1/sync/pull', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ cursor: new Date().toISOString(), changes: [] }),
    });
  });

  await page.route('**/v1/sync/push', async (route) => {
    const operationIds = parseOperationIdsFromSyncPushRequestBody(route.request().postData());

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        cursor: new Date().toISOString(),
        results: operationIds.map((opId) => ({ opId, status: 'applied' })),
      }),
    });
  });

  await page.route('**/v1/recommendations/similar/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.route('**/v1/recommendations/lanes**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ lanes: [] }),
    });
  });

  await page.route('**/v1/manuals/resolve**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ resolvedUrl: null }),
    });
  });
});

test.afterEach(({ page }) => {
  const backendRequestFailures = backendRequestFailuresByPage.get(page) ?? [];
  expect(backendRequestFailures, backendRequestFailures.join('\n')).toEqual([]);
});

// During Ionic's dismiss animation the alert and its backdrop stay attached and
// the backdrop keeps intercepting clicks; Ionic only applies `overlay-hidden`
// (display: none) and detaches the host once the animation finishes. Watch the
// backdrop rather than the alert host: the backdrop is the element that actually
// intercepts pointer events, and it stops being hit-testable exactly when
// `overlay-hidden` or detachment removes it. The dismiss animation can outlast
// expect.poll's 5s default, so give it the same headroom as the test timeout.
async function waitForAlertDismissed(page: Page): Promise<void> {
  const alertBackdrops = page.locator('ion-alert ion-backdrop');
  await expect
    .poll(
      async () => {
        const count = await alertBackdrops.count();
        for (let index = 0; index < count; index += 1) {
          if (await alertBackdrops.nth(index).isVisible()) {
            return true;
          }
        }
        return false;
      },
      { timeout: 15000 }
    )
    .toBe(false);
}

async function dismissVersionAlertIfPresent(page: Page): Promise<void> {
  const versionAlert = page.getByRole('alertdialog', { name: 'App Updated' });
  const okButton = page.getByRole('button', { name: 'OK' });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const visible = await versionAlert.isVisible().catch(() => false);
    if (!visible) {
      return;
    }

    await okButton.click();
    await waitForAlertDismissed(page);
  }
}

async function dismissAnyVisibleAlertIfPresent(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const alert = page.locator('ion-alert').last();
    const isVisible = await alert.isVisible().catch(() => false);

    if (!isVisible) {
      return;
    }

    const okButton = page.getByRole('button', { name: 'OK' });
    if (await okButton.isVisible().catch(() => false)) {
      await okButton.click();
      await waitForAlertDismissed(page);
      continue;
    }

    return;
  }
}

async function openFiltersMenu(page: Page): Promise<void> {
  const filtersButton = page.locator('ion-button.filters-button');
  const splitSortSelect = page.locator('app-game-filters-menu ion-select[label="Sort"]');

  const mode = await expect
    .poll(
      async () => {
        if (await filtersButton.isVisible().catch(() => false)) {
          return 'overlay';
        }

        if (await splitSortSelect.isVisible().catch(() => false)) {
          return 'split';
        }

        return 'pending';
      },
      { timeout: 10000 }
    )
    .not.toBe('pending')
    .then(() => {
      return filtersButton.isVisible().catch(() => false);
    });

  if (mode) {
    await filtersButton.click();
    await expect(page.locator('ion-menu .actions ion-button', { hasText: 'Done' })).toBeVisible();
    return;
  }

  await expect(splitSortSelect).toBeVisible();
}

async function closeFiltersMenu(page: Page): Promise<void> {
  const doneButton = page.locator('ion-menu .actions ion-button', { hasText: 'Done' });
  const hasDoneButton = await doneButton.isVisible().catch(() => false);

  if (!hasDoneButton) {
    return;
  }

  await doneButton.click();
  await expect(doneButton).toBeHidden();
}

async function openCollectionInMode(page: Page, mode: ViewportMode): Promise<void> {
  const viewport = viewportByMode[mode];
  await page.setViewportSize(viewport);
  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);
}

async function setE2eFixtureGames(
  page: Page,
  games: Array<{
    igdbGameId: string;
    platformIgdbId: number;
    title: string;
    platform?: string;
    listType?: 'collection' | 'wishlist';
    notes?: string | null;
  }>
): Promise<void> {
  await page.addInitScript(
    (payload) => {
      window.localStorage.setItem('game-shelf:e2e-fixture', JSON.stringify(payload));
    },
    { resetDb: true, games }
  );
}

async function openFirstGameDetail(page: Page, listType: 'collection' | 'wishlist'): Promise<void> {
  await page.goto(`/tabs/${listType}`);
  await dismissVersionAlertIfPresent(page);
  await dismissAnyVisibleAlertIfPresent(page);

  const firstGameRow = page.locator('app-game-list ion-item-sliding ion-item[button]').first();
  await expect(firstGameRow).toBeVisible();
  try {
    await firstGameRow.click({ timeout: 5000 });
  } catch {
    await dismissAnyVisibleAlertIfPresent(page);
    await firstGameRow.click();
  }
  await expect(page.locator('ion-modal.desktop-fullscreen-modal')).toBeVisible();
}

async function openDetailShortcuts(page: Page): Promise<void> {
  const shortcutsToggle = page.getByRole('button', { name: 'Open web shortcuts' });
  await shortcutsToggle.click();
}

async function openNotesFromDetail(page: Page): Promise<void> {
  await openDetailShortcuts(page);
  await page.getByRole('button', { name: 'Open notes editor' }).click();
}

async function closeNotesWhenSaveCompletes(notesCloseButton: Locator): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          await notesCloseButton.click({ timeout: 300 });
        } catch {
          return false;
        }

        return notesCloseButton.isVisible().catch(() => false);
      },
      { timeout: 12000, intervals: [250, 400, 600, 800, 1000] }
    )
    .toBe(false);
}

async function expectNotesCloseBlockedToast(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const savingToastVisible = await page
          .locator('ion-toast', { hasText: 'Notes are still saving. Please wait a moment.' })
          .isVisible()
          .catch(() => false);
        if (savingToastVisible) {
          return true;
        }

        return page
          .locator('ion-toast', {
            hasText: 'Notes have unsaved changes. Please wait for auto-save.',
          })
          .isVisible()
          .catch(() => false);
      },
      { timeout: 5000 }
    )
    .toBe(true);
}

async function setSingleSelectValue(
  page: Page,
  selectLabel: 'Sort' | 'Group by',
  optionLabel: string
): Promise<void> {
  const select = page.locator(`ion-menu ion-select[label="${selectLabel}"]`);
  if (!(await select.isVisible().catch(() => false))) {
    const splitSelect = page.locator(`app-game-filters-menu ion-select[label="${selectLabel}"]`);
    await splitSelect.click();
  } else {
    await select.click();
  }

  const alert = page.locator('ion-alert').last();
  await expect(alert).toBeVisible();
  await alert.getByRole('radio', { name: optionLabel }).click();
  await alert.getByRole('button', { name: 'OK' }).click();
  await waitForAlertDismissed(page);
}

async function setMultiSelectValue(
  page: Page,
  selectLabel: 'Status',
  optionLabel: string
): Promise<void> {
  const select = page.locator(`ion-menu ion-select[label="${selectLabel}"]`);
  if (!(await select.isVisible().catch(() => false))) {
    const splitSelect = page.locator(`app-game-filters-menu ion-select[label="${selectLabel}"]`);
    await splitSelect.click();
  } else {
    await select.click();
  }

  const alert = page.locator('ion-alert').last();
  await expect(alert).toBeVisible();
  await alert.getByRole('checkbox', { name: optionLabel }).click();
  await alert.getByRole('button', { name: 'OK' }).click();
  await waitForAlertDismissed(page);
}

async function expectPersistedFilterControls(page: Page): Promise<void> {
  const sortSelect = page.locator('app-game-filters-menu ion-select[label="Sort"]');
  const groupBySelect = page.locator('app-game-filters-menu ion-select[label="Group by"]');
  const hltbMinInput = page.locator(
    'app-game-filters-menu ion-input[label="HLTB main min (hours)"]'
  );
  const releaseDateFrom = page.locator(
    'app-game-filters-menu ion-datetime[id$="release-date-from"]'
  );

  await expect
    .poll(async () =>
      sortSelect.evaluate((element) => String((element as { value: unknown }).value))
    )
    .toBe('title:desc');
  await expect
    .poll(async () =>
      groupBySelect.evaluate((element) => String((element as { value: unknown }).value))
    )
    .toBe('genre');
  await expect
    .poll(async () =>
      hltbMinInput.evaluate((element) => String((element as { value: unknown }).value))
    )
    .toBe('12.5');
  await expect
    .poll(async () =>
      releaseDateFrom.evaluate((element) => String((element as { value: unknown }).value))
    )
    .toBe('2020-01-01');
}

async function triggerReviewRefreshFromExternalMetadata(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Game detail actions' }).click();
  await page.locator('ion-popover ion-item', { hasText: 'External metadata' }).click();

  const externalModal = page.locator('ion-modal').filter({ hasText: 'External Metadata' }).first();
  await expect(externalModal).toBeVisible();
  await externalModal.locator('ion-item', { hasText: 'Refresh data' }).click();

  const alert = page.locator('ion-alert').last();
  await expect(alert).toBeVisible();
  await alert.getByRole('radio', { name: 'Review' }).click();
  await alert.getByRole('button', { name: 'OK' }).click();
  await waitForAlertDismissed(page);
}

async function expectUiUpdatedFilterControls(page: Page): Promise<void> {
  const sortSelect = page.locator('app-game-filters-menu ion-select[label="Sort"]');
  const groupBySelect = page.locator('app-game-filters-menu ion-select[label="Group by"]');
  const statusSelect = page.locator('app-game-filters-menu ion-select[label="Status"]');

  await expect
    .poll(async () =>
      sortSelect.evaluate((element) => String((element as { value: unknown }).value))
    )
    .toBe('releaseDate:desc');
  await expect
    .poll(async () =>
      groupBySelect.evaluate((element) => String((element as { value: unknown }).value))
    )
    .toBe('publisher');
  await expect
    .poll(async () =>
      statusSelect.evaluate((element) => JSON.stringify((element as { value: unknown }).value))
    )
    .toContain('playing');
}

test('collection page loads core controls', async ({ page }) => {
  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);

  await expect(page.locator('ion-title .page-title', { hasText: 'Collection' })).toBeVisible();
  await expect(page.getByPlaceholder('Search collection')).toBeVisible();
  const hasFiltersButton = await page
    .locator('ion-button.filters-button')
    .isVisible()
    .catch(() => false);

  if (hasFiltersButton) {
    await expect(page.locator('ion-fab-button[color=\"primary\"]')).toBeVisible();
  } else {
    await expect(page.locator('app-game-filters-menu ion-select[label=\"Sort\"]')).toBeVisible();
  }
});

test('filter menu shows reset and done on same row', async ({ page }) => {
  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);

  const filtersButton = page.locator('ion-button.filters-button');
  const hasFiltersButton = await filtersButton.isVisible().catch(() => false);

  if (hasFiltersButton) {
    await filtersButton.click();
  }

  const reset = page.locator('app-game-filters-menu .actions ion-button', { hasText: 'Reset' });
  const done = page.locator('ion-menu .actions ion-button', { hasText: 'Done' });

  await expect(reset).toBeVisible();
  if (!(await done.isVisible().catch(() => false))) {
    return;
  }

  const [resetBox, doneBox] = await Promise.all([reset.boundingBox(), done.boundingBox()]);
  expect(resetBox).not.toBeNull();
  expect(doneBox).not.toBeNull();

  if (!resetBox || !doneBox) {
    return;
  }

  expect(Math.abs(resetBox.y - doneBox.y)).toBeLessThan(8);
});

test('mobile viewport uses overlay filters menu and Done closes it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);

  await expect(page.locator('ion-split-pane.list-page-split-pane')).toHaveCount(0);

  await openFiltersMenu(page);
  await closeFiltersMenu(page);
});

test('desktop renders split pane while mobile does not render split pane', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);
  const splitPane = page.locator('ion-split-pane.list-page-split-pane');
  await expect(splitPane).toHaveCount(1);
  const wideViewportVisible = await splitPane.evaluate(
    (element) => (element as { visible: boolean }).visible
  );
  expect(wideViewportVisible).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(splitPane).toHaveCount(0);
  await expect(page.locator('ion-tab-bar[slot="bottom"]')).toBeVisible();
});

for (const mode of ['desktop', 'mobile'] as const) {
  test(`collection search input updates and clears (${mode})`, async ({ page }) => {
    await openCollectionInMode(page, mode);
    const searchbar = page.getByPlaceholder('Search collection');
    await expect(searchbar).toBeVisible();
    await searchbar.fill('metroid');
    await expect(searchbar).toHaveValue('metroid');

    await searchbar.fill('');
    await expect(searchbar).toHaveValue('');
  });

  test(`collection filter sort persists after reload (${mode})`, async ({ page }) => {
    await openCollectionInMode(page, mode);
    await openFiltersMenu(page);
    await setSingleSelectValue(page, 'Sort', 'Release date ↓');
    await closeFiltersMenu(page);

    await page.reload();
    await dismissVersionAlertIfPresent(page);
    await openFiltersMenu(page);

    const sortSelect = page.locator('app-game-filters-menu ion-select[label="Sort"]');
    await expect
      .poll(async () =>
        sortSelect.evaluate((element) => String((element as { value: unknown }).value))
      )
      .toBe('releaseDate:desc');
  });

  test(`collection does not render inline detail pane by default (${mode})`, async ({ page }) => {
    await openCollectionInMode(page, mode);
    await expect(page.locator('app-game-list app-game-detail-content')).toHaveCount(0);
  });
}

test('settings page shows metadata validator and import export entries', async ({ page }) => {
  await page.goto('/settings');
  await dismissVersionAlertIfPresent(page);

  await expect(page.locator('ion-list-header', { hasText: 'Theme' })).toBeVisible();
  await expect(page.locator('ion-list-header', { hasText: 'Data' })).toBeVisible();
  await expect(page.locator('ion-item', { hasText: 'Metadata Validator' })).toBeVisible();
  await expect(page.locator('ion-list-header', { hasText: 'Import/Export' })).toBeVisible();
  await expect(page.locator('ion-item', { hasText: 'Export CSV' })).toBeVisible();
  await expect(page.locator('ion-item', { hasText: 'Import CSV' })).toBeVisible();
  await expect(page.locator('ion-item', { hasText: 'Import MGC CSV' })).not.toBeVisible();
});

test('restores persisted sort/group/filter controls after reload', async ({ page }) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, JSON.stringify(value));
    },
    {
      key: 'game-shelf:preferences:collection',
      value: {
        filters: {
          sortField: 'platform',
          sortDirection: 'desc',
          platform: [],
          collections: [],
          developers: [],
          franchises: [],
          publishers: [],
          gameTypes: [],
          genres: [],
          statuses: ['playing'],
          tags: [],
          ratings: [],
          hltbMainHoursMin: 12.5,
          hltbMainHoursMax: null,
          releaseDateFrom: '2020-01-01',
          releaseDateTo: null,
        },
        groupBy: 'genre',
        // Legacy top-level fields are written by the app and retained for compatibility.
        sortField: 'platform',
        sortDirection: 'desc',
      },
    }
  );

  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);

  await openFiltersMenu(page);
  await expectPersistedFilterControls(page);

  await page.reload();
  await dismissVersionAlertIfPresent(page);

  await openFiltersMenu(page);
  await expectPersistedFilterControls(page);
});

test('persists sort/group/filter changes made from UI after reload', async ({ page }) => {
  await page.goto('/tabs/collection');
  await dismissVersionAlertIfPresent(page);

  await openFiltersMenu(page);

  await setSingleSelectValue(page, 'Sort', 'Release date ↓');
  await setSingleSelectValue(page, 'Group by', 'Publisher');
  await setMultiSelectValue(page, 'Status', 'Playing');

  await closeFiltersMenu(page);
  await page.reload();
  await dismissVersionAlertIfPresent(page);

  await openFiltersMenu(page);
  await expectUiUpdatedFilterControls(page);
});

test('persists sort/group/filter changes on wishlist after reload', async ({ page }) => {
  await page.goto('/tabs/wishlist');
  await dismissVersionAlertIfPresent(page);

  await openFiltersMenu(page);

  await setSingleSelectValue(page, 'Sort', 'Release date ↓');
  await setSingleSelectValue(page, 'Group by', 'Publisher');
  await setMultiSelectValue(page, 'Status', 'Playing');

  await closeFiltersMenu(page);
  await page.reload();
  await dismissVersionAlertIfPresent(page);

  await openFiltersMenu(page);
  await expectUiUpdatedFilterControls(page);
});

test('collection detail shows notes shortcut while wishlist detail hides it', async ({ page }) => {
  await page.setViewportSize(viewportByMode.desktop);
  await setE2eFixtureGames(page, [
    {
      igdbGameId: '900001',
      platformIgdbId: 130,
      title: 'E2E Collection Game',
      listType: 'collection',
    },
    { igdbGameId: '900002', platformIgdbId: 130, title: 'E2E Wishlist Game', listType: 'wishlist' },
  ]);

  await openFirstGameDetail(page, 'collection');
  await openDetailShortcuts(page);
  await expect(page.getByRole('button', { name: 'Open notes editor' })).toBeVisible();
  await page.getByRole('button', { name: 'Close game details' }).click();
  await expect(page.locator('ion-modal.desktop-fullscreen-modal')).toBeHidden();

  await openFirstGameDetail(page, 'wishlist');
  await openDetailShortcuts(page);
  await expect(page.getByRole('button', { name: 'Open notes editor' })).toHaveCount(0);
});

test('mobile notes modal blocks close while dirty and closes after autosave', async ({ page }) => {
  await page.setViewportSize(viewportByMode.mobile);
  await setE2eFixtureGames(page, [
    {
      igdbGameId: '900011',
      platformIgdbId: 130,
      title: 'E2E Mobile Notes Game',
      listType: 'collection',
    },
  ]);
  await openFirstGameDetail(page, 'collection');
  await openNotesFromDetail(page);

  const notesCloseButton = page.getByRole('button', { name: 'Close', exact: true });
  await expect(notesCloseButton).toBeVisible();

  const editor = page.locator('tiptap-editor.detail-note-editor .tiptap.ProseMirror');
  await editor.click();
  await page.keyboard.type('Unsaved mobile note change');

  await notesCloseButton.click();
  await expect(notesCloseButton).toBeVisible();
  await expectNotesCloseBlockedToast(page);

  await closeNotesWhenSaveCompletes(notesCloseButton);
});

test('desktop notes pane blocks notes/detail close while dirty and allows close after autosave', async ({
  page,
}) => {
  await page.setViewportSize(viewportByMode.desktop);
  await setE2eFixtureGames(page, [
    {
      igdbGameId: '900021',
      platformIgdbId: 130,
      title: 'E2E Desktop Notes Game',
      listType: 'collection',
    },
  ]);
  await openFirstGameDetail(page, 'collection');
  await openNotesFromDetail(page);

  const notesCloseButton = page.getByRole('button', { name: 'Close', exact: true });
  await expect(notesCloseButton).toBeVisible();

  const editor = page.locator('tiptap-editor.detail-note-editor .tiptap.ProseMirror');
  await editor.click();
  await page.keyboard.type('Unsaved desktop note change');

  await notesCloseButton.click();
  await expect(notesCloseButton).toBeVisible();

  await page.getByRole('button', { name: 'Close game details' }).click();
  await expect(page.locator('ion-modal.desktop-fullscreen-modal')).toBeVisible();

  await closeNotesWhenSaveCompletes(notesCloseButton);
});

test('routes review refresh to Metacritic for supported platforms', async ({ page }) => {
  await page.setViewportSize(viewportByMode.desktop);
  await setE2eFixtureGames(page, [
    {
      igdbGameId: '910001',
      platformIgdbId: 21,
      title: 'E2E Supported Review Route',
      platform: 'Wii',
      listType: 'collection',
    },
  ]);

  let mobygamesRequestCount = 0;
  await page.route('**/v1/mobygames/search**', async (route) => {
    mobygamesRequestCount += 1;
    await route.fulfill({ status: 200, json: { games: [] } });
  });
  await page.route('**/v1/metacritic/search**', async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        item: {
          metacriticScore: 90,
          metacriticUrl: 'https://www.metacritic.com/game/e2e-supported-review-route/',
        },
      },
    });
  });

  await openFirstGameDetail(page, 'collection');
  const metacriticRequestPromise = page.waitForRequest((request) => {
    return (
      request.url().includes('/v1/metacritic/search') && request.url().includes('platformIgdbId=21')
    );
  });

  await triggerReviewRefreshFromExternalMetadata(page);

  await metacriticRequestPromise;
  expect(mobygamesRequestCount).toBe(0);
});

test('routes review refresh to MobyGames for unsupported platforms', async ({ page }) => {
  await page.setViewportSize(viewportByMode.desktop);
  await setE2eFixtureGames(page, [
    {
      igdbGameId: '910002',
      platformIgdbId: 29,
      title: 'E2E Unsupported Review Route',
      platform: 'Genesis',
      listType: 'collection',
    },
  ]);

  let metacriticRequestCount = 0;
  await page.route('**/v1/metacritic/search**', async (route) => {
    metacriticRequestCount += 1;
    await route.fulfill({
      status: 200,
      json: {
        item: {
          metacriticScore: 0,
          metacriticUrl: null,
        },
      },
    });
  });
  await page.route('**/v1/mobygames/search**', async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        games: [
          {
            title: 'E2E Unsupported Review Route',
            release_date: '1992-03-20',
            platforms: [{ name: 'Genesis' }],
            moby_score: 83,
            moby_url: 'https://www.mobygames.com/game/910002/e2e-unsupported-review-route/',
          },
        ],
      },
    });
  });

  await openFirstGameDetail(page, 'collection');
  const mobygamesRequestPromise = page.waitForRequest((request) => {
    if (!request.url().includes('/v1/mobygames/search')) {
      return false;
    }

    const url = new URL(request.url());
    const platformParam = url.searchParams.get('platform');
    return typeof platformParam === 'string' && /^\d+$/.test(platformParam);
  });

  await triggerReviewRefreshFromExternalMetadata(page);

  await mobygamesRequestPromise;
  expect(metacriticRequestCount).toBe(0);
});

test.describe('touch input', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('switching More Like This segments does not click the row that moves under the finger', async ({
    page,
  }) => {
    await page.setViewportSize(viewportByMode.mobile);
    await page.route('**/v1/recommendations/similar/**', async (route) => {
      const isDiscovery = route.request().url().includes('DISCOVERY');
      if (isDiscovery) {
        // Hold the one-line loading row on screen: it is what shortens the page.
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }

      const ids = isDiscovery ? [] : ['900022', '900023'];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          runtimeMode: 'NEUTRAL',
          source: { igdbGameId: '900021', platformIgdbId: 130 },
          items: ids.map((igdbGameId) => ({
            igdbGameId,
            platformIgdbId: 130,
            similarity: 0.8,
            reasons: {},
          })),
          page: { offset: 0, limit: 20, hasMore: false, nextOffset: null },
        }),
      });
    });
    await setE2eFixtureGames(page, [
      { igdbGameId: '900021', platformIgdbId: 130, title: 'E2E Segment A', listType: 'collection' },
      { igdbGameId: '900022', platformIgdbId: 130, title: 'E2E Segment B', listType: 'collection' },
      { igdbGameId: '900023', platformIgdbId: 130, title: 'E2E Segment C', listType: 'collection' },
    ]);
    await openFirstGameDetail(page, 'collection');

    const detail = page.locator('ion-modal.desktop-fullscreen-modal app-game-detail-content');
    const discoverSegment = detail.locator('ion-segment-button', { hasText: 'Discover Related' });
    await expect(detail.locator('app-similar-game-tile').first()).toBeVisible();

    // At the end of the page, losing height pulls the rows above down under the finger. Content
    // above is still laying out, so keep scrolling until the end stops moving.
    const readScroll = () =>
      detail.evaluate(async (element) => {
        const content = element.closest('ion-content') as HTMLIonContentElement;
        const scroller = await content.getScrollElement();
        return { top: scroller.scrollTop, max: scroller.scrollHeight - scroller.clientHeight };
      });
    const scrollToEnd = () =>
      detail.evaluate(async (element) => {
        const content = element.closest('ion-content') as HTMLIonContentElement;
        const scroller = await content.getScrollElement();
        scroller.scrollTop = scroller.scrollHeight;
        return scroller.scrollTop;
      });
    let previousEnd = -1;
    await expect
      .poll(
        async () => {
          const end = await scrollToEnd();
          const settled = end > 0 && end === previousEnd;
          previousEnd = end;
          return settled;
        },
        { intervals: [500] }
      )
      .toBe(true);

    await page.evaluate(() => {
      window.addEventListener(
        'click',
        (event) => {
          const row = (event.target as Element).closest('ion-item, ion-segment-button');
          document.body.dataset['e2eClickedRow'] = row?.textContent.trim() ?? 'none';
        },
        { capture: true, once: true }
      );
    });

    // A trial tap waits out the modal's slide-in, so the measured position is final.
    await discoverSegment.tap({ trial: true });
    await scrollToEnd();
    const before = await readScroll();
    expect(before.max - before.top).toBeLessThan(2);
    const box = await discoverSegment.boundingBox();
    if (!box) {
      throw new Error('Discover Related segment is not laid out');
    }
    // Hold like a finger does. An instant tap() gets its click in before the page reflows, which
    // hides the bug.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await page.waitForTimeout(80);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect(detail.getByText('Loading discovery suggestions...')).toBeVisible();
    // Guards the setup: if the page did not snap up, this test could not catch the bug.
    expect((await readScroll()).top).toBeLessThan(before.top - 50);
    await expect(page.locator('body')).toHaveAttribute('data-e2e-clicked-row', 'Discover Related');
  });
});
