import type { NormalizedWebsite } from '../../../shared/igdb-websites-normalization.mjs';

export interface MetadataEnrichmentGameRow {
  igdbGameId: string;
  platformIgdbId: number;
  payload: Record<string, unknown>;
  isPeriodicRefresh: boolean;
}

export interface IgdbGameScreenshot {
  id: number | null;
  imageId: string;
  url: string;
  width: number | null;
  height: number | null;
}

export interface IgdbGameVideo {
  id: number | null;
  name: string | null;
  videoId: string;
  url: string;
}

export interface IgdbMetadataRecord {
  collections: string[];
  collectionIds: number[];
  themes: string[];
  themeIds: number[];
  keywords: string[];
  keywordIds: number[];
  screenshots: IgdbGameScreenshot[];
  videos: IgdbGameVideo[];
  websites: NormalizedWebsite[];
  steamAppId: number | null;
}

export interface MetadataEnrichmentSummary {
  scannedRows: number;
  uniqueGamesRequested: number;
  updatedRows: number;
  skippedRows: number;
  failedBatches: number;
}
