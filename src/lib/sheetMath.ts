import {
  CatalogItem,
  ComputedSheetRow,
  DailyItemEntry,
  DailySheet,
  DateIndexSummary,
  ItemCategory,
  OpeningSource,
  ReceiptRecord,
} from '../types/inventory';

/**
 * Classifies a newly imported item name as 'Medicine' or 'Surgical Disposable'.
 * Checks explicit pharmaceutical dosage forms first so items like "Gel Tube" stay in Medicine.
 */
export function detectItemCategory(name: string): ItemCategory {
  const s = name.toLowerCase();
  // Clear pharmaceutical dosage / strength indicators
  if (
    /\b(tablet|tab|capsule|injection|inj|infusion|syrup|suspension|elixir|solution\s*\(inhalation\)|respule|inhaler|vaccine|immunoglobulin|antitoxin|venom|cream|ointment|drops|eye drop|ear drop|gel\s*\(|topical|oral|i\.?v\.?\)?|i\.?m\.?\)?|s\.?c\.?\)?|mg\/ml|mcg|iu\b|units\/ml)\b/.test(
      s
    ) &&
    !/\b(syringe|cannula|catheter|needle|drip set|micro burette|breathing circuit|ecg roll|bsr strip|glove|mask|bandage|gauze|cotton|plaster|suture|silk|urine bag|lancet)\b/.test(
      s
    )
  ) {
    return 'Medicine';
  }

  // Surgical / Disposable / Consumable keywords
  if (
    /\b(syringe|cannula|catheter|foley|ryles|needle|lancet|glove|mask|bandage|crepe|pop\b|plaster of paris|gauze|cotton|wool|plaster|adhesive|micropore|tape|dressing|pad|swab|sponge|drip set|iv set|i\.?v\.? set|blood set|burette|burrette|extension|stopcock|three way|3-way|urine bag|urobag|ecg roll|thermal paper|strip|bsr|circuit|endotracheal|ett\b|tracheostomy|airway|guedel|laryngoscope|suction|oxygen|nasal prong|nebulizer|blade|scalpel|suture|silk|vicryl|catgut|prolene|nylon|stapler|gown|apron|cap\b|shoe cover|drape|sheet|diaper|wipe|razor|cord clamp|tourniquet|specimen|container|cup|tubing|connector|filter|cuff|splint|collar|binder|stockinette|roll\b|disposable|dis\/|surgical|sterile|non sterile|povidone|chloroxylenol|spirit|alcohol|sanitizer|hand rub)\b/.test(
      s
    )
  ) {
    return 'Surgical Disposable';
  }

  return 'Medicine';
}

/**
 * Keeps Medicines first and Surgical Disposable items second, each sorted strictly
 * alphabetically by item name, and assigns sequential Sr # matching the baseline sheet.
 */
export function sortCatalogAlphabeticallyAndReindex(catalog: CatalogItem[]): CatalogItem[] {
  const compareByName = (a: CatalogItem, b: CatalogItem) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

  const meds = catalog
    .filter((item) => item.category === 'Medicine')
    .sort(compareByName)
    .map((item, idx) => ({ ...item, srNo: idx + 1 }));

  const surgicalStart = meds.length;
  const surgical = catalog
    .filter((item) => item.category !== 'Medicine')
    .sort(compareByName)
    .map((item, idx) => ({ ...item, srNo: surgicalStart + idx }));

  return [...meds, ...surgical];
}

export interface MissingUploadItem {
  mode: 'stock_listing' | 'ipd_indent' | 'count_note';
  label: string;
}

export function getMissingUploads(
  sheet: DailySheet,
  receiptsForDate: ReceiptRecord[]
): MissingUploadItem[] {
  const missing: MissingUploadItem[] = [];
  const hasListing =
    receiptsForDate.some((r) => r.type === 'stock_listing' && r.totalQty > 0) ||
    sheet.totalPresent > 0;
  const hasIndent =
    receiptsForDate.some((r) => r.type === 'ipd_indent' && r.totalQty > 0) ||
    sheet.totalIndent > 0;
  const hasCountNote =
    receiptsForDate.some((r) => r.type === 'count_note' && r.totalQty > 0) ||
    sheet.totalCountNote > 0;

  if (!hasListing) missing.push({ mode: 'stock_listing', label: 'Stock Listing' });
  if (!hasIndent) missing.push({ mode: 'ipd_indent', label: 'IPD Indent' });
  if (!hasCountNote) missing.push({ mode: 'count_note', label: 'CountNote' });
  return missing;
}

/**
 * Core Inventory Movement Formula:
 *   Stock In  = IPD Indent Qty + Summary Stock CountNote (LP) Qty
 *   Stock Out = Opening Stock + Stock In - Present Stock
 */
