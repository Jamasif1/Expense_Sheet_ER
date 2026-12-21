export type ItemCategory = 'Medicine' | 'Surgical Disposable';

export type FilterTag = '' | 'Antibiotic' | 'LP Item';

export type OpeningSource = 'previous_day' | 'manual' | 'carry_forward';

export type ReceiptType =
  | 'stock_listing'
  | 'ipd_indent'
  | 'count_note'
  | 'manual_adjustment';

export interface CatalogItem {
  id: string;
  srNo: number;
  name: string;
  category: ItemCategory;
  filterTag: FilterTag;
  unit: string;
  minThreshold: number;
  active: boolean;
}

export interface DailyItemEntry {
  o: number; // Opening Stock
  i: number; // IPD Indent Qty (added to Stock In)
  c: number; // Summary Stock CountNote / IPD LP CountNote Qty (added to Stock In)
  p: number; // Present Stock (from Stock Listing)
}

export interface ComputedSheetRow extends CatalogItem {
  opening: number;
  indentQty: number;
  countNoteQty: number;
  stockIn: number; // indentQty + countNoteQty
  presentStock: number;
  stockOut: number; // opening + stockIn - presentStock
  status: 'ok' | 'low' | 'zero' | 'variance';
  hasActivity: boolean;
}

export interface DailySheet {
  dateKey: string; // YYYY-MM-DD
  year: number;
  openingSource: OpeningSource;
  previousDateKey: string;
  notes: string;
  totalItems: number;
  totalOpening: number;
  totalIndent: number;
  totalCountNote: number;
  totalStockIn: number;
  totalPresent: number;
  totalStockOut: number;
  zeroStockCount: number;
  lowStockCount: number;
  varianceCount: number;
  entries: Record<string, DailyItemEntry>;
  updatedAtIso: string;
  syncedToCloud?: boolean;
}

export interface DateIndexSummary {
  o: number; // totalOpening
  i: number; // totalIndent
  c: number; // totalCountNote
  in: number; // totalStockIn
  p: number; // totalPresent
  out: number; // totalStockOut
  z: number; // zeroStockCount
  l: number; // lowStockCount
  v: number; // varianceCount
  u: string; // updatedAtIso
}

export interface ReceiptRecord {
  id: string;
  dateKey: string;
  year: number;
  type: ReceiptType;
  title: string;
  referenceNo: string;
  sourceFileName: string;
  notes: string;
  itemCount: number;
  totalQty: number;
  items: Record<string, number>;
  createdAtIso: string;
  syncedToCloud?: boolean;
}

export interface WorkspaceProfile {
  facilityName: string;
  departmentName: string;
  preparedBy: string;
  checkedBy: string;
  defaultLowStockThreshold: number;
  updatedAtIso: string;
}

export interface ParsedImportLine {
  rawName: string;
  qty: number;
  occurrences: number;
  matchedItemId: string | null;
  matchedItemName: string | null;
  matchType: 'exact' | 'normalized' | 'fuzzy' | 'unmatched';
  subcategoryHint?: string;
}

export interface LocalDatabaseSnapshot {
  version: number;
  profile: WorkspaceProfile;
  catalog: CatalogItem[];
  catalogVersion: number;
  sheets: Record<string, DailySheet>;
  receipts: ReceiptRecord[];
}

export const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const VALID_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export function formatShortDate(dateKey: string): string {
  if (!DATE_KEY_PATTERN.test(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function getTodayDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}
