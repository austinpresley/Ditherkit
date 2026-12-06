import * as photoshop from "./photoshop";
import { getColorScheme } from "./uxp";
import type { DitherkitAPI } from "../../webview-ui/src/api-types";

export const api = {
  getStatus: photoshop.getStatus,
  fixIssue: photoshop.fixIssue,
  loadSource: photoshop.loadSource,
  renderPreview: photoshop.renderPreview,
  resetPreviewCache: photoshop.resetPreviewCache,
  renderTiles: photoshop.renderTiles,
  applyDither: photoshop.applyDither,
  ditherSelected: photoshop.ditherSelected,
  stopBatch: photoshop.stopBatch,
  importPaletteFile: photoshop.importPaletteFile,
  importPaletteFromImage: photoshop.importPaletteFromImage,
  exportPaletteFile: photoshop.exportPaletteFile,
  exportPresetsFile: photoshop.exportPresetsFile,
  importPresetsFile: photoshop.importPresetsFile,
  getSwatchColors: photoshop.getSwatchColors,
  loadPrefs: photoshop.loadPrefs,
  savePrefs: photoshop.savePrefs,
  getColorScheme,
} satisfies DitherkitAPI;
