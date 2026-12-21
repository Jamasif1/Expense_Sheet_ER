import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  Download,
  FileSpreadsheet,
  Plus,
  Printer,
  Search,
  Upload,
} from 'lucide-react';
import { MissingUploadItem } from '../lib/sheetMath';
import {
  ComputedSheetRow,
  DailyItemEntry,
  DailySheet,
  FilterTag,
  formatShortDate,
  ItemCategory,
  WorkspaceProfile,
} from '../types/inventory';

type SheetFilter =
  | 'all'
  | 'moved'
  | 'stock_in'
  | 'alerts'
  | 'antibiotic'
  | 'lp'
  | 'medicine'
  | 'surgical'
  | 'present_list';

interface DailySheetViewProps {
  sheet: DailySheet;
  rows: ComputedSheetRow[];
  profile: WorkspaceProfile;
  initialFilter?: string;
  initialHideZeroRows?: boolean;
  printRequestToken?: number;
  missingUploads?: MissingUploadItem[];
  onGoToUpload?: (mode: MissingUploadItem['mode']) => void;
  onUpdateCell: (itemId: string, field: keyof DailyItemEntry | 'stock_in', value: number) => void;
  onUpdateNotes: (notes: string) => void;
  onAddCatalogItem: (item: {
    name: string;
    category: ItemCategory;
    filterTag: FilterTag;
    unit: string;
    minThreshold: number;
  }) => void;
  onExportExcel: (hideZeroRows: boolean, presentOnly: boolean) => void;
  onExportPdf: (hideZeroRows: boolean, presentOnly: boolean) => void;
  onPrintA4: (presentOnly: boolean) => void;
}

