"use client";

import {
  Camera,
  CandlestickChart,
  Code2,
  FlaskConical,
  Layers3,
  LayoutDashboard,
  Maximize2,
  RotateCcw,
  Save,
  Sidebar as SidebarIcon,
} from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { useCustomization, type PreferenceSection } from "@/stores/customization";
import { useWorkspace } from "@/stores/workspace";
import { useShallow } from "zustand/react/shallow";
import { isTauriRuntime } from "@/lib/desktop/runtime";
import { useContractCatalogue } from "@/hooks/use-contract-catalog";
import { formatCatalogueError } from "@/lib/market/picker-labels";
import { useResearch } from "@/stores/research";
import { useWorkspaceDock, type DockPanelId } from "./docking/workspace-dock-controller";

const VIEWS: { id: DockPanelId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "chart", label: "Open Chart", icon: CandlestickChart },
  { id: "indicators", label: "Open Indicators", icon: Layers3 },
  { id: "strategy", label: "Open Strategy Developer", icon: Code2 },
  { id: "research", label: "Open Research Report", icon: FlaskConical },
  { id: "calendar", label: "Open Economic Calendar", icon: LayoutDashboard },
  { id: "settings", label: "Open Terminal Preferences", icon: LayoutDashboard },
  { id: "chart-settings", label: "Change candle colors and chart settings", icon: CandlestickChart },
];

export function CommandPalette() {
  const dock = useWorkspaceDock();
  const {
    commandOpen,
    setCommandOpen,
    setSymbol,
    symbol,
    timeframe,
    saveWorkspace,
    loadWorkspace,
    workspaces,
    cloudWorkspaces,
    toggleSidebar,
  } = useWorkspace(
    useShallow(s => ({
      commandOpen: s.commandOpen,
      setCommandOpen: s.setCommandOpen,
      setSymbol: s.setSymbol,
      symbol: s.symbol,
      timeframe: s.timeframe,
      saveWorkspace: s.saveWorkspace,
      loadWorkspace: s.loadWorkspace,
      workspaces: s.workspaces,
      cloudWorkspaces: s.cloudWorkspaces,
      toggleSidebar: s.toggleSidebar,
    })),
  );
  const archivedChart = useResearch(s => s.chartResult);
  const catalogue = useContractCatalogue({ enabled: commandOpen && !archivedChart });


  const openSymbol = (s: string) => {
    setSymbol(s);
    dock.focusPanel("chart");
    setCommandOpen(false);
  };

  return (
    <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
      <CommandInput placeholder="Search symbols, views, actions…" />
      <CommandList className="scroll-thin">
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Symbols">
          {catalogue.contracts.slice(0, 120).map((c) => (
            <CommandItem
              key={c.symbol}
              value={`symbol ${c.symbol} ${c.description}`}
              onSelect={() => openSymbol(c.symbol)}
              className="flex items-center gap-2"
            >
              <span className="font-mono-num text-[12px] w-12 text-foreground">{c.symbol}</span>
              <span className="text-muted-foreground text-xs">{c.description}</span>
              {c.symbol === symbol && (
                <span className="ml-auto text-[10px] text-mdata uppercase tracking-wide">current</span>
              )}
            </CommandItem>
          ))}
          {archivedChart && (
            <CommandItem
              value="offline sample switch to live chart browse symbols"
              onSelect={() => {
                useResearch.setState({ chartResult: null, selectedTrade: null });
                dock.focusPanel("chart");
                setCommandOpen(false);
              }}
            >
              <span className="text-[#9ac7e5]">Offline sample active — Switch to live chart to browse symbols</span>
            </CommandItem>
          )}
          {!archivedChart && !catalogue.loading && !catalogue.contracts.length && (
            <CommandItem value="no verified symbols">
              <span className="text-muted-foreground">
                {catalogue.error ? formatCatalogueError(catalogue.error) : "No verified symbols available"}
              </span>
            </CommandItem>
          )}
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Terminal Sections">
          {VIEWS.map((v) => {
            const Icon = v.icon;
            return (
              <CommandItem
                key={v.id}
                value={`go ${v.label}`}
                onSelect={() => {
                  dock.openPanel(v.id);
                  setCommandOpen(false);
                }}
                className="flex items-center gap-2"
              >
                <Icon className="w-3.5 h-3.5 text-muted-foreground" />
                <span>{v.label}</span>
              </CommandItem>
            );
          })}
        </CommandGroup>
        <CommandSeparator />
        {(workspaces.length > 0 || cloudWorkspaces.length > 0) && <CommandGroup heading="Saved workspaces">
          {Array.from(new Map([...cloudWorkspaces, ...workspaces].map(workspace => [workspace.id, workspace])).values()).map(workspace => (
            <CommandItem key={workspace.id} value={`open workspace ${workspace.name}`} onSelect={() => {
              loadWorkspace(workspace.id); dock.focusPanel("chart"); setCommandOpen(false);
            }}><Save className="mr-2 h-3.5 w-3.5" /><span>Open workspace: {workspace.name}</span></CommandItem>
          ))}
        </CommandGroup>}
        <CommandGroup heading="Customize workstation">
          {([ ["Appearance", "Change appearance, text size and density"], ["Charts", "Change candle colors, styles and indicator templates"], ["Layout", "Restore layout and saved templates"], ["Keyboard", "Customize keyboard shortcuts"], ["Import / Export", "Import or export preferences"] ] as [PreferenceSection, string][]).map(([section, label]) => <CommandItem key={section} value={label} onSelect={() => { useCustomization.setState({ section }); dock.openPanel("settings"); setCommandOpen(false); }}>{label}</CommandItem>)}
        </CommandGroup>
        <CommandGroup heading="Actions">
          <CommandItem
            value="save workspace layout"
            onSelect={() => {
              const name = isTauriRuntime()
                ? "Research Workspace Copy"
                : window.prompt("Workspace name", "Research Workspace");
              if (name) saveWorkspace(name);
              setCommandOpen(false);
            }}
            className="flex items-center gap-2"
          >
            <Save className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Save current workspace</span>
          </CommandItem>
          <CommandItem
            value="reset layout restore default panels"
            onSelect={() => {
              dock.openPanel("settings");
              useCustomization.setState({ section: "Layout" });
              setCommandOpen(false);
            }}
            className="flex items-center gap-2"
          >
            <RotateCcw className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Restore layout and templates</span>
          </CommandItem>
          <CommandItem
            value="toggle sidebar hide collapse"
            onSelect={() => {
              toggleSidebar();
              setCommandOpen(false);
            }}
            className="flex items-center gap-2"
          >
            <SidebarIcon className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Toggle navigation sidebar</span>
          </CommandItem>
          <CommandItem
            value="fullscreen focus mode maximize"
            onSelect={() => {
              if (!document.fullscreenElement) {
                void document.documentElement.requestFullscreen();
              } else {
                void document.exitFullscreen();
              }
              setCommandOpen(false);
            }}
            className="flex items-center gap-2"
          >
            <Maximize2 className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Toggle fullscreen</span>
          </CommandItem>
          <CommandItem
            value="screenshot capture chart image png watermark"
            onSelect={() => {
              const today = new Date().toISOString().slice(0, 10);
              window.dispatchEvent(
                new CustomEvent("zterminal:capture-chart", {
                  detail: {
                    mode: "download",
                    filename: `zterminal-${symbol}-${timeframe}-${today}.png`,
                    symbol,
                    timeframe,
                  },
                })
              );
              setCommandOpen(false);
            }}
            className="flex items-center gap-2"
          >
            <Camera className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Capture chart screenshot (with watermark)</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
