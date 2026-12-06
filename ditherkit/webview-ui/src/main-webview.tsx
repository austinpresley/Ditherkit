import { Component, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import {
  ChevronDownIcon, ColorField, fitScale as fitStageScale, Dialog, LevelsControl, Menu, Panel, PluginHeader, PresetsIcon, PreviewStage, Progress, Section, SettingsIcon,
  Select, Slider, StageBar, StatusLine, SwatchStrip, Tabs, Toast, Toggle, resolveTheme,
  type MenuItem,
} from "@andreihuyoa/workbench";
import { ALGORITHMS, FAMILIES, PALETTES, algorithmInfo, mergeNearDuplicates, parseHex, toHex, type ColorMode, type EdgeStyle, type Family } from "@andreihuyoa/dither-engine";
import {
  BUILT_IN_PRESETS, DEFAULT_PREFS, DEFAULT_SETTINGS, MAX_AUTO_COLORS, MAX_PALETTE_COLORS, OUTPUTS, PRINT_RESOLUTIONS,
  checkPresetLibrary, mergeUserPresets, normalizePaletteColors, normalizePrefs, normalizeSettings, outputRestriction, paletteHex, parsePresetFile,
  renameUserPresets, summarize, togglePaletteMute,
  ZOOM_STEPS, type DitherSettings, type Output, type Preset, type Prefs, type Source, type Zoom,
} from "../../src/shared/settings";
import { version as VERSION } from "../../package.json";
import type { DitherkitAPI, SourceInfo, Status } from "./api-types";

const MODES: { id: ColorMode; label: string }[] = [
  { id: "mono", label: "Mono" }, { id: "tone", label: "Tone" }, { id: "indexed", label: "Indexed" }, { id: "rgb", label: "RGB" },
];
const EDGES: { id: EdgeStyle; label: string }[] = [{ id: "crisp", label: "Crisp" }, { id: "soft", label: "Soft" }, { id: "rounded", label: "Rounded" }];
const SOURCES: { id: Source; label: string }[] = [{ id: "layer", label: "Active layer" }, { id: "merged", label: "Visible" }];
const CELL_FAMILIES: Family[] = ["halftone", "mosaic", "modulation"];
const ANGLES = [0, 15, 22.5, 45, 75, 90];
type DitherAction = "apply" | "batch";
type Capture = { kind: Source; pending: boolean; info: SourceInfo | null; status: Status | null };
type Preview = NonNullable<Awaited<ReturnType<DitherkitAPI["renderPreview"]>>> & { zoom: Zoom; auto: boolean };

/** Runs an async job with the latest argument only: calls made while one runs collapse into one follow-up. */
function useLatest<T>(job: (arg: T) => Promise<void>) {
  const state = useRef<{ running: boolean; pending: { arg: T } | null }>({ running: false, pending: null });
  const jobRef = useRef(job);
  jobRef.current = job;
  return useCallback((arg: T) => {
    const st = state.current;
    st.pending = { arg };
    if (st.running) return;
    st.running = true;
    (async () => {
      while (st.pending) {
        const { arg: next } = st.pending;
        st.pending = null;
        try { await jobRef.current(next); } catch { /* reported by the job */ }
      }
      st.running = false;
    })();
  }, []);
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error:\s*/, "");

class PanelBoundary extends Component<{ api: DitherkitAPI }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render(): ReactElement {
    if (!this.state.failed) return <DitherkitPanel api={this.props.api} />;
    return (
      <Panel theme="instrument-dark" tone="dark">
        <PluginHeader name="Ditherkit" version={VERSION} />
        <div className="wb-stage-empty" role="alert">Ditherkit couldn't display the panel.</div>
        <button className="wb-btn" onClick={() => this.setState({ failed: false })}>Retry</button>
      </Panel>
    );
  }
}

export function App({ api }: { api: DitherkitAPI }): ReactElement {
  return <PanelBoundary api={api} />;
}

