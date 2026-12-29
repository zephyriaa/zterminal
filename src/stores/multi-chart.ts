import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ChartType } from "@/lib/chart/contracts";
import type { Timeframe } from "@/lib/market/types";
import { legacyWorkspaceStorage } from "@/lib/workspaces/route-storage";

export type MultiChartLayout = "1" | "2h" | "2v" | "3" | "4";
export type ChartLinkGroup = "none" | "blue" | "violet" | "emerald" | "amber";

export const LINK_GROUP_ORDER: readonly ChartLinkGroup[] = ["none", "blue", "violet", "emerald", "amber"];

export function nextLinkGroup(current: ChartLinkGroup): ChartLinkGroup {
  const idx = LINK_GROUP_ORDER.indexOf(current);
  return LINK_GROUP_ORDER[(idx + 1) % LINK_GROUP_ORDER.length];
}

export interface ChartPaneConfig {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  linkGroup: ChartLinkGroup;
}

interface MultiChartState {
  layout: MultiChartLayout;
  activePaneIndex: number;
  syncCrosshairs: boolean;
  syncSymbol: boolean;
  syncTimeframe: boolean;
  panes: ChartPaneConfig[];
  setLayout: (layout: MultiChartLayout) => void;
  setActivePaneIndex: (index: number) => void;
  setPaneSymbol: (index: number, symbol: string) => void;
  setPaneTimeframe: (index: number, timeframe: Timeframe) => void;
  setPaneChartType: (index: number, chartType: ChartType) => void;
  setPaneLinkGroup: (index: number, group: ChartLinkGroup) => void;
  toggleSyncCrosshairs: () => void;
  toggleSyncSymbol: () => void;
  toggleSyncTimeframe: () => void;
}

const DEFAULT_PANES: ChartPaneConfig[] = [
  { id: "pane-0", symbol: "BTCUSDT", timeframe: "5m", chartType: "candles", linkGroup: "blue" },
  { id: "pane-1", symbol: "BTCUSDT", timeframe: "15m", chartType: "candles", linkGroup: "blue" },
  { id: "pane-2", symbol: "SOLUSDT", timeframe: "1h", chartType: "candles", linkGroup: "none" },
  { id: "pane-3", symbol: "ETHUSDT", timeframe: "4h", chartType: "candles", linkGroup: "none" },
];

export function applyLinkedSymbol(
  panes: ChartPaneConfig[],
  sourceIndex: number,
  symbol: string,
  syncSymbol: boolean,
): ChartPaneConfig[] {
  if (syncSymbol) {
    return panes.map((p) => ({ ...p, symbol }));
  }
  const source = panes[sourceIndex];
  if (!source) return panes;
  if (source.linkGroup !== "none") {
    return panes.map((p) => (p.linkGroup === source.linkGroup ? { ...p, symbol } : p));
  }
  return panes.map((p, idx) => (idx === sourceIndex ? { ...p, symbol } : p));
}

export function applyLinkedTimeframe(
  panes: ChartPaneConfig[],
  sourceIndex: number,
  timeframe: Timeframe,
  syncTimeframe: boolean,
): ChartPaneConfig[] {
  const source = panes[sourceIndex];
  if (!source) return panes;
  if (syncTimeframe && source.linkGroup !== "none") {
    return panes.map((p) => (p.linkGroup === source.linkGroup ? { ...p, timeframe } : p));
  }
  if (syncTimeframe) {
    return panes.map((p) => ({ ...p, timeframe }));
  }
  return panes.map((p, idx) => (idx === sourceIndex ? { ...p, timeframe } : p));
}

export const useMultiChart = create<MultiChartState>()(
  persist(
    (set, get) => ({
      layout: "1",
      activePaneIndex: 0,
      syncCrosshairs: true,
      syncSymbol: false,
      syncTimeframe: false,
      panes: DEFAULT_PANES,

      setLayout: (layout) =>
        set((state) => ({
          layout,
          activePaneIndex:
            state.activePaneIndex < (layout === "1" ? 1 : layout === "3" ? 3 : layout === "4" ? 4 : 2)
              ? state.activePaneIndex
              : 0,
        })),

      setActivePaneIndex: (activePaneIndex) => set({ activePaneIndex }),

      setPaneSymbol: (index, symbol) => {
        const { panes, syncSymbol } = get();
        set({ panes: applyLinkedSymbol(panes, index, symbol, syncSymbol) });
      },

      setPaneTimeframe: (index, timeframe) => {
        const { panes, syncTimeframe } = get();
        set({ panes: applyLinkedTimeframe(panes, index, timeframe, syncTimeframe) });
      },

      setPaneChartType: (index, chartType) => {
        const { panes } = get();
        const nextPanes = [...panes];
        if (nextPanes[index]) {
          nextPanes[index] = { ...nextPanes[index], chartType };
          set({ panes: nextPanes });
        }
      },

      setPaneLinkGroup: (index, linkGroup) => {
        const { panes } = get();
        const nextPanes = [...panes];
        if (nextPanes[index]) {
          nextPanes[index] = { ...nextPanes[index], linkGroup };
          set({ panes: nextPanes });
        }
      },

      toggleSyncCrosshairs: () => set((state) => ({ syncCrosshairs: !state.syncCrosshairs })),
      toggleSyncSymbol: () => set((state) => ({ syncSymbol: !state.syncSymbol })),
      toggleSyncTimeframe: () => set((state) => ({ syncTimeframe: !state.syncTimeframe })),
    }),
    {
      name: "zterminal.multi-chart.v1",
      version: 2,
      migrate: (persisted) => persisted as MultiChartState,
      storage: createJSONStorage(() => legacyWorkspaceStorage),
      skipHydration: true,
      merge: (persisted, current) => {
        const saved = persisted as Partial<MultiChartState> | undefined;
        if (!saved || typeof saved !== "object") return current;
        const panes = Array.isArray(saved.panes) && saved.panes.length
          ? saved.panes.map((pane, idx) => ({
              ...DEFAULT_PANES[idx % DEFAULT_PANES.length],
              ...pane,
              linkGroup: LINK_GROUP_ORDER.includes(pane?.linkGroup as ChartLinkGroup)
                ? (pane.linkGroup as ChartLinkGroup)
                : DEFAULT_PANES[idx % DEFAULT_PANES.length].linkGroup,
            }))
          : DEFAULT_PANES;
        return {
          ...current,
          ...saved,
          syncTimeframe: typeof saved.syncTimeframe === "boolean" ? saved.syncTimeframe : false,
          panes,
        };
      },
    },
  ),
);
