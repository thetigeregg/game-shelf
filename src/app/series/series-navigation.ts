import type { Router } from '@angular/router';
import type { ModalController } from '@ionic/angular';

const MAX_SHEETS_TO_CLOSE = 5;

/**
 * Marks a sheet that may be closed to open a series list: game detail and the searches under it.
 * Editors (metadata, images, pickers) are not marked, so their unsaved changes are never lost.
 */
export const CLOSES_FOR_SERIES_CLASS = 'gs-closes-for-series';

/**
 * Opens a series list from wherever the user is. Game detail opens as a sheet, so open sheets are
 * closed first; nothing opens when one refuses to close (e.g. notes still saving) or is an editor.
 */
export async function openSeriesList(
  router: Router,
  modalController: ModalController,
  listId: string
): Promise<boolean> {
  // Bounded, in case a closed sheet were still reported as the top one.
  for (let attempt = 0; attempt < MAX_SHEETS_TO_CLOSE; attempt += 1) {
    const top = await modalController.getTop();
    if (!top) {
      break;
    }
    if (!top.classList.contains(CLOSES_FOR_SERIES_CLASS) || !(await top.dismiss())) {
      return false;
    }
  }
  return router.navigate(['/tabs/series', listId]);
}