export function computeSheetRows(
  catalog: CatalogItem[],
  entries: Record<string, DailyItemEntry>,
  defaultThreshold: number
): ComputedSheetRow[] {
  return catalog
    .filter((item) => item.active)
    .sort((a, b) => {
      if (a.category !== b.category) {
        return a.category === 'Medicine' ? -1 : 1;
      }
      if (a.srNo !== b.srNo) return a.srNo - b.srNo;
      return a.name.localeCompare(b.name);
    })
    .map((item) => {
      const entry = entries[item.id] ?? { o: 0, i: 0, c: 0, p: 0 };
      const opening = sanitizeQty(entry.o);
      const indentQty = sanitizeQty(entry.i);
      const countNoteQty = sanitizeQty(entry.c);
      const presentStock = sanitizeQty(entry.p);
      const stockIn = indentQty + countNoteQty;
      const stockOut = opening + stockIn - presentStock;

      const threshold = item.minThreshold > 0 ? item.minThreshold : defaultThreshold;
      let status: ComputedSheetRow['status'] = 'ok';
      if (stockOut < 0) {
        status = 'variance';
      } else if (presentStock === 0 && (opening > 0 || stockIn > 0)) {
        status = 'zero';
      } else if (presentStock > 0 && presentStock <= threshold) {
        status = 'low';
      } else if (presentStock === 0 && threshold > 0) {
        status = 'zero';
      }

      const hasActivity = opening > 0 || indentQty > 0 || countNoteQty > 0 || presentStock > 0;

      return {
        ...item,
        opening,
        indentQty,
        countNoteQty,
        stockIn,
        presentStock,
        stockOut,
        status,
        hasActivity,
      };
    });
}

export function sanitizeQty(val: unknown): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100) / 100;
}

export function buildDailySheetSnapshot(
  dateKey: string,
  catalog: CatalogItem[],
  entries: Record<string, DailyItemEntry>,
  defaultThreshold: number,
  options: {
    openingSource: OpeningSource;
    previousDateKey?: string;
    notes?: string;
    syncedToCloud?: boolean;
  }
): DailySheet {
  const rows = computeSheetRows(catalog, entries, defaultThreshold);
  const compactEntries: Record<string, DailyItemEntry> = {};

  let totalOpening = 0;
  let totalIndent = 0;
  let totalCountNote = 0;
  let totalStockIn = 0;
  let totalPresent = 0;
  let totalStockOut = 0;
  let zeroStockCount = 0;
  let lowStockCount = 0;
  let varianceCount = 0;

  for (const r of rows) {
    if (r.opening > 0 || r.indentQty > 0 || r.countNoteQty > 0 || r.presentStock > 0) {
      compactEntries[r.id] = {
        o: r.opening,
        i: r.indentQty,
        c: r.countNoteQty,
        p: r.presentStock,
      };
    }
    totalOpening += r.opening;
    totalIndent += r.indentQty;
    totalCountNote += r.countNoteQty;
    totalStockIn += r.stockIn;
    totalPresent += r.presentStock;
    totalStockOut += r.stockOut;
    if (r.status === 'zero') zeroStockCount += 1;
    if (r.status === 'low') lowStockCount += 1;
    if (r.status === 'variance') varianceCount += 1;
  }

  return {
    dateKey,
    year: Number(dateKey.slice(0, 4)),
    openingSource: options.openingSource,
    previousDateKey: options.previousDateKey ?? '',
    notes: (options.notes ?? '').slice(0, 1000),
    totalItems: rows.length,
    totalOpening: round2(totalOpening),
    totalIndent: round2(totalIndent),
    totalCountNote: round2(totalCountNote),
    totalStockIn: round2(totalStockIn),
    totalPresent: round2(totalPresent),
    totalStockOut: round2(totalStockOut),
    zeroStockCount,
    lowStockCount,
    varianceCount,
    entries: compactEntries,
    updatedAtIso: new Date().toISOString(),
    syncedToCloud: options.syncedToCloud ?? false,
  };
}

export function toDateIndexSummary(sheet: DailySheet): DateIndexSummary {
  return {
    o: sheet.totalOpening,
    i: sheet.totalIndent,
    c: sheet.totalCountNote,
    in: sheet.totalStockIn,
    p: sheet.totalPresent,
    out: sheet.totalStockOut,
    z: sheet.zeroStockCount,
    l: sheet.lowStockCount,
    v: sheet.varianceCount,
    u: sheet.updatedAtIso,
  };
}

export function hasClosingStock(sheet: DailySheet | null | undefined): boolean {
  if (!sheet) return false;
  if (sheet.totalPresent > 0) return true;
  for (const entry of Object.values(sheet.entries || {})) {
    if (sanitizeQty(entry.p) > 0) return true;
  }
  return false;
}

/**
 * Finds the most recent prior sheet that actually has closing (present) stock recorded.
 * Skips missing days (like Sunday) AND empty/zero-closing intermediate sheets so the
 * last working day's closing stock always carries forward to the next active day.
 */