function DitherkitPanel({ api }: { api: DitherkitAPI }): ReactElement {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const presetsRef = useRef(prefs.presets);
  const [initialSource, setInitialSource] = useState<Source | null>(null);
  const [hostTheme, setHostTheme] = useState("dark");
  const captureRef = useRef<Capture>({ kind: DEFAULT_PREFS.source, pending: true, info: null, status: null });
  const [{ info: source, status, pending: refreshing }, setCapture] = useState(captureRef.current);
  const [sourceError, setSourceError] = useState<string>("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const beforeCache = useRef<{ key: string; url: string } | null>(null);
  const [vp, setVp] = useState<{ zoom: Zoom; cx: number | null; cy: number | null }>({ zoom: "fit", cx: null, cy: null });
  const vpRef = useRef(vp);
  const stageSize = useRef({ w: 276, h: 180 });
  const toolrow = useRef<HTMLDivElement>(null);
  const [tiles, setTiles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [lastMs, setLastMs] = useState<number | null>(null);
  const [working, setWorking] = useState("");
  const operation = useRef<DitherAction | "fix" | null>(null);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const [menu, setMenu] = useState<"settings" | "presets" | "output" | null>(null);
  const [dialog, setDialog] = useState<null | { kind: "preflight"; action: DitherAction | null } | { kind: "hex"; index: number; value: string } | { kind: "preset"; name: string } | { kind: "manage"; presets: Preset[]; names: string[] }>(null);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [marked, setMarked] = useState<number[]>([]);

  const s = prefs.settings;
  const settingsRef = useRef(s);
  const palette = paletteHex(s, preview?.auto ? preview.palette : null);

  const { theme, tone } = resolveTheme(prefs.appearance, hostTheme);
  const family = algorithmInfo(s.algorithm).family;
  const sum = useMemo(() => summarize(s), [s]);
  const fail = useCallback((e: unknown) => setToast({ message: errMsg(e), error: true }), []);

  // ---------------------------------------------------------------- persistence

  const initialPrefs = useRef(DEFAULT_PREFS);
  const prefsWritable = useRef(false);
  useEffect(() => {
    let active = true;
    const load = async () => {
      let next = DEFAULT_PREFS;
      let writable = false;
      try {
        const json = await api.loadPrefs();
        if (json !== null) next = normalizePrefs(JSON.parse(json));
        writable = true;
      } catch (e) {
        if (active) fail(`Couldn't load saved preferences. ${errMsg(e)} Preference changes apply to this session only.`);
      }
      if (!active) return;
      prefsWritable.current = writable;
      initialPrefs.current = next;
      presetsRef.current = next.presets;
      settingsRef.current = next.settings;
      setPrefs(next);
      setInitialSource(next.source);
    };
    void load();
    api.getColorScheme().then((c) => { if (active) setHostTheme(c.theme); }).catch(() => {});
    const onTheme = (e: Event) => setHostTheme((e as CustomEvent<string>).detail);
    window.addEventListener("host-theme", onTheme);
    return () => { active = false; window.removeEventListener("host-theme", onTheme); };
  }, [api, fail]);

  const savePrefs = useLatest<Prefs>(async (next) => {
    try { await api.savePrefs(JSON.stringify(next)); }
    catch (e) { fail(`Couldn't save preferences. ${errMsg(e)}`); }
  });
  useEffect(() => {
    if (initialSource === null || !prefsWritable.current || prefs === initialPrefs.current) return;
    const t = setTimeout(() => savePrefs(prefs), 300);
    return () => clearTimeout(t);
  }, [prefs, initialSource, savePrefs]);

  const setPref = <K extends keyof Prefs>(key: K, value: Prefs[K]) => setPrefs((p) => ({ ...p, [key]: value }));

  // ---------------------------------------------------------------- rendering

  const previewRequest = useRef(0);
  const previewTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const renderPreview = useLatest<number>(async (request) => {
    const capture = captureRef.current;
    if (!capture.info || request !== previewRequest.current || operation.current) return;
    const viewport = vpRef.current;
    const settings = settingsRef.current;
    try {
      const r = await api.renderPreview(settings, {
        ...viewport, width: stageSize.current.w, height: stageSize.current.h,
      }, capture.info.revision);
      if (!r || capture !== captureRef.current) return;
      const { x, y, w, h, scale } = r.view;
      const key = `${x},${y},${w},${h},${scale},${r.width},${r.height}`;
      // Keep the original from a superseded result in case the next response omits it for the same crop.
      if (r.beforeUrl) beforeCache.current = { key, url: r.beforeUrl };
      if (request !== previewRequest.current) return;
      setPreview({
        ...r, zoom: viewport.zoom, auto: settings.mode === "indexed" && settings.paletteId === "auto",
        beforeUrl: beforeCache.current?.key === key ? beforeCache.current.url : null,
      });
    } catch (e) {
      if (request === previewRequest.current) fail(e);
    } finally {
      if (request === previewRequest.current) setBusy(false);
    }
  });

  const requestPreview = useCallback((delay = 0) => {
    clearTimeout(previewTimer.current);
    const request = ++previewRequest.current;
    if (!captureRef.current.info || operation.current) return;
    setBusy(true);
    if (delay) previewTimer.current = setTimeout(() => renderPreview(request), delay);
    else renderPreview(request);
  }, [renderPreview]);

  const tilesTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tilesRequest = useRef(0);
  const renderTiles = useLatest<number>(async (request) => {
    const capture = captureRef.current;
    if (!capture.info || request !== tilesRequest.current || operation.current) return;
    const st = settingsRef.current;
    const ids = ALGORITHMS.filter((a) => a.family === algorithmInfo(st.algorithm).family).map((a) => a.id);
    try {
      const out = await api.renderTiles(st, ids, capture.info.revision);
      if (request === tilesRequest.current) setTiles(Object.fromEntries(out.map((o) => [o.id, o.url])));
    } catch { /* tiles are decoration */ }
  });

  const requestTiles = useCallback((delay = 0) => {
    clearTimeout(tilesTimer.current);
    const request = ++tilesRequest.current;
    if (!captureRef.current.info || operation.current) return;
    if (delay) tilesTimer.current = setTimeout(() => renderTiles(request), delay);
    else renderTiles(request);
  }, [renderTiles]);

  /** Updates settings and re-renders the panel preview. */
  const updateSettings = (next: DitherSettings, tilesDelay?: number) => {
    settingsRef.current = next;
    setPrefs((p) => ({ ...p, settings: next, family: algorithmInfo(next.algorithm).family }));
    requestPreview();
    if (tilesDelay !== undefined) requestTiles(tilesDelay);
  };
  const set = (patch: Partial<DitherSettings>) => {
    if (captureRef.current.pending || operation.current) return;
    const current = settingsRef.current;
    const next = normalizeSettings({ ...current, ...patch });
    const changedFamily = algorithmInfo(next.algorithm).family !== algorithmInfo(current.algorithm).family;
    const onlyPattern = Object.keys(patch).length === 1 && "algorithm" in patch;
    updateSettings(next, changedFamily ? 0 : onlyPattern ? undefined : 250);
  };
  const slide = (key: keyof DitherSettings) => ({
    onChange: (v: number) => set({ [key]: v } as Partial<DitherSettings>),
  });

  // ---------------------------------------------------------------- document and source

  const captureSource = useLatest<{ request: Capture; checkFor?: "current" | number }>(async ({ request, checkFor }) => {
    if (request !== captureRef.current || operation.current) return;
    let status: Status | null = null;
    let info: Capture["info"] = null;
    let error = "";
    try {
      status = await api.getStatus(request.kind);
      if (request !== captureRef.current) return;
      if (status.ready) {
        const loaded = await api.loadSource(request.kind, status.documentId);
        if (typeof loaded.revision !== "number" || !Number.isSafeInteger(loaded.revision)) {
          throw new Error("Photoshop didn't provide a source revision. Refresh the preview and try again.");
        }
        info = loaded;
      } else if (status.hasDoc) {
        error = "Run the document check to preview this source.";
      }
    } catch (e) {
      error = errMsg(e);
    }
    if (request !== captureRef.current) return;
    const current: Capture = { kind: request.kind, pending: false, info, status };
    captureRef.current = current;
    setCapture(current);
    setSourceError(error);
    if (status?.hasDoc && checkFor !== undefined && (checkFor === "current" || checkFor === status.documentId)) {
      setDialog({ kind: "preflight", action: null });
    }
    requestPreview();
    requestTiles();
  });

  const captureTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const refreshSource = useCallback((kind: Source, delay = 0, checkFor?: "current" | number) => {
    clearTimeout(captureTimer.current);
    clearTimeout(previewTimer.current);
    clearTimeout(tilesTimer.current);
    previewRequest.current++;
    tilesRequest.current++;
    const request: Capture = { kind, pending: true, info: null, status: null };
    captureRef.current = request;
    beforeCache.current = null;
    const fit = { zoom: "fit" as const, cx: null, cy: null };
    vpRef.current = fit;
    setVp(fit);
    setCapture(request);
    setSourceError("");
    setPreview(null);
    setTiles({});
    setBusy(false);
    setMarked([]);
    setDialog((current) => current?.kind === "preflight" || current?.kind === "hex" ? null : current);
    if (operation.current) return;
    if (delay) captureTimer.current = setTimeout(() => captureSource({ request, checkFor }), delay);
    else captureSource({ request, checkFor });
  }, [captureSource]);

  useEffect(() => {
    if (initialSource === null) return;
    const onChange = () => refreshSource(captureRef.current.kind, 300);
    const onProgress = (e: Event) => {
      if (operation.current === "batch") setBatch((e as CustomEvent<{ done: number; total: number }>).detail);
    };
    window.addEventListener("document-changed", onChange);
    window.addEventListener("batch-progress", onProgress);
    refreshSource(initialSource);
    return () => {
      clearTimeout(captureTimer.current);
      clearTimeout(previewTimer.current);
      clearTimeout(tilesTimer.current);
      captureRef.current = { ...captureRef.current, pending: true, info: null, status: null };
      previewRequest.current++;
      tilesRequest.current++;
      window.removeEventListener("document-changed", onChange);
      window.removeEventListener("batch-progress", onProgress);
    };
  }, [initialSource, refreshSource]);

  const changeSource = (kind: Source) => {
    if (initialSource === null || operation.current || kind === captureRef.current.kind) return;
    refreshSource(kind);
    setPrefs((p) => ({ ...p, source: kind, output: outputRestriction(kind, p.output) ? "layer" : p.output }));
  };

  // ---------------------------------------------------------------- preview navigation

  /** How many CSS pixels one document pixel takes up in the stage right now. */
  // Same formula the stage uses to draw the Fit view, converted to document pixels.
  const fitScale = preview?.zoom === "fit"
    ? fitStageScale(stageSize.current, preview.width, preview.height) * preview.view.scale
    : null;
  const currentScale = vp.zoom === "fit" ? fitScale ?? 1 : vp.zoom;

  const navigate = (next: { zoom: Zoom; cx: number | null; cy: number | null }) => {
    if (!captureRef.current.info || operation.current) return;
    vpRef.current = next;
    setVp(next);
    requestPreview();
  };

  /** Zooms to `zoom`, keeping the document point under (fx, fy) of the current image where it is. */
  const zoomTo = (zoom: Zoom, anchor?: { fx: number; fy: number }, centerOnAnchor = false) => {
    if (zoom === "fit") return navigate({ zoom, cx: null, cy: null });
    const v = preview?.view;
    if (!v || !anchor) return navigate({ zoom, cx: vpRef.current.cx, cy: vpRef.current.cy });
    const docX = v.x + anchor.fx * v.w, docY = v.y + anchor.fy * v.h;
    if (centerOnAnchor) return navigate({ zoom, cx: docX, cy: docY });
    const cw = stageSize.current.w / zoom, ch = stageSize.current.h / zoom;
    navigate({ zoom, cx: docX + (0.5 - anchor.fx) * cw, cy: docY + (0.5 - anchor.fy) * ch });
  };
  const zoomIn = ZOOM_STEPS.find((z) => z > currentScale + 1e-6);
  const zoomOutStep = [...ZOOM_STEPS].reverse().find((z) => z < currentScale - 1e-6);
  // Zooming out to a size where the whole layer already fits goes to Fit instead.
  const fitsWhole = (z: number) => !source || z * Math.max(source.width / stageSize.current.w, source.height / stageSize.current.h) <= 1;
  const zoomOutTarget: Zoom | undefined =
    vp.zoom === "fit" ? undefined : zoomOutStep !== undefined && !fitsWhole(zoomOutStep) ? zoomOutStep : "fit";

  const pan = (dx: number, dy: number) => {
    if (vp.zoom === "fit" || !preview || preview.zoom !== vp.zoom) return;
    const v = preview.view;
    const cx = (vpRef.current.cx ?? v.x + v.w / 2) - dx / vp.zoom;
    const cy = (vpRef.current.cy ?? v.y + v.h / 2) - dy / vp.zoom;
    navigate({ zoom: vp.zoom, cx, cy });
  };

  const onStageResize = (w: number, h: number) => {
    if (Math.abs(w - stageSize.current.w) < 2 && Math.abs(h - stageSize.current.h) < 2) return;
    stageSize.current = { w, h };
    if (vpRef.current.zoom !== "fit") requestPreview(150);
    else setVp({ ...vpRef.current });
  };

  // ---------------------------------------------------------------- apply

  const runDither = async (action: DitherAction, skipCheck = false) => {
    const { pending, kind, status, info } = captureRef.current;
    if (operation.current || pending || !status?.hasDoc) return;
    const restriction = outputRestriction(kind, prefs.output, action === "batch");
    if (restriction) { fail(restriction); return; }
    if (action === "batch" && (kind !== "layer" || status.selectedCount < 2)) return;
    if (!status.ready || (!skipCheck && prefs.checkBeforeDither && status.checks.some((c) => !c.ok))) {
      setDialog({ kind: "preflight", action });
      return;
    }
    if (!info) { fail(sourceError || "Nothing to dither yet."); return; }
    operation.current = action;
    if (action === "batch") setBatch({ done: 0, total: status.selectedCount });
    else setWorking("Dithering…");
    try {
      if (action === "batch") {
        setToast({ message: await api.ditherSelected(settingsRef.current, prefs.output, info.revision) });
      } else {
        const r = await api.applyDither(settingsRef.current, prefs.output, info.revision);
        setLastMs(r.ms);
        if (r.message) setToast({ message: r.message });
      }
    } catch (e) {
      fail(e);
    } finally {
      operation.current = null;
      setBatch(null);
      setWorking("");
      refreshSource(captureRef.current.kind);
    }
  };

  const chooseOutput = (output: Output) => {
    if (operation.current || captureRef.current.pending || outputRestriction(captureRef.current.kind, output)) return;
    setPref("output", output);
  };

  const fixIssue = async (id: Status["checks"][number]["id"]) => {
    const { status, pending } = captureRef.current;
    if (operation.current || pending || !status?.checks.some((c) => c.id === id && c.fixable && !c.ok)) return;
    operation.current = "fix";
    refreshSource(captureRef.current.kind);
    setWorking("Fixing document…");
    try {
      await api.fixIssue(id, status.documentId);
    } catch (e) {
      fail(e);
    } finally {
      operation.current = null;
      setWorking("");
      refreshSource(captureRef.current.kind, 0, status.documentId);
    }
  };

  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const target = e.target as Element;
    if (e.repeat || (dialog && !target.closest('[role="dialog"]')) || (menu && !target.closest('[role="menu"], [data-menu-toggle]'))) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (target === e.currentTarget && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      void runDither("apply");
    }
  };

  // ---------------------------------------------------------------- palette editing

  const editablePalette = () => (s.paletteId === "custom" ? [...s.customColors] : [...palette]);
  const onSwatch = (index: number, how: "edit" | "mute" | "mark") => {
    const hex = palette[index];
    if (!hex || captureRef.current.pending || operation.current) return;
    if (how === "mute") {
      set({ muted: togglePaletteMute(settingsRef.current.muted, palette, hex) });
    } else if (how === "mark") {
      setMarked((m) => (m.includes(index) ? m.filter((i) => i !== index) : [...m, index]));
    } else {
      setDialog({ kind: "hex", index, value: hex });
    }
  };
  const mergeMarked = () => {
    const colors = editablePalette();
    const indices = marked.filter((index) => index < colors.length);
    if (indices.length < 2) return;
    const rgb = indices.map((i) => parseHex(colors[i])!);
    const avg = toHex([0, 1, 2].map((c) => rgb.reduce((a, x) => a + x[c], 0) / rgb.length));
    const next = colors.filter((_, i) => !indices.includes(i));
    next.splice(Math.min(...indices), 0, avg);
    setMarked([]);
    set({ paletteId: "custom", customColors: next });
  };
  const tidyPalette = () => {
    const colors = editablePalette();
    if (!colors.length) return;
    const next = mergeNearDuplicates(colors.map((h) => parseHex(h)!), 40).map((c) => toHex(c));
    setMarked([]);
    set({ paletteId: "custom", customColors: next });
    setToast({ message: `Merged near-duplicates: ${palette.length} → ${next.length} colors.` });
  };
  const importPalette = async (fromImage: boolean) => {
    if (captureRef.current.pending || operation.current) return;
    try {
      const colors = fromImage ? await api.importPaletteFromImage(s.autoColors) : await api.importPaletteFile();
      if (!colors.length) return;
      const customColors = normalizePaletteColors(colors);
      if (!customColors.length) throw new Error("No valid colors found.");
      setMarked([]);
      // Opening a file in Photoshop can invalidate the document preview during import.
      updateSettings(normalizeSettings({ ...settingsRef.current, paletteId: "custom", customColors, muted: [] }), 0);
      setToast({ message: `Imported ${customColors.length} colors.` });
    } catch (e) { fail(e); }
  };

  // ---------------------------------------------------------------- presets

  const setUserPresets = (presets: Preset[]) => {
    checkPresetLibrary(presets);
    presetsRef.current = presets;
    setPref("presets", presets);
  };

  const applyPreset = (p: Preset) => {
    if (captureRef.current.pending || operation.current) return;
    setMarked([]);
    updateSettings(normalizeSettings(p.settings), 0);
  };
  const exportPresets = async () => {
    try { setToast({ message: await api.exportPresetsFile(JSON.stringify({ ditherkitPresets: 1, presets: prefs.presets }, null, 2)) }); } catch (e) { fail(e); }
  };
  const importPresets = async () => {
    try {
      const text = await api.importPresetsFile();
      if (text === null) return;
      const { presets, skipped } = parsePresetFile(text);
      setUserPresets(mergeUserPresets(presetsRef.current, presets));
      const message = `Imported ${presets.length} preset${presets.length === 1 ? "" : "s"}.`;
      setToast({ message: skipped ? `${message} Skipped ${skipped} invalid ${skipped === 1 ? "entry" : "entries"}.` : message });
    } catch (e) { fail(`Couldn't import presets. ${errMsg(e)}`); }
  };

  // ---------------------------------------------------------------- menus

  const presetsMenu: MenuItem[] = [
    { kind: "label", label: "Built in" },
    ...BUILT_IN_PRESETS.map((p): MenuItem => ({ kind: "item", label: p.name, disabled: refreshing, onSelect: () => applyPreset(p) })),
    ...(prefs.presets.length ? [{ kind: "label", label: "Yours" } as MenuItem] : []),
    ...prefs.presets.map((p): MenuItem => ({ kind: "item", label: p.name, disabled: refreshing, onSelect: () => applyPreset(p) })),
    { kind: "divider" },
    { kind: "item", label: "Save current as preset…", onSelect: () => setDialog({ kind: "preset", name: "" }) },
    { kind: "item", label: "Import presets…", onSelect: importPresets },
    { kind: "item", label: "Export presets…", disabled: !prefs.presets.length, onSelect: exportPresets },
    { kind: "item", label: "Manage presets…", disabled: !prefs.presets.length, onSelect: () => {
      const presets = presetsRef.current;
      setDialog({ kind: "manage", presets, names: presets.map(({ name }) => name) });
    } },
  ];
  const settingsMenu: MenuItem[] = [
    { kind: "label", label: "Appearance" },
    { kind: "item", label: "Workbench", checked: prefs.appearance === "workbench", onSelect: () => setPref("appearance", "workbench") },
    { kind: "item", label: "Photoshop", checked: prefs.appearance === "photoshop", onSelect: () => setPref("appearance", "photoshop") },
    { kind: "divider" },
    { kind: "item", label: "Check document before dithering", checked: prefs.checkBeforeDither, onSelect: () => setPref("checkBeforeDither", !prefs.checkBeforeDither) },
    { kind: "item", label: "Run document check", disabled: !status?.hasDoc || !!working || !!batch, onSelect: () => {
      if (!operation.current) refreshSource(captureRef.current.kind, 0, "current");
    } },
    { kind: "item", label: "Refresh preview", disabled: !!working || !!batch, onSelect: () => {
      if (!operation.current) refreshSource(captureRef.current.kind);
    } },
    { kind: "item", label: "Reset all settings", disabled: refreshing || !!working || !!batch, onSelect: () => applyPreset({ name: "Default", settings: {} }) },
  ];
  const outputInfo = OUTPUTS.find((o) => o.id === prefs.output)!;
  const canBatch = status && status.selectedCount > 1 && prefs.source === "layer" && !working && !batch;
  const batchRestriction = outputRestriction(prefs.source, prefs.output, true);
  const canDither = status?.hasDoc && (source || !status.ready);
  const outputMenu: MenuItem[] = [
    { kind: "label", label: "Dither as" },
    ...OUTPUTS.map((o): MenuItem => {
      const restriction = outputRestriction(prefs.source, o.id);
      return { kind: "item", label: o.label, hint: restriction ?? o.detail, disabled: refreshing || !!restriction, checked: prefs.output === o.id, onSelect: () => chooseOutput(o.id) };
    }),
    ...(canBatch ? [
      { kind: "divider" } as MenuItem,
      { kind: "item", label: `Dither all ${status.selectedCount} selected layers`, hint: batchRestriction ?? outputInfo.label, disabled: !!batchRestriction || !canDither, onSelect: () => runDither("batch") } as MenuItem,
    ] : []),
  ];

  // ---------------------------------------------------------------- render

  const open = (key: string) => prefs.open[key] !== false;
  const toggle = (key: string) => setPref("open", { ...prefs.open, [key]: !open(key) });
  const familyAlgorithms = ALGORITHMS.filter((a) => a.family === family);
  const statusLeft = working || (batch ? `Dithering ${batch.done} of ${batch.total} layers` : refreshing ? "Refreshing source…" : status?.hasDoc ? status.layerName || status.docName : "No document open");
  const statusRight = status?.hasDoc ? status.summary : "";
  const statusTone = status?.hasDoc ? (status.checks.every((c) => c.ok) ? "ok" : "warn") : undefined;
  const limited = preview && preview.view.scale < 1 && (
    preview.zoom !== "fit" || fitStageScale(stageSize.current, preview.width, preview.height) > 1
  );
  const angles = ANGLES.includes(s.angle) ? ANGLES : [...ANGLES, s.angle].sort((a, b) => a - b);
  const editingDisabled = refreshing || !!working || !!batch;

  return (
    <Panel theme={theme} tone={tone} onKeyDownCapture={onKeyDownCapture}>
      <PluginHeader
        name="Ditherkit"
        version={VERSION}
        actions={<button className="wb-btn icon" data-menu-toggle aria-label="Settings" title="Settings" disabled={initialSource === null} onClick={() => setMenu(menu === "settings" ? null : "settings")}><SettingsIcon /></button>}
      />
      {menu === "settings" && <Menu items={settingsMenu} onClose={() => setMenu(null)} style={{ right: 10, top: 40, maxHeight: "75%", overflowY: "auto" }} />}

      <PreviewStage
        after={preview?.url ?? null}
        before={preview?.beforeUrl ?? null}
        width={preview?.width ?? 0}
        height={preview?.height ?? 0}
        scale={preview && preview.zoom !== "fit" ? preview.zoom / preview.view.scale : null}
        busy={busy}
        empty={sourceError || (refreshing ? "Refreshing source…" : "Select a layer to preview")}
        onZoomAt={(dir, fx, fy) => {
          const target = dir > 0 ? zoomIn : zoomOutTarget;
          if (target !== undefined) zoomTo(target, { fx, fy });
        }}
        onPan={pan}
        onClickAt={(fx, fy) => { if (vp.zoom === "fit") zoomTo(1, { fx, fy }, true); }}
        onDoubleClick={() => zoomTo("fit")}
        onResize={onStageResize}
      />
      <StageBar
        info={source ? `${limited ? "Limited preview · " : ""}${source.name} · ${source.width}×${source.height}` : refreshing || status?.hasDoc ? "No preview" : "No document"}
        zoomLabel={`${Math.round(currentScale * 100)}%`}
        fit={vp.zoom === "fit"}
        canZoomIn={!!preview && !editingDisabled && zoomIn !== undefined}
        canZoomOut={!!preview && !editingDisabled && zoomOutTarget !== undefined}
        onZoomIn={() => zoomIn !== undefined && zoomTo(zoomIn, { fx: 0.5, fy: 0.5 })}
        onZoomOut={() => zoomOutTarget !== undefined && zoomTo(zoomOutTarget, { fx: 0.5, fy: 0.5 })}
        onFit={() => zoomTo("fit")}
      />
      <div className="wb-toolrow" ref={toolrow}>
        <div className="src" inert={initialSource === null || !!working || !!batch}>
          <Tabs items={SOURCES} value={prefs.source} onChange={changeSource} />
        </div>
        <button className="wb-btn" data-menu-toggle disabled={initialSource === null || !!working || !!batch} onClick={() => setMenu(menu === "presets" ? null : "presets")} aria-haspopup="menu" aria-expanded={menu === "presets"}>
          <PresetsIcon /> Presets <ChevronDownIcon />
        </button>
      </div>
      {menu === "presets" && (
        <Menu items={presetsMenu} onClose={() => setMenu(null)}
          style={{ right: 12, top: (toolrow.current ? toolrow.current.offsetTop + toolrow.current.offsetHeight + 4 : 300), maxHeight: "55%", overflowY: "auto" }} />
      )}

      <div className="wb-scroll" inert={editingDisabled}>
        <Section title="Pattern" summary={sum.pattern} open={open("pattern")} onToggle={() => toggle("pattern")}>
          <Tabs grid items={FAMILIES.map((f) => ({ id: f.id, label: f.name }))} value={family}
            onChange={(f) => { const first = ALGORITHMS.find((a) => a.family === f)!; set({ algorithm: first.id }); }} />
          <div className="wb-tiles">
            {familyAlgorithms.map((a) => (
              <button key={a.id} className={a.id === s.algorithm ? "wb-tile on" : "wb-tile"} onClick={() => set({ algorithm: a.id })} title={a.name}>
                {tiles[a.id] ? <img src={tiles[a.id]} alt="" /> : <span className="ph" />}
                <span>{a.name}</span>
              </button>
            ))}
          </div>
          <Slider label="Strength" value={s.strength} min={0} max={100} format={(v) => `${v}%`} {...slide("strength")} />
          {family === "diffusion" && <Toggle label="Serpentine scan" value={s.serpentine} onChange={(v) => set({ serpentine: v })} />}
          {CELL_FAMILIES.includes(family) && <Slider label="Cell" value={s.scale} min={2} max={64} format={(v) => `${v} px`} {...slide("scale")} />}
          {family === "halftone" && (
            <Select label="Angle" value={String(s.angle)} onChange={(v) => set({ angle: parseFloat(v) })}
              options={angles.map((v) => ({ value: String(v), label: `${v}°` }))} />
          )}
          {(s.algorithm === "white-noise" || s.algorithm === "xerox") && (
            <div className="wb-row"><label>Seed</label><span className="wb-grow wb-mono">{s.seed}</span>
              <button className="wb-btn small" onClick={() => set({ seed: 1 + Math.floor(Math.random() * 9999) })}>Shuffle</button></div>
          )}
        </Section>

        <Section title="Color" summary={sum.color} open={open("color")} onToggle={() => toggle("color")}>
          <Tabs items={MODES} value={s.mode} onChange={(mode) => set({ mode })} />
          {(s.mode === "mono" || s.mode === "tone") && (
            <>
              <div className="wb-row">
                <label>Colors</label>
                <ColorField label="Dark color" value={s.dark} onChange={(dark) => set({ dark })} />
                <button className="wb-btn icon" aria-label="Swap colors" title="Swap" onClick={() => set({ dark: s.light, light: s.dark })}>⇄</button>
                <ColorField label="Light color" value={s.light} onChange={(light) => set({ light })} />
              </div>
              <div className="wb-row"><label /><button className="wb-btn small" onClick={async () => {
                const capture = captureRef.current;
                try {
                  const c = await api.getSwatchColors();
                  if (capture === captureRef.current) set({ dark: c.foreground, light: c.background });
                } catch (e) { if (capture === captureRef.current) fail(e); }
              }}>Use foreground / background</button></div>
              {s.mode === "tone" && <Slider label="Steps" value={s.steps} min={2} max={16} {...slide("steps")} />}
            </>
          )}
          {s.mode === "indexed" && (
            <>
              <Select label="Palette" value={s.paletteId} onChange={(paletteId) => { setMarked([]); set({ paletteId, muted: [] }); }}
                options={[
                  { value: "auto", label: "From this image" },
                  ...(s.customColors.length ? [{ value: "custom", label: `Custom · ${s.customColors.length}` }] : []),
                  ...PALETTES.map((p) => ({ value: p.id, label: `${p.name} · ${p.colors.length}` })),
                ]} />
              {s.paletteId === "auto" && <Slider label="Colors" value={s.autoColors} min={2} max={MAX_AUTO_COLORS} {...slide("autoColors")} />}
              <SwatchStrip
                swatches={palette.map((hex, i) => ({ hex, muted: s.muted.includes(hex), marked: marked.includes(i) }))}
                onSwatch={onSwatch}
                onAdd={palette.length < MAX_PALETTE_COLORS ? () => setDialog({ kind: "hex", index: -1, value: "#808080" }) : undefined}
              />
              <div className="wb-hint">Click to edit · Alt-click to mute · Shift-click to mark for merging</div>
              <div className="wb-row" style={{ flexWrap: "wrap", gap: 4 }}>
                {marked.length >= 2 && <button className="wb-btn small" onClick={mergeMarked}>Merge {marked.length}</button>}
                <button className="wb-btn small" onClick={tidyPalette}>Merge similar</button>
                <button className="wb-btn small" onClick={() => importPalette(false)}>Import…</button>
                <button className="wb-btn small" onClick={() => importPalette(true)}>From image…</button>
                <button className="wb-btn small" onClick={async () => { try { setToast({ message: await api.exportPaletteFile("Ditherkit palette", palette) }); } catch (e) { fail(e); } }}>Export…</button>
              </div>
            </>
          )}
          {s.mode === "rgb" && <Slider label="Levels" value={s.rgbLevels} min={2} max={8} format={(v) => `${v} · ${v ** 3}`} {...slide("rgbLevels")} />}
        </Section>

        <Section title="Tone" summary={sum.tone} open={open("tone")} onToggle={() => toggle("tone")}>
          <LevelsControl value={s.levels} histogram={source?.histogram ?? null}
            onChange={(levels) => set({ levels })} />
          <Slider label="Blur" value={s.blur} min={0} max={20} format={(v) => `${v} px`} {...slide("blur")} />
          <Slider label="Sharpen" value={s.sharpen} min={0} max={200} format={(v) => `${v}%`} {...slide("sharpen")} />
          <Slider label="Denoise" value={s.denoise} min={0} max={100} format={(v) => `${v}%`} {...slide("denoise")} />
          <div className="wb-row" style={{ justifyContent: "space-between" }}>
            <Toggle label="Invert" value={s.invert} onChange={(invert) => set({ invert })} />
            <button className="wb-btn small" onClick={() => set({ levels: { ...DEFAULT_SETTINGS.levels }, blur: 0, sharpen: 0, denoise: 0, invert: false })}>Reset tone</button>
          </div>
        </Section>

        <Section title="Scale and edges" summary={sum.scale} open={open("scale")} onToggle={() => toggle("scale")}>
          <Slider label="Pixel size" value={s.pixelSize} min={1} max={32} format={(v) => `${v} px`} {...slide("pixelSize")} />
          <Select label="Print at" value={String(s.dpi)} onChange={(v) => set({ dpi: parseInt(v, 10) })}
            options={PRINT_RESOLUTIONS.map((d) => ({ value: String(d), label: d ? `${d} ppi dots` : "Document pixels" }))} />
          <div className="wb-row"><label>Edges</label><div className="wb-grow"><Tabs items={EDGES} value={s.edge} onChange={(edge) => set({ edge })} /></div></div>
          {s.edge !== "crisp" && s.pixelSize < 2 && <div className="wb-hint" style={{ margin: "-4px 0 6px 70px" }}>Edges apply when pixel size is 2 or more.</div>}
          {s.edge === "rounded" && <Slider label="Bleed" value={s.bleed} min={-100} max={100} {...slide("bleed")} />}
          <Select label="Alpha" value={s.alphaThreshold ? "crisp" : "soft"} onChange={(v) => set({ alphaThreshold: v === "crisp" ? 128 : 0 })}
            options={[{ value: "soft", label: "Keep soft edges" }, { value: "crisp", label: "Crisp (threshold)" }]} />
          {s.alphaThreshold > 0 && <Slider label="Cutoff" value={s.alphaThreshold} min={1} max={255} {...slide("alphaThreshold")} />}
        </Section>

      </div>

      <footer className="wb-foot">
        {batch && <Progress value={batch.total ? batch.done / batch.total : 0} />}
        <StatusLine left={lastMs !== null && !editingDisabled && status?.hasDoc ? `${statusLeft} · last ${(lastMs / 1000).toFixed(2)} s` : statusLeft} right={statusRight} tone={statusTone} />
        <div className="wb-actions">
          {batch ? (
            <button className="wb-btn" onClick={() => { void api.stopBatch().catch(fail); }}>Stop</button>
          ) : (
            <div className="wb-split-btn wide">
              <button className="wb-btn primary" disabled={editingDisabled || !canDither} onClick={() => runDither("apply")} title={`Dither as ${outputInfo.label.toLowerCase()} (Enter)`}>
                Dither <span className="wb-kbd">{outputInfo.label}</span>
              </button>
              <button className="wb-btn primary" data-menu-toggle aria-label="Choose output" disabled={editingDisabled} onClick={() => setMenu(menu === "output" ? null : "output")}><ChevronDownIcon /></button>
            </div>
          )}
        </div>
      </footer>
      {menu === "output" && <Menu items={outputMenu} onClose={() => setMenu(null)} style={{ left: 12, right: 12, bottom: 54 }} />}

      {toast && <Toast message={toast.message} error={toast.error} onDismiss={() => setToast(null)} />}

      {dialog?.kind === "preflight" && status && (
        <Dialog title="Document check" onClose={() => setDialog(null)} buttons={
          <>
            <button className="wb-btn small" onClick={() => setDialog(null)}>Close</button>
            {status.ready && source && dialog.action && <button className="wb-btn small primary" onClick={() => {
              setDialog(null);
              if (dialog.action) void runDither(dialog.action, true);
            }}>{dialog.action === "batch" ? "Dither selected anyway" : "Dither anyway"}</button>}
          </>
        }>
          <p>{status.ready ? "This document can be dithered. Fixing the items below gives more accurate colors." : "Fix the items below before dithering."}</p>
          <div className="checks">
            {status.checks.map((c) => (
              <div className="check" key={c.id}>
                <span>{c.label}</span>
                {c.ok ? <span className="st ok">✓</span> : c.fixable ? (
                  <button className="wb-btn small" onClick={() => fixIssue(c.id)}>{c.id === "mode" ? "Convert to RGB" : c.id === "bits" ? "Convert to 8-bit" : "Convert to sRGB"}</button>
                ) : <span className="st bad">✕</span>}
              </div>
            ))}
          </div>
        </Dialog>
      )}

      {dialog?.kind === "hex" && (
        <Dialog title={dialog.index < 0 ? "Add color" : "Edit color"} onClose={() => setDialog(null)} buttons={
          <>
            {dialog.index >= 0 && <button className="wb-btn small danger" onClick={() => {
              const colors = editablePalette().filter((_, i) => i !== dialog.index);
              setDialog(null); setMarked([]); set({ paletteId: "custom", customColors: colors });
            }}>Remove</button>}
            <button className="wb-btn small" onClick={() => setDialog(null)}>Cancel</button>
            <button className="wb-btn small primary" onClick={() => {
              const rgb = parseHex(dialog.value);
              if (!rgb) { setToast({ message: `“${dialog.value}” isn't a hex color like #1a2b3c.`, error: true }); return; }
              const colors = editablePalette();
              if (dialog.index < 0) colors.push(toHex(rgb)); else colors[dialog.index] = toHex(rgb);
              setDialog(null); set({ paletteId: "custom", customColors: colors });
            }}>{dialog.index < 0 ? "Add" : "Apply"}</button>
          </>
        }>
          <p>Edits turn this into a custom palette.</p>
          <input type="text" autoFocus value={dialog.value} onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
            onKeyDown={(e) => e.stopPropagation()} aria-label="Hex color" />
        </Dialog>
      )}

      {dialog?.kind === "manage" && (
        <Dialog title="Your presets" onClose={() => setDialog(null)} buttons={
          <>
            <button className="wb-btn small" onClick={() => setDialog(null)}>Cancel</button>
            <button className="wb-btn small primary" onClick={() => {
              try {
                if (presetsRef.current !== dialog.presets) throw new Error("The preset list changed. Reopen Manage Presets and try again.");
                const kept = renameUserPresets(dialog.presets, dialog.names);
                const removed = dialog.presets.length - kept.length;
                setUserPresets(kept);
                setDialog(null);
                if (removed) setToast({ message: `Deleted ${removed} preset${removed === 1 ? "" : "s"}.` });
              } catch (e) { fail(e); }
            }}>Done</button>
          </>
        }>
          <p>Rename a preset by editing its name. Built-in presets can't be changed.</p>
          <div className="wb-preset-list">
            {dialog.presets.map((p, i) => dialog.names[i] === "" ? null : (
              <div className="wb-preset-row" key={i}>
                <input type="text" value={dialog.names[i]} aria-label={`Name of ${p.name}`}
                  onChange={(e) => setDialog({ ...dialog, names: dialog.names.map((n, j) => (j === i ? e.target.value || " " : n)) })}
                  onKeyDown={(e) => e.stopPropagation()} />
                <button className="wb-btn small danger" aria-label={`Delete ${p.name}`}
                  onClick={() => setDialog({ ...dialog, names: dialog.names.map((n, j) => (j === i ? "" : n)) })}>Delete</button>
              </div>
            ))}
            {dialog.names.every((n) => n === "") && <p className="wb-hint">All your presets will be deleted.</p>}
          </div>
        </Dialog>
      )}

      {dialog?.kind === "preset" && (
        <Dialog title="Save preset" onClose={() => setDialog(null)} buttons={
          <>
            <button className="wb-btn small" onClick={() => setDialog(null)}>Cancel</button>
            <button className="wb-btn small primary" disabled={!dialog.name.trim()} onClick={() => {
              const name = dialog.name.trim();
              try {
                setUserPresets(mergeUserPresets(presetsRef.current, [{ name, settings: { ...s } }]));
              } catch (e) { fail(e); return; }
              setDialog(null);
              setToast({ message: `Saved preset “${name}”.` });
            }}>Save</button>
          </>
        }>
          <p>Saves every setting in this panel. Find it in the menu under Presets.</p>
          <input type="text" autoFocus placeholder="Preset name" value={dialog.name}
            onChange={(e) => setDialog({ ...dialog, name: e.target.value })} onKeyDown={(e) => e.stopPropagation()} aria-label="Preset name" />
        </Dialog>
      )}
    </Panel>
  );
}
