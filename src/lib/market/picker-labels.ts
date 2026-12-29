function formatPickerSymbol(symbol: string) {
  return symbol.endsWith("USDT")
    ? `${symbol.slice(0, -4).replace(/_$/, "")} / USDT`
    : symbol.replace(/[_-]/g, " / ");
}

export function formatPickerTriggerState(input: {
  symbol: string;
  aggregated: boolean;
  archivedSymbol: string | null;
  contractCount: number;
  loading: boolean;
  catalogueChecked?: boolean;
}): { text: string; badge: string | null } {
  const checked = input.catalogueChecked ?? true;
  if (input.archivedSymbol) {
    return {
      text: formatPickerSymbol(input.archivedSymbol),
      badge: "Sample Archive",
    };
  }
  if (!input.aggregated) {
    return {
      text: formatPickerSymbol(input.symbol),
      badge: checked && !input.loading && input.contractCount === 0 ? "Catalog unavailable" : null,
    };
  }
  if (checked && !input.loading && input.contractCount === 0) {
    return {
      text: formatPickerSymbol(input.symbol),
      badge: "Catalog unavailable",
    };
  }
  return {
    text: `${formatPickerSymbol(input.symbol)} · Aggregated`,
    badge: "4 Venues",
  };
}

export function formatCatalogueError(raw?: string | null): string {
  if (!raw || /failed to fetch|networkerror|load failed/i.test(raw)) {
    return "Exchange catalogue unavailable (network offline or blocked)";
  }
  return raw;
}
