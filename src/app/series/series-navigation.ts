import type { Router } from '@angular/router';
import type { ModalController } from '@ionic/angular';

const MAX_SHEETS_TO_CLOSE = 5;

/**
 * Opens a series list from wherever the user is. Game detail opens as a sheet, so open sheets are
 * closed first; nothing opens when one refuses to close (e.g. notes still saving).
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
    if (!(await top.dismiss())) {
      return false;
    }
  }
  return router.navigate(['/tabs/series', listId]);
}
