import React, { useMemo, useState } from 'react';
import { Download, FileText, Trash2 } from 'lucide-react';
import { exportReceiptToPdf } from '../lib/exports';
import {
  CatalogItem,
  formatShortDate,
  ReceiptRecord,
  ReceiptType,
  WorkspaceProfile,
} from '../types/inventory';

interface ReceiptsViewProps {
  selectedDate: string;
  receipts: ReceiptRecord[];
  catalog: CatalogItem[];
  profile: WorkspaceProfile;
  onSelectDate: (dateKey: string) => void;
  onDeleteReceipt: (receiptId: string) => void;
}

const TYPE_LABELS: Record<ReceiptType, string> = {
  stock_listing: 'Stock Listing',
  ipd_indent: 'IPD Indent',
  count_note: 'CountNote (LP)',
  manual_adjustment: 'Manual Entry',
};

export const ReceiptsView: React.FC<ReceiptsViewProps> = ({
  selectedDate,
  receipts,
  catalog,
  profile,
  onSelectDate,
  onDeleteReceipt,
}) => {
  const [scope, setScope] = useState<'date' | 'year' | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ReceiptType>('all');
  const [activeReceiptId, setActiveReceiptId] = useState<string | null>(
    receipts[0]?.id ?? null
  );

  const catalogMap = useMemo(() => {
    const map = new Map<string, CatalogItem>();
    catalog.forEach((item) => map.set(item.id, item));
    return map;
  }, [catalog]);

  const filteredReceipts = useMemo(() => {
    const yearStr = selectedDate.slice(0, 4);
    return receipts
      .filter((r) => {
        if (scope === 'date' && r.dateKey !== selectedDate) return false;
        if (scope === 'year' && !r.dateKey.startsWith(yearStr)) return false;
        if (typeFilter !== 'all' && r.type !== typeFilter) return false;
        return true;
      })
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey) || b.createdAtIso.localeCompare(a.createdAtIso));
  }, [receipts, scope, selectedDate, typeFilter]);

  const selectedReceipt =
    filteredReceipts.find((r) => r.id === activeReceiptId) || filteredReceipts[0] || null;

  const selectedLineItems = useMemo(() => {
    if (!selectedReceipt) return [];
    return Object.entries(selectedReceipt.items)
      .map(([itemId, qty]) => {
        const meta = catalogMap.get(itemId);
        return {
          itemId,
          srNo: meta?.srNo ?? 999,
          name: meta?.name ?? itemId,
          category: meta?.category ?? '—',
          unit: meta?.unit ?? '',
          qty,
        };
      })
      .sort((a, b) => {
        if (a.category !== b.category) {
          if (a.category === 'Medicine') return -1;
          if (b.category === 'Medicine') return 1;
        }
        if (a.srNo !== b.srNo) return a.srNo - b.srNo;
        return a.name.localeCompare(b.name);
      });
  }, [selectedReceipt, catalogMap]);

  return (
    <div className="space-y-5">
      {/* Filter Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Receipt &amp; Indent Archive
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Every uploaded Stock Listing, IPD Indent, and Summary Stock CountNote saved date-wise across years.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto sheet-scroll">
            {(
              [
                ['date', formatShortDate(selectedDate)],
                ['year', selectedDate.slice(0, 4)],
                ['all', 'All Years'],
              ] as ['date' | 'year' | 'all', string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setScope(k)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  scope === k
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | ReceiptType)}
            className="text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2"
          >
            <option value="all">All Types</option>
            <option value="ipd_indent">IPD Indent</option>
            <option value="count_note">CountNote (LP)</option>
            <option value="stock_listing">Stock Listing</option>
          </select>
        </div>
      </div>

      {/* Master-Detail Receipt Sheet */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
        {/* Left List */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
            Saved Receipt Sheets ({filteredReceipts.length})
          </div>
          <div className="divide-y divide-slate-100 max-h-[560px] overflow-y-auto sheet-scroll">
            {filteredReceipts.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No receipts recorded for this filter yet.
              </div>
            ) : (
              filteredReceipts.map((rcpt) => {
                const isActive = selectedReceipt?.id === rcpt.id;
                return (
                  <button
                    key={rcpt.id}
                    type="button"
                    onClick={() => setActiveReceiptId(rcpt.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      isActive ? 'bg-teal-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <p className={`text-xs font-semibold truncate ${isActive ? 'text-teal-900' : 'text-slate-900'}`}>
                      {rcpt.title}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {TYPE_LABELS[rcpt.type]} · {formatShortDate(rcpt.dateKey)}
                      {rcpt.referenceNo ? ` · ${rcpt.referenceNo}` : ''}
                    </p>
                    <p className="text-[11px] font-mono tabular-nums text-slate-600 mt-1">
                      {rcpt.itemCount} items · Total qty {rcpt.totalQty.toLocaleString()}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Detail Sheet */}
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col min-w-0">
          {!selectedReceipt ? (
            <div className="p-10 sm:p-12 text-center flex-1 flex flex-col items-center justify-center">
              <FileText className="w-8 h-8 text-slate-300 mb-2" />
              <p className="text-sm font-medium text-slate-700">Select a receipt to inspect</p>
              <p className="text-xs text-slate-500 mt-1">
                Import a Stock Listing, IPD Indent, or CountNote to archive receipt sheets automatically.
              </p>
            </div>
          ) : (
            <>
              <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-slate-900 break-words">{selectedReceipt.title}</h3>
                  <p className="text-xs text-slate-500 mt-0.5 break-words">
                    {TYPE_LABELS[selectedReceipt.type]} · {formatShortDate(selectedReceipt.dateKey)}
                    {selectedReceipt.referenceNo ? ` · Ref ${selectedReceipt.referenceNo}` : ''}
                    {selectedReceipt.sourceFileName ? ` · ${selectedReceipt.sourceFileName}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSelectDate(selectedReceipt.dateKey)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
                  >
                    Open Sheet
                  </button>
                  <button
                    type="button"
                    onClick={() => exportReceiptToPdf(selectedReceipt, catalogMap, profile)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteReceipt(selectedReceipt.id)}
                    className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                    title="Delete receipt record"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {selectedReceipt.notes && (
                <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  {selectedReceipt.notes}
                </div>
              )}

              <div className="overflow-x-auto max-h-[460px] sheet-scroll">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                    <tr>
                      <th className="py-2.5 px-4 w-12 text-center">#</th>
                      <th className="py-2.5 px-3 w-14 text-center">Sr No</th>
                      <th className="py-2.5 px-3">Item Name</th>
                      <th className="py-2.5 px-3">Category</th>
                      <th className="py-2.5 px-4 text-right w-24">Quantity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedLineItems.map((line, i) => (
                      <tr key={line.itemId} className="hover:bg-slate-50">
                        <td className="py-2 px-4 text-center font-mono tabular-nums text-slate-400">
                          {i + 1}
                        </td>
                        <td className="py-2 px-3 text-center font-mono tabular-nums text-slate-500">
                          {line.srNo}
                        </td>
                        <td className="py-2 px-3 text-slate-900 font-medium">{line.name}</td>
                        <td className="py-2 px-3 text-slate-600 whitespace-nowrap">{line.category}</td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-teal-800">
                          {line.qty.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 border-t border-slate-300 font-semibold text-slate-900">
                      <td colSpan={3} className="py-2.5 px-4">
                        Total ({selectedLineItems.length} items)
                      </td>
                      <td className="py-2.5 px-3" />
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {selectedReceipt.totalQty.toLocaleString()}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
