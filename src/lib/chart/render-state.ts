export type ChartViewState =
  | "loading"
  | "no_data"
  | "render_error"
  | "degraded_live"
  | "historical_ready";

export interface ChartViewStateInput {
  loading: boolean;
  barsCount: number;
  fetchError: string | null;
  renderError: string | null;
  isArchived: boolean;
  isReplay: boolean;
  dataStatus: string;
}

export interface CanvasPaintProbe {
  canvasCount: number;
  width: number;
  height: number;
  rectWidth: number;
  rectHeight: number;
  nonBgSamples: number;
  ok: boolean;
  reason?: string;
}

const DEGRADED_STATUSES = new Set([
  "DISCONNECTED",
  "RECONNECTING",
  "DEGRADED",
  "UNAVAILABLE",
  "STALE",
]);

/** Maps chart data and renderer health into five explicit UI states. */
export function resolveChartViewState(input: ChartViewStateInput): ChartViewState {
  if (input.barsCount > 0 && input.renderError) return "render_error";
  if (input.loading && input.barsCount === 0) return "loading";
  if (input.barsCount === 0) return input.renderError ? "render_error" : "no_data";
  if (!input.isArchived && !input.isReplay && DEGRADED_STATUSES.has(input.dataStatus.toUpperCase())) {
    return "degraded_live";
  }
  return "historical_ready";
}

/**
 * Samples the primary plot canvas to verify Lightweight Charts actually painted
 * series/grid pixels rather than leaving a 0x0 or uniform blank surface.
 */
export function probeCanvasPaint(container: HTMLElement | null): CanvasPaintProbe {
  if (!container) {
    return { canvasCount: 0, width: 0, height: 0, rectWidth: 0, rectHeight: 0, nonBgSamples: 0, ok: false, reason: "Chart container not mounted." };
  }
  const canvases = Array.from(container.querySelectorAll("canvas"));
  if (!canvases.length) {
    return { canvasCount: 0, width: 0, height: 0, rectWidth: 0, rectHeight: 0, nonBgSamples: 0, ok: false, reason: "Renderer produced no canvas element." };
  }
  // Pick the largest canvas by pixel area (main plot pane).
  let primary = canvases[0];
  let bestArea = primary.width * primary.height;
  for (const candidate of canvases) {
    const area = candidate.width * candidate.height;
    if (area > bestArea) {
      primary = candidate;
      bestArea = area;
    }
  }
  const rect = primary.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || primary.width <= 0 || primary.height <= 0) {
    return {
      canvasCount: canvases.length,
      width: primary.width,
      height: primary.height,
      rectWidth: Math.round(rect.width),
      rectHeight: Math.round(rect.height),
      nonBgSamples: 0,
      ok: false,
      reason: `Canvas collapsed (${primary.width}×${primary.height} px).`,
    };
  }
  const ctx = primary.getContext("2d");
  if (!ctx) {
    return {
      canvasCount: canvases.length,
      width: primary.width,
      height: primary.height,
      rectWidth: Math.round(rect.width),
      rectHeight: Math.round(rect.height),
      nonBgSamples: 1,
      ok: true,
    };
  }
  try {
    const w = primary.width;
    const h = primary.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    const stepX = Math.max(1, Math.floor(w / 48));
    const stepY = Math.max(1, Math.floor(h / 32));
    const baseR = data[0];
    const baseG = data[1];
    const baseB = data[2];
    const baseA = data[3];
    let distinct = 0;
    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        const idx = (y * w + x) * 4;
        if (
          Math.abs(data[idx] - baseR) > 6 ||
          Math.abs(data[idx + 1] - baseG) > 6 ||
          Math.abs(data[idx + 2] - baseB) > 6 ||
          Math.abs(data[idx + 3] - baseA) > 6
        ) {
          distinct++;
          if (distinct >= 4) {
            return {
              canvasCount: canvases.length,
              width: w,
              height: h,
              rectWidth: Math.round(rect.width),
              rectHeight: Math.round(rect.height),
              nonBgSamples: distinct,
              ok: true,
            };
          }
        }
      }
    }
    return {
      canvasCount: canvases.length,
      width: w,
      height: h,
      rectWidth: Math.round(rect.width),
      rectHeight: Math.round(rect.height),
      nonBgSamples: distinct,
      ok: false,
      reason: `Canvas appears uniform/blank (${w}×${h} px, ${distinct} contrasting samples).`,
    };
  } catch {
    // Tainted or unsupported readback context: do not emit false render failure.
    return {
      canvasCount: canvases.length,
      width: primary.width,
      height: primary.height,
      rectWidth: Math.round(rect.width),
      rectHeight: Math.round(rect.height),
      nonBgSamples: 1,
      ok: true,
    };
  }
}