export const DailySheetView: React.FC<DailySheetViewProps> = ({
  sheet,
  rows,
  profile,
  initialFilter,
  initialHideZeroRows,
  printRequestToken,
  missingUploads = [],
  onGoToUpload,
  onUpdateCell,
  onUpdateNotes,
  onAddCatalogItem,
  onExportExcel,
  onExportPdf,
  onPrintA4,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<SheetFilter>((initialFilter as SheetFilter) || 'all');
  const [hideZeroRows, setHideZeroRows] = useState(Boolean(initialHideZeroRows));
  const lastHandledPrintRef = React.useRef<number>(0);
  const isPresentListOnly = filter === 'present_list';

  React.useEffect(() => {
    if (initialFilter) {
      setFilter(initialFilter as SheetFilter);
    }
  }, [initialFilter]);

  React.useEffect(() => {
    if (typeof initialHideZeroRows === 'boolean') {
      setHideZeroRows(initialHideZeroRows);
    }
  }, [initialHideZeroRows]);

  React.useEffect(() => {
    if (
      printRequestToken &&
      printRequestToken > 0 &&
      lastHandledPrintRef.current !== printRequestToken
    ) {
      lastHandledPrintRef.current = printRequestToken;
      if (missingUploads.length > 0 && !isPresentListOnly) return;
      const timer = window.setTimeout(() => {
        onPrintA4(isPresentListOnly);
      }, 150);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [printRequestToken, onPrintA4, missingUploads.length, isPresentListOnly]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<ItemCategory>('Medicine');
  const [newFilterTag, setNewFilterTag] = useState<FilterTag>('');
  const [newUnit, setNewUnit] = useState('Nos');
  const [newThreshold, setNewThreshold] = useState(15);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if ((hideZeroRows || filter === 'present_list') && r.presentStock <= 0) return false;
      if (q && !r.name.toLowerCase().includes(q) && !String(r.srNo).includes(q)) return false;
      if (filter === 'moved') return r.stockOut !== 0 || r.stockIn > 0;
      if (filter === 'stock_in') return r.stockIn > 0;
      if (filter === 'alerts') return r.status !== 'ok';
      if (filter === 'antibiotic') return r.filterTag === 'Antibiotic';
      if (filter === 'lp') return r.filterTag === 'LP Item';
      if (filter === 'medicine') return r.category === 'Medicine';
      if (filter === 'surgical') return r.category === 'Surgical Disposable';
      return true;
    });
  }, [rows, search, filter, hideZeroRows]);

  const meds = useMemo(() => filteredRows.filter((r) => r.category === 'Medicine'), [filteredRows]);
  const surgical = useMemo(
    () => filteredRows.filter((r) => r.category === 'Surgical Disposable'),
    [filteredRows]
  );

  const counts = useMemo(() => {
    let openingCount = 0;
    let stockInCount = 0;
    let stockOutCount = 0;
    let presentCount = 0;
    for (const r of filteredRows) {
      if (r.opening > 0) openingCount += 1;
      if (r.stockIn > 0) stockInCount += 1;
      if (r.stockOut !== 0) stockOutCount += 1;
      if (r.presentStock > 0) presentCount += 1;
    }
    return {
      totalItems: filteredRows.length,
      openingCount,
      stockInCount,
      stockOutCount,
      presentCount,
    };
  }, [filteredRows]);

  const handleCreateItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    onAddCatalogItem({
      name: newName.trim(),
      category: newCategory,
      filterTag: newFilterTag,
      unit: newUnit.trim() || 'Nos',
      minThreshold: Math.max(0, Number(newThreshold) || 0),
    });
    setNewName('');
    setShowAddModal(false);
  };

  const activeMissing = isPresentListOnly
    ? missingUploads.filter((m) => m.mode === 'stock_listing')
    : missingUploads;
  const isIncomplete = activeMissing.length > 0;

  return (
    <div className="space-y-4">
      {isIncomplete && (
        <div className="no-print bg-red-50 border border-red-200 rounded-xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-red-900">
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-semibold">
                Cannot print or export — missing upload{activeMissing.length > 1 ? 's' : ''}:{' '}
                {activeMissing.map((m) => m.label).join(', ')}
              </p>
              <p className="text-red-800 mt-0.5">
                {isPresentListOnly
                  ? `Upload the Stock Listing for ${formatShortDate(sheet.dateKey)} to export or print the Present Stock List.`
                  : `Upload all required files for ${formatShortDate(sheet.dateKey)} to generate the complete print-ready sheet.`}
              </p>
            </div>
          </div>
          {onGoToUpload && (
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {activeMissing.map((m) => (
                <button
                  key={m.mode}
                  type="button"
                  onClick={() => onGoToUpload(m.mode)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg whitespace-nowrap"
                >
                  <Upload className="w-3 h-3" />
                  Upload {m.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Toolbar (hidden when printing A4 sheet) */}
      <div className="no-print bg-white border border-slate-200 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 sm:gap-3">
          <div className="relative flex-1 xl:max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search item name or Sr No..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/25 focus:border-teal-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Item
            </button>
            <button
              type="button"
              disabled={isIncomplete}
              onClick={() => {
                if (!isIncomplete) onExportExcel(hideZeroRows, isPresentListOnly);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0"
              title={
                isIncomplete
                  ? `Missing: ${activeMissing.map((m) => m.label).join(', ')}`
                  : isPresentListOnly
                    ? 'Export Present Stock List (.xlsx)'
                    : 'Export Excel (.xlsx)'
              }
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Excel
            </button>
            <button
              type="button"
              disabled={isIncomplete}
              onClick={() => {
                if (!isIncomplete) onExportPdf(hideZeroRows, isPresentListOnly);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0"
              title={
                isIncomplete
                  ? `Missing: ${activeMissing.map((m) => m.label).join(', ')}`
                  : isPresentListOnly
                    ? 'Export Present Stock List PDF'
                    : 'Export PDF'
              }
            >
              <Download className="w-3.5 h-3.5" />
              PDF
            </button>
            <button
              type="button"
              disabled={isIncomplete}
              onClick={() => {
                if (!isIncomplete) onPrintA4(isPresentListOnly);
              }}
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 sm:py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0"
              title={
                isIncomplete
                  ? `Missing: ${activeMissing.map((m) => m.label).join(', ')}`
                  : isPresentListOnly
                    ? 'Print Present Stock List (A4)'
                    : 'Print A4 Sheet'
              }
            >
              <Printer className="w-3.5 h-3.5" />
              Print A4
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto sheet-scroll">
            {(
              [
                ['all', 'All Items'],
                ['present_list', 'Present Stock List'],
                ['moved', 'Moved Today'],
                ['stock_in', 'Stock In'],
                ['alerts', 'Alerts'],
                ['antibiotic', 'Antibiotic'],
                ['lp', 'LP Item'],
                ['medicine', 'Medicines'],
                ['surgical', 'Surgical'],
              ] as [SheetFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none whitespace-nowrap shrink-0">
            <input
              type="checkbox"
              checked={hideZeroRows}
              onChange={(e) => setHideZeroRows(e.target.checked)}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            Hide zero present stock rows (compact A4 print)
          </label>
        </div>
      </div>

      {/* Main Sheet Container (Becomes A4 Print Sheet!) */}
      <div className="print-sheet-wrapper bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* A4 Print-Only Facility Subheader (no duplicate table title) */}
        <div className="print-only px-1 pb-1.5 mb-0.5">
          <div className="flex items-end justify-between">
            <h1 className="text-[11px] font-bold text-black">{profile.facilityName}</h1>
            <p className="text-[7.5px] font-mono text-black">
              {isPresentListOnly
                ? `Present Stock List · ${formatShortDate(sheet.dateKey)}`
                : 'Opening + Indent (Stock-in) − Present Stock = Stock Out'}
            </p>
          </div>
        </div>

        {/* Screen Sheet Banner */}
        <div className="no-print px-5 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 text-xs">
            <span className="font-semibold text-slate-900">
              {isPresentListOnly
                ? `Present Stock List: ${formatShortDate(sheet.dateKey)}`
                : `Emergency Expense Detailed Sheet: ${formatShortDate(sheet.dateKey)}`}
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-600 font-mono tabular-nums">
              {filteredRows.length} items shown
            </span>
          </div>
          <p className="text-xs font-mono text-slate-600 tabular-nums">
            {isPresentListOnly
              ? 'Sr # · Name of Items · Present Stock'
              : 'Stock In = Indent + CountNote · Stock Out = Opening + Stock In − Present'}
          </p>
        </div>

        <div className="overflow-auto max-h-[72vh] sheet-scroll">
          <table className="print-table table-auto w-full text-left border-collapse border border-slate-900 text-xs">
            <thead className="sticky top-0 z-10 bg-white text-slate-900">
              <tr className="bg-slate-50 font-bold text-[12px] text-slate-900">
                <th
                  colSpan={isPresentListOnly ? 2 : 4}
                  className="py-1.5 px-3 text-center border border-slate-900 font-bold"
                >
                  {isPresentListOnly
                    ? 'Present Stock List:'
                    : 'Emergency Expense Detailed Sheet:'}
                </th>
                <th
                  colSpan={isPresentListOnly ? 1 : 2}
                  className="py-1.5 px-2 text-center border border-slate-900 font-bold font-mono tabular-nums whitespace-nowrap"
                >
                  {formatShortDate(sheet.dateKey)}
                </th>
              </tr>
              {isPresentListOnly ? (
                <tr className="bg-slate-100 text-[11px] font-bold text-slate-900 leading-tight">
                  <th className="col-fit py-1.5 px-1.5 text-center border border-slate-900 align-middle whitespace-nowrap">Sr #</th>
                  <th className="col-name py-1.5 px-2 text-center border border-slate-900 align-middle">Name of Items</th>
                  <th className="col-fit py-1.5 px-2 text-center border border-slate-900 align-middle whitespace-nowrap">
                    <div>Present</div>
                    <div>Stock</div>
                  </th>
                </tr>
              ) : (
                <tr className="bg-slate-100 text-[11px] font-bold text-slate-900 leading-tight">
                  <th className="col-fit py-1.5 px-1.5 text-center border border-slate-900 align-middle whitespace-nowrap">Sr #</th>
                  <th className="col-fit py-1.5 px-1.5 text-center border border-slate-900 align-middle whitespace-nowrap">Opening</th>
                  <th className="col-name py-1.5 px-2 text-center border border-slate-900 align-middle">Name of Items</th>
                  <th className="col-fit py-1.5 px-1.5 text-center bg-teal-50/80 text-teal-950 border border-slate-900 align-middle whitespace-nowrap">
                    <div>Indent</div>
                    <div className="text-[10px] font-semibold text-teal-800">(Stock-in)</div>
                  </th>
                  <th className="col-fit py-1.5 px-1.5 text-center border border-slate-900 align-middle whitespace-nowrap">
                    <div>Stock</div>
                    <div>Out</div>
                  </th>
                  <th className="col-fit py-1.5 px-1.5 text-center border border-slate-900 align-middle whitespace-nowrap">
                    <div>Present</div>
                    <div>Stock</div>
                  </th>
                </tr>
              )}
            </thead>
            <tbody>
              {meds.map((row) => (
                <SheetRow
                  key={row.id}
                  row={row}
                  presentOnly={isPresentListOnly}
                  onUpdateCell={onUpdateCell}
                />
              ))}

              {surgical.length > 0 && (
                isPresentListOnly ? (
                  <tr className="print-section-row bg-[#FEF08A]">
                    <td className="col-fit py-1 px-1.5 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                    <td className="col-name py-1 px-2 text-center font-bold text-slate-900 text-xs border border-slate-900">
                      Surgical Disposable Items
                    </td>
                    <td className="col-fit py-1 px-2 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                  </tr>
                ) : (
                  <tr className="print-section-row bg-[#FEF08A]">
                    <td className="col-fit py-1 px-1.5 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                    <td className="col-fit py-1 px-1.5 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                    <td className="col-name py-1 px-2 text-center font-bold text-slate-900 text-xs border border-slate-900">
                      Surgical Disposable Items
                    </td>
                    <td className="col-fit py-1 px-1.5 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                    <td className="col-fit py-1 px-1.5 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                    <td className="col-fit py-1 px-1.5 text-center font-mono text-slate-700 border border-slate-900 whitespace-nowrap">-</td>
                  </tr>
                )
              )}

              {surgical.map((row) => (
                <SheetRow
                  key={row.id}
                  row={row}
                  presentOnly={isPresentListOnly}
                  onUpdateCell={onUpdateCell}
                />
              ))}

              {filteredRows.length === 0 && (
                <tr>
                  <td
                    colSpan={isPresentListOnly ? 3 : 6}
                    className="py-10 text-center text-slate-500 border border-slate-400"
                  >
                    No items match the current search or filter.
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              {isPresentListOnly ? (
                <tr className="bg-slate-100 font-bold text-slate-900 text-xs">
                  <td className="col-fit py-1.5 px-1.5 text-center font-mono tabular-nums border border-slate-900 whitespace-nowrap">
                    {counts.totalItems}
                  </td>
                  <td className="col-name py-1.5 px-2 border border-slate-900">Total Stock Count (Items)</td>
                  <td className="col-fit py-1.5 px-2 text-right font-mono tabular-nums border border-slate-900 whitespace-nowrap">
                    {counts.presentCount}
                  </td>
                </tr>
              ) : (
                <tr className="bg-slate-100 font-bold text-slate-900 text-xs">
                  <td className="col-fit py-1.5 px-1.5 text-center font-mono tabular-nums border border-slate-900 whitespace-nowrap">
                    {counts.totalItems}
                  </td>
                  <td className="col-fit py-1.5 px-1.5 text-right font-mono tabular-nums border border-slate-900 whitespace-nowrap">
                    {counts.openingCount}
                  </td>
                  <td className="col-name py-1.5 px-2 border border-slate-900">Total Stock Count (Items)</td>
                  <td className="col-fit py-1.5 px-1.5 text-right font-mono tabular-nums text-teal-950 bg-teal-50/80 border border-slate-900 whitespace-nowrap">
                    {counts.stockInCount}
                  </td>
                  <td className="col-fit py-1.5 px-1.5 text-right font-mono tabular-nums border border-slate-900 whitespace-nowrap">
                    {counts.stockOutCount}
                  </td>
                  <td className="col-fit py-1.5 px-1.5 text-right font-mono tabular-nums border border-slate-900 whitespace-nowrap">
                    {counts.presentCount}
                  </td>
                </tr>
              )}
            </tfoot>
          </table>
        </div>

        {/* A4 Print-Only Signatures Footer */}
        <div className="print-only mt-4 pt-3 border-t border-slate-400 flex items-center justify-between text-[9px] text-slate-800 px-2">
          <div>Prepared By: {profile.preparedBy || '______________________'}</div>
          <div>Checked By: {profile.checkedBy || '______________________'}</div>
          <div>Medical Officer / In-Charge: ______________________</div>
        </div>
      </div>

      {/* Daily Sheet Notes */}
      <div className="no-print bg-white border border-slate-200 rounded-xl p-4">
        <label className="block text-xs font-medium text-slate-700 mb-1.5">
          Daily Shift Notes &amp; Reconciliation Remarks
        </label>
        <textarea
          value={sheet.notes}
          onChange={(e) => onUpdateNotes(e.target.value)}
          rows={2}
          placeholder="Add notes for this date (e.g., emergency indent numbers, LP vendor bills, stock count observations)..."
          className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/25 focus:border-teal-600"
        />
      </div>

      {/* Add Item Modal */}
      {showAddModal && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-lg">
            <h3 className="text-base font-semibold text-slate-900">Add New Item to Master Catalog</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Appears across all future daily sheets and auto-matches during Excel imports.
            </p>
            <form onSubmit={handleCreateItem} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Item Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Ceftriaxone - Injection (IV) - 2 gm"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-teal-600"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as ItemCategory)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  >
                    <option value="Medicine">Medicine</option>
                    <option value="Surgical Disposable">Surgical Disposable</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Filter Tag</label>
                  <select
                    value={newFilterTag}
                    onChange={(e) => setNewFilterTag(e.target.value as FilterTag)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  >
                    <option value="">None</option>
                    <option value="Antibiotic">Antibiotic</option>
                    <option value="LP Item">LP Item</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Unit</label>
                  <input
                    type="text"
                    value={newUnit}
                    onChange={(e) => setNewUnit(e.target.value)}
                    placeholder="Amp / Vial / Nos"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Min Alert Stock</label>
                  <input
                    type="number"
                    min={0}
                    value={newThreshold}
                    onChange={(e) => setNewThreshold(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                  Add Item
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

interface SheetRowProps {
  row: ComputedSheetRow;
  presentOnly: boolean;
  onUpdateCell: (itemId: string, field: keyof DailyItemEntry | 'stock_in', value: number) => void;
}

const SheetRow: React.FC<SheetRowProps> = React.memo(({ row, presentOnly, onUpdateCell }) => {
  const numChange = (field: keyof DailyItemEntry | 'stock_in', raw: string) => {
    const val = raw === '' ? 0 : Math.max(0, Number(raw));
    if (!Number.isFinite(val)) return;
    onUpdateCell(row.id, field, Math.round(val * 100) / 100);
  };

  const stockInTooltip =
    row.indentQty > 0 && row.countNoteQty > 0
      ? `Indent: ${row.indentQty} + CountNote: ${row.countNoteQty} = ${row.stockIn}`
      : row.countNoteQty > 0
        ? `CountNote: ${row.countNoteQty}`
        : row.indentQty > 0
          ? `Indent: ${row.indentQty}`
          : 'Indent (Stock In)';

  return (
    <tr
      className={`transition-colors ${
        !presentOnly && row.status === 'variance'
          ? 'bg-violet-50/40 hover:bg-violet-50/70'
          : row.status === 'zero' && row.hasActivity
            ? 'bg-red-50/35 hover:bg-red-50/60'
            : 'hover:bg-slate-50'
      }`}
    >
      <td className="col-fit py-0.5 px-1.5 text-center font-mono tabular-nums text-slate-700 border border-slate-400 whitespace-nowrap">
        {row.srNo}
      </td>
      {!presentOnly && (
        <td className="col-fit py-0.5 px-1 text-right border border-slate-400 whitespace-nowrap">
          <span className="print-only font-mono tabular-nums">
            {row.opening > 0 ? row.opening.toLocaleString() : '-'}
          </span>
          <input
            type="number"
            min={0}
            value={row.opening === 0 ? '' : row.opening}
            placeholder="-"
            onChange={(e) => numChange('o', e.target.value)}
            className="sheet-num-input no-print w-14 sm:w-16 text-right font-mono tabular-nums text-xs px-1 py-1 sm:py-0.5 rounded border border-transparent hover:border-slate-300 focus:border-teal-600 focus:bg-white focus:outline-none bg-transparent"
            aria-label={`Opening stock for ${row.name}`}
          />
        </td>
      )}
      <td className="col-name py-1 sm:py-0.5 px-2 text-slate-900 leading-snug border border-slate-400 break-words">{row.name}</td>
      {!presentOnly && (
        <>
          <td className="col-fit py-0.5 px-1 text-right bg-teal-50/35 border border-slate-400 whitespace-nowrap" title={stockInTooltip}>
            <span className="print-only font-mono tabular-nums font-medium">
              {row.stockIn > 0 ? row.stockIn.toLocaleString() : '-'}
            </span>
            <input
              type="number"
              min={0}
              value={row.stockIn === 0 ? '' : row.stockIn}
              placeholder="-"
              onChange={(e) => numChange('stock_in', e.target.value)}
              className="sheet-num-input no-print w-14 sm:w-16 text-right font-mono tabular-nums text-xs font-semibold text-teal-900 px-1 py-1 sm:py-0.5 rounded border border-transparent hover:border-teal-300 focus:border-teal-600 focus:bg-white focus:outline-none bg-transparent"
              aria-label={`Indent (Stock-in) for ${row.name}`}
            />
          </td>
          <td
            className={`col-fit py-0.5 px-1.5 text-right font-mono tabular-nums font-medium border border-slate-400 whitespace-nowrap ${
              row.stockOut < 0
                ? 'text-violet-700 font-semibold'
                : row.stockOut > 0
                  ? 'text-slate-900'
                  : 'text-slate-400'
            }`}
          >
            {row.stockOut !== 0 ? row.stockOut.toLocaleString() : '-'}
          </td>
        </>
      )}
      <td className="col-fit py-0.5 px-1 text-right border border-slate-400 whitespace-nowrap">
        <span className="print-only font-mono tabular-nums">
          {row.presentStock > 0 ? row.presentStock.toLocaleString() : '-'}
        </span>
        <input
          type="number"
          min={0}
          value={row.presentStock === 0 ? '' : row.presentStock}
          placeholder="-"
          onChange={(e) => numChange('p', e.target.value)}
          className={`sheet-num-input no-print w-14 sm:w-16 text-right font-mono tabular-nums text-xs font-semibold px-1 py-1 sm:py-0.5 rounded border border-transparent hover:border-slate-300 focus:border-teal-600 focus:bg-white focus:outline-none bg-transparent ${
            row.status === 'zero' && row.hasActivity
              ? 'text-red-700'
              : row.status === 'low'
                ? 'text-amber-700'
                : 'text-slate-900'
          }`}
          aria-label={`Present stock for ${row.name}`}
        />
      </td>
    </tr>
  );
});
SheetRow.displayName = 'SheetRow';