export function findMostRecentPreviousSheet(
  targetDateKey: string,
  allSheets: Record<string, DailySheet>
): DailySheet | null {
  const prevKeys = Object.keys(allSheets)
    .filter((k) => k < targetDateKey)
    .sort((a, b) => b.localeCompare(a));

  for (const key of prevKeys) {
    const candidate = allSheets[key];
    if (hasClosingStock(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function buildCarryForwardEntries(previousSheet: DailySheet | null): Record<string, DailyItemEntry> {
  const entries: Record<string, DailyItemEntry> = {};
  if (!previousSheet) return entries;
  for (const [itemId, prevEntry] of Object.entries(previousSheet.entries)) {
    const closingStock = sanitizeQty(prevEntry.p);
    if (closingStock > 0) {
      entries[itemId] = {
        o: closingStock,
        i: 0,
        c: 0,
        p: 0,
      };
    }
  }
  return entries;
}

function applyOpeningFromSource(
  target: DailySheet,
  sourceSheet: DailySheet,
  catalog: CatalogItem[],
  defaultThreshold: number
): { sheet: DailySheet; changed: boolean } {
  const allIds = new Set([
    ...Object.keys(target.entries || {}),
    ...Object.keys(sourceSheet.entries || {}),
  ]);

  let changed = target.previousDateKey !== sourceSheet.dateKey;
  const nextEntries: Record<string, DailyItemEntry> = {};

  for (const id of allIds) {
    const sourceClose = sanitizeQty(sourceSheet.entries[id]?.p ?? 0);
    const cur = target.entries[id] ?? { o: 0, i: 0, c: 0, p: 0 };
    if (sanitizeQty(cur.o) !== sourceClose) {
      changed = true;
    }
    if (sourceClose > 0 || cur.i > 0 || cur.c > 0 || cur.p > 0) {
      nextEntries[id] = {
        o: sourceClose,
        i: sanitizeQty(cur.i),
        c: sanitizeQty(cur.c),
        p: sanitizeQty(cur.p),
      };
    }
  }

  if (!changed) {
    return { sheet: target, changed: false };
  }

  const rebuilt = buildDailySheetSnapshot(
    target.dateKey,
    catalog,
    nextEntries,
    defaultThreshold,
    {
      openingSource: 'previous_day',
      previousDateKey: sourceSheet.dateKey,
      notes: target.notes,
      syncedToCloud: false,
    }
  );
  return { sheet: rebuilt, changed: true };
}

/**
 * Reconciles every sheet chronologically so each day's opening stock strictly matches
 * the most recent prior day that has recorded closing stock (skipping missing or blank days
 * such as Sunday).
 */
export function reconcileOpeningChain(
  allSheets: Record<string, DailySheet>,
  catalog: CatalogItem[],
  defaultThreshold: number
): { sheets: Record<string, DailySheet>; changedSheets: DailySheet[] } {
  const nextSheets: Record<string, DailySheet> = { ...allSheets };
  const changedSheets: DailySheet[] = [];
  const sortedKeys = Object.keys(nextSheets).sort((a, b) => a.localeCompare(b));

  let lastClosingSheet: DailySheet | null = null;

  for (const dk of sortedKeys) {
    const existing = nextSheets[dk];
    if (!existing) continue;

    if (lastClosingSheet) {
      const { sheet: updated, changed } = applyOpeningFromSource(
        existing,
        lastClosingSheet,
        catalog,
        defaultThreshold
      );
      if (changed) {
        nextSheets[dk] = updated;
        changedSheets.push(updated);
      }
      if (hasClosingStock(updated)) {
        lastClosingSheet = updated;
      }
    } else if (hasClosingStock(existing)) {
      lastClosingSheet = existing;
    }
  }

  return { sheets: nextSheets, changedSheets };
}

export function cascadeOpeningForward(
  allSheets: Record<string, DailySheet>,
  changedDateKey: string,
  catalog: CatalogItem[],
  defaultThreshold: number
): { sheets: Record<string, DailySheet>; changedSheets: DailySheet[] } {
  const nextSheets: Record<string, DailySheet> = { ...allSheets };
  const changedSheets: DailySheet[] = [];
  const changedSheet = nextSheets[changedDateKey];
  if (!changedSheet) return { sheets: nextSheets, changedSheets };

  // Seed lastClosingSheet with the changed sheet if it has closing stock,
  // otherwise keep the most recent prior sheet that actually has closing stock.
  let lastClosingSheet: DailySheet | null = hasClosingStock(changedSheet)
    ? changedSheet
    : findMostRecentPreviousSheet(changedDateKey, nextSheets);

  if (!lastClosingSheet) return { sheets: nextSheets, changedSheets };

  const laterKeys = Object.keys(nextSheets)
    .filter((k) => k > changedDateKey)
    .sort((a, b) => a.localeCompare(b));

  for (const dk of laterKeys) {
    const existing = nextSheets[dk];
    if (!existing) continue;

    const { sheet: updated, changed } = applyOpeningFromSource(
      existing,
      lastClosingSheet,
      catalog,
      defaultThreshold
    );

    if (changed) {
      nextSheets[dk] = updated;
      changedSheets.push(updated);
    }

    // Only advance the carry-forward anchor if this day actually has closing stock recorded;
    // otherwise skip it (e.g., Sunday opened without stock listing) so the previous closing
    // stock keeps flowing into Monday.
    if (hasClosingStock(updated)) {
      lastClosingSheet = updated;
    }
  }

  return { sheets: nextSheets, changedSheets };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
