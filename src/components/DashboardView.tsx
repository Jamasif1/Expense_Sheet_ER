import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, AlertTriangle, PackageX, Printer, TrendingDown, Upload } from 'lucide-react';
import {
  ComputedSheetRow,
  DailySheet,
  DateIndexSummary,
  formatShortDate,
} from '../types/inventory';

type AlertFilter = 'all' | 'zero' | 'low' | 'variance' | 'antibiotic' | 'lp';

interface DashboardViewProps {
  selectedDate: string;
  currentSheet: DailySheet;
  rows: ComputedSheetRow[];
  dateIndex: Record<string, DateIndexSummary>;
  onSelectDate: (dateKey: string) => void;
  onGoToSheet: (filter?: string) => void;
  onGoToImport: (mode?: 'stock_listing' | 'ipd_indent' | 'count_note') => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  selectedDate,
  currentSheet,
  rows,
  dateIndex,
  onSelectDate,
  onGoToSheet,
  onGoToImport,
}) => {
  const [alertFilter, setAlertFilter] = useState<AlertFilter>('all');
  const [selectedYear, setSelectedYear] = useState<string>(selectedDate.slice(0, 4));
  const [isNarrowScreen, setIsNarrowScreen] = useState<boolean>(
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );

  useEffect(() => {
    setSelectedYear(selectedDate.slice(0, 4));
  }, [selectedDate]);

  useEffect(() => {
    const onResize = () => setIsNarrowScreen(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const availableYears = useMemo(() => {
    const set = new Set<string>([selectedDate.slice(0, 4)]);
    Object.keys(dateIndex).forEach((k) => set.add(k.slice(0, 4)));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [dateIndex, selectedDate]);

  const alertRows = useMemo(() => {
    const flagged = rows.filter((r) => r.status !== 'ok');
    return flagged
      .filter((r) => {
        if (alertFilter === 'all') return true;
        if (alertFilter === 'zero') return r.status === 'zero';
        if (alertFilter === 'low') return r.status === 'low';
        if (alertFilter === 'variance') return r.status === 'variance';
        if (alertFilter === 'antibiotic') return r.filterTag === 'Antibiotic';
        if (alertFilter === 'lp') return r.filterTag === 'LP Item';
        return true;
      })
      .sort((a, b) => {
        const rank = { variance: 0, zero: 1, low: 2, ok: 3 };
        return rank[a.status] - rank[b.status] || a.presentStock - b.presentStock;
      });
  }, [rows, alertFilter]);

  const topConsumedData = useMemo(() => {
    const maxLen = isNarrowScreen ? 16 : 24;
    return rows
      .filter((r) => r.stockOut > 0)
      .sort((a, b) => b.stockOut - a.stockOut)
      .slice(0, 8)
      .map((r) => ({
        name: r.name.length > maxLen ? r.name.slice(0, maxLen) + '…' : r.name,
        fullName: r.name,
        stockOut: r.stockOut,
        present: r.presentStock,
      }));
  }, [rows, isNarrowScreen]);

  const trendData = useMemo(() => {
    return Object.entries(dateIndex)
      .filter(([dk]) => dk.startsWith(selectedYear))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-30)
      .map(([dk, s]) => ({
        dateKey: dk,
        label: dk.slice(5),
        stockIn: s.in,
        stockOut: s.out,
        present: s.p,
      }));
  }, [dateIndex, selectedYear]);

  const monthlySummary = useMemo(() => {
    const buckets: Record<
      string,
      { month: string; days: number; indent: number; countNote: number; stockIn: number; stockOut: number; latestDate: string }
    > = {};
    for (const [dk, s] of Object.entries(dateIndex)) {
      if (!dk.startsWith(selectedYear)) continue;
      const monthKey = dk.slice(0, 7);
      if (!buckets[monthKey]) {
        buckets[monthKey] = {
          month: monthKey,
          days: 0,
          indent: 0,
          countNote: 0,
          stockIn: 0,
          stockOut: 0,
          latestDate: dk,
        };
      }
      buckets[monthKey].days += 1;
      buckets[monthKey].indent += s.i;
      buckets[monthKey].countNote += s.c;
      buckets[monthKey].stockIn += s.in;
      buckets[monthKey].stockOut += s.out;
      if (dk > buckets[monthKey].latestDate) buckets[monthKey].latestDate = dk;
    }
    return Object.values(buckets).sort((a, b) => b.month.localeCompare(a.month));
  }, [dateIndex, selectedYear]);

  const recentDates = useMemo(() => {
    return Object.entries(dateIndex)
      .filter(([dk]) => dk.startsWith(selectedYear))
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, 12);
  }, [dateIndex, selectedYear]);

  const totalAlerts =
    currentSheet.zeroStockCount + currentSheet.lowStockCount + currentSheet.varianceCount;

  const alertSheetFilter =
    alertFilter === 'antibiotic' || alertFilter === 'lp' ? alertFilter : 'alerts';

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Formula Summary & Quick Workflow Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Selected Date · {formatShortDate(selectedDate)}
            {currentSheet.previousDateKey ? ` · Opening from ${formatShortDate(currentSheet.previousDateKey)}` : ''}
          </p>
          <h2 className="mt-1 text-xl font-semibold text-slate-900 tracking-tight text-balance">
            Daily Stock Balance &amp; Movement Alerts
          </h2>
          <p className="mt-1 text-xs text-slate-600 font-mono tabular-nums">
            Opening ({currentSheet.totalOpening.toLocaleString()}) + Stock In (
            {currentSheet.totalStockIn.toLocaleString()}) − Present (
            {currentSheet.totalPresent.toLocaleString()}) = Stock Out (
            <span className={currentSheet.totalStockOut < 0 ? 'text-violet-700 font-semibold' : 'text-teal-700 font-semibold'}>
              {currentSheet.totalStockOut.toLocaleString()}
            </span>
            )
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onGoToImport('stock_listing')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            Start Daily Steps (1→4)
          </button>
          <button
            type="button"
            onClick={() => onGoToSheet('all')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Open Print Sheet
          </button>
        </div>
      </div>

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 min-w-0">
          <p className="text-xs font-medium text-slate-500">Opening Stock</p>
          <p className="mt-1 sm:mt-1.5 text-xl sm:text-2xl font-semibold text-slate-900 font-mono tabular-nums truncate">
            {currentSheet.totalOpening.toLocaleString()}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-slate-500 truncate">
            {currentSheet.openingSource === 'previous_day'
              ? 'From previous close'
              : currentSheet.openingSource === 'carry_forward'
                ? 'Auto carried forward'
                : 'Manual baseline'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 min-w-0">
          <p className="text-xs font-medium text-slate-500">Stock In (Receipts)</p>
          <p className="mt-1 sm:mt-1.5 text-xl sm:text-2xl font-semibold text-teal-700 font-mono tabular-nums truncate">
            {currentSheet.totalStockIn.toLocaleString()}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-slate-500 font-mono tabular-nums truncate">
            Ind {currentSheet.totalIndent.toLocaleString()} · CN{' '}
            {currentSheet.totalCountNote.toLocaleString()}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 min-w-0">
          <p className="text-xs font-medium text-slate-500">Stock Out (Used)</p>
          <p className="mt-1 sm:mt-1.5 text-xl sm:text-2xl font-semibold text-slate-900 font-mono tabular-nums truncate">
            {currentSheet.totalStockOut.toLocaleString()}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-slate-500 truncate">
            Open + In − Present
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 min-w-0">
          <p className="text-xs font-medium text-slate-500">Present Stock</p>
          <p className="mt-1 sm:mt-1.5 text-xl sm:text-2xl font-semibold text-slate-900 font-mono tabular-nums truncate">
            {currentSheet.totalPresent.toLocaleString()}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-slate-500 tabular-nums truncate">
            {totalAlerts} alert{totalAlerts === 1 ? '' : 's'} · {currentSheet.zeroStockCount} out ·{' '}
            {currentSheet.lowStockCount} low
          </p>
        </div>
      </div>

      {/* Stock Alerts Panel */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Stock Alerts &amp; Reconciliation Watch
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {currentSheet.zeroStockCount} out of stock · {currentSheet.lowStockCount} below minimum
              threshold · {currentSheet.varianceCount} negative stock-out variance
            </p>
          </div>
          <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto sheet-scroll">
            {(
              [
                ['all', 'All Alerts'],
                ['zero', 'Out of Stock'],
                ['low', 'Low Stock'],
                ['variance', 'Variance'],
                ['antibiotic', 'Antibiotics'],
                ['lp', 'LP Items'],
              ] as [AlertFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setAlertFilter(key)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  alertFilter === key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {alertRows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-slate-700">No items match this alert filter.</p>
            <p className="text-xs text-slate-500 mt-1">
              All monitored items on {formatShortDate(selectedDate)} are above their minimum thresholds.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[340px] sheet-scroll">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 w-14">Sr</th>
                  <th className="py-2.5 px-3">Item Name</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3 text-right">Opening</th>
                  <th className="py-2.5 px-3 text-right">Stock In</th>
                  <th className="py-2.5 px-3 text-right">Stock Out</th>
                  <th className="py-2.5 px-3 text-right">Present</th>
                  <th className="py-2.5 px-3 text-right">Min</th>
                  <th className="py-2.5 px-4">Alert</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {alertRows.slice(0, 40).map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => onGoToSheet(alertSheetFilter)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">{row.srNo}</td>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      {row.name}
                      {row.filterTag && (
                        <span className="ml-2 text-[11px] font-normal text-slate-500">
                          · {row.filterTag}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{row.category}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {row.opening.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-teal-700">
                      {row.stockIn.toLocaleString()}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                        row.stockOut < 0 ? 'text-violet-700 font-semibold' : 'text-slate-800'
                      }`}
                    >
                      {row.stockOut.toLocaleString()}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                        row.status === 'zero'
                          ? 'text-red-700'
                          : row.status === 'low'
                            ? 'text-amber-700'
                            : 'text-slate-900'
                      }`}
                    >
                      {row.presentStock.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                      {row.minThreshold}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {row.status === 'zero' && (
                        <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                          <PackageX className="w-3.5 h-3.5" />
                          Out of Stock
                        </span>
                      )}
                      {row.status === 'low' && (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                          <TrendingDown className="w-3.5 h-3.5" />
                          Low Stock
                        </span>
                      )}
                      {row.status === 'variance' && (
                        <span className="inline-flex items-center gap-1 text-violet-700 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Check Indent
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {alertRows.length > 40 && (
              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span>Showing 40 of {alertRows.length} flagged items</span>
                <button
                  type="button"
                  onClick={() => onGoToSheet(alertSheetFilter)}
                  className="inline-flex items-center gap-1 font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
                >
                  Open Full Daily Sheet
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">Top Consumed Items (Stock Out)</h3>
              <p className="text-xs text-slate-500">{formatShortDate(selectedDate)}</p>
            </div>
            <button
              type="button"
              onClick={() => onGoToSheet('moved')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap shrink-0"
            >
              View Sheet
            </button>
          </div>
          {topConsumedData.length === 0 ? (
            <div className="h-[240px] sm:h-[260px] flex items-center justify-center text-xs text-slate-500 text-center px-4">
              No consumption recorded for this date yet. Import a Stock Listing to calculate Stock Out.
            </div>
          ) : (
            <div className="h-[240px] sm:h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topConsumedData} layout="vertical" margin={{ left: 4, right: 12 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={isNarrowScreen ? 104 : 138}
                    tick={{ fontSize: isNarrowScreen ? 10 : 11, fill: '#334155' }}
                  />
                  <Tooltip
                    formatter={(val: unknown) => [Number(val).toLocaleString(), 'Stock Out']}
                    labelFormatter={(_label, payload) => payload?.[0]?.payload?.fullName ?? ''}
                    contentStyle={{
                      fontSize: '12px',
                      borderColor: '#CBD5E1',
                      borderRadius: '8px',
                    }}
                  />
                  <Bar dataKey="stockOut" fill="#0F766E" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 min-w-0">
          <div className="flex items-center justify-between mb-4 gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">Year Movement Trend</h3>
              <p className="text-xs text-slate-500">Stock In vs. Stock Out across saved dates</p>
            </div>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              aria-label="Filter year"
            >
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
          {trendData.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-slate-500">
              No saved daily sheets found for {selectedYear}.
            </div>
          ) : (
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData} margin={{ left: 0, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                  <Tooltip
                    labelFormatter={(lbl) => `Date: ${selectedYear}-${lbl}`}
                    contentStyle={{
                      fontSize: '12px',
                      borderColor: '#CBD5E1',
                      borderRadius: '8px',
                    }}
                  />
                  <Line type="monotone" dataKey="stockIn" name="Stock In" stroke="#0F766E" strokeWidth={2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="stockOut" name="Stock Out" stroke="#334155" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Year-Wise Monthly Summary & Quick Jump History */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Monthly Summary ({selectedYear})
            </h3>
            <span className="text-xs text-slate-500">Click any row to open latest sheet</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                <tr>
                  <th className="py-2.5 px-4">Month</th>
                  <th className="py-2.5 px-3 text-right">Days Saved</th>
                  <th className="py-2.5 px-3 text-right">Total Indent</th>
                  <th className="py-2.5 px-3 text-right">CountNote</th>
                  <th className="py-2.5 px-3 text-right">Stock In</th>
                  <th className="py-2.5 px-4 text-right">Stock Out</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {monthlySummary.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">
                      No monthly summaries recorded yet for {selectedYear}.
                    </td>
                  </tr>
                ) : (
                  monthlySummary.map((m) => (
                    <tr
                      key={m.month}
                      onClick={() => onSelectDate(m.latestDate)}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-4 font-medium text-slate-900 font-mono">{m.month}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">{m.days}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">{m.indent.toLocaleString()}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">{m.countNote.toLocaleString()}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-teal-700 font-medium">{m.stockIn.toLocaleString()}</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900 font-medium">{m.stockOut.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Saved Dates ({selectedYear})</h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto sheet-scroll">
            {recentDates.length === 0 ? (
              <p className="p-5 text-xs text-slate-500 text-center">No saved dates yet.</p>
            ) : (
              recentDates.map(([dk, s]) => (
                <button
                  key={dk}
                  type="button"
                  onClick={() => onSelectDate(dk)}
                  className={`w-full px-4 py-2.5 flex items-center justify-between text-left transition-colors ${
                    dk === selectedDate ? 'bg-teal-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div>
                    <p className={`text-xs font-medium ${dk === selectedDate ? 'text-teal-800' : 'text-slate-900'}`}>
                      {formatShortDate(dk)}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                      In {s.in.toLocaleString()} · Out {s.out.toLocaleString()}
                    </p>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-600">
                    {s.p.toLocaleString()}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
