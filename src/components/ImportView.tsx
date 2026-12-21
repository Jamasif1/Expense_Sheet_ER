import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Printer,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  analyzeMatrix,
  buildParsedImportLines,
  isOpeningOrClosingHeader,
  parsePastedText,
  parseUploadedSpreadsheet,
  RawSheetPreview,
} from '../lib/parser';
import { detectItemCategory, getMissingUploads } from '../lib/sheetMath';
import {
  CatalogItem,
  DailySheet,
  FilterTag,
  formatShortDate,
  ItemCategory,
  ParsedImportLine,
  ReceiptRecord,
} from '../types/inventory';

export type ImportMode = 'stock_listing' | 'ipd_indent' | 'count_note';
export type ImportStep = ImportMode | 'finish';

interface ImportViewProps {
  selectedDate: string;
  catalog: CatalogItem[];
  currentSheet: DailySheet;
  receiptsForDate: ReceiptRecord[];
  initialMode?: ImportMode;
  initialModeToken?: number;
  onApplyImport: (payload: {
    mode: ImportMode;
    applyStrategy: 'replace' | 'add';
    title: string;
    referenceNo: string;
    sourceFileName: string;
    notes: string;
    itemsById: Record<string, number>;
    newCatalogItems: {
      rawName: string;
      qty: number;
      category: ItemCategory;
      filterTag?: FilterTag;
    }[];
  }) => void;
  onOpenDailySheet: (options?: { hideZeroRows?: boolean; autoPrint?: boolean }) => void;
  onExportExcel: (hideZeroRows: boolean) => void;
  onExportPdf: (hideZeroRows: boolean) => void;
}

const SAMPLE_PASTES: Record<ImportMode, string> = {
  stock_listing: `Generic/Item Name\tPresent Stock
Ceftriaxone - Injection (IV) - 1 gm\t484
Ketorolac Tromethamine - Injection (IM/IV) - 30 mg/ml\t917
Normal Saline - Infusion (IV) - 1000 ml\t228
Omeprazole - Injection (IV) - 40 mg\t263
Auto Disposable Syringe - 5cc\t3217
Drip Set - 1\t644
I.V Cannula 22G - 22G\t44`,
  ipd_indent: `Generic/Item Name\tSubcategory\tRequested Qty
Povidone Solution - 450ml\t1366\t10
Silk - 2/0\t50\t24
Drip Set - 1\t190\t600
Auto Disposable Syringe - 5cc\t2112\t2400
Ceftriaxone - Injection (IV) - 1 gm\t1071\t192
Ketorolac Tromethamine - Injection (IM/IV) - 30 mg/ml\t57247\t750
Normal Saline - Infusion (IV) - 1000 ml\t207\t100
Vancomycin - Injection (IV) - 1 gm\t894\t50
Grand Total\t\t7756`,
  count_note: `transaction_date\tmedicine_name\topening_qty\tquantity\tclosing_qty
2026-12-17\tBreathing Circuit Adult - Adult\t26\t3\t29
2026-12-17\tECG Roll 80mm - Units\t2\t7\t9
2026-12-17\tTetanus Toxoid - Injection (IM) - 0.5 ml\t3900\t50\t3950
2026-12-17\tNaloxone - Injection (IV) - 0.4 mg/ml\t29\t10\t39
2026-12-17\tMannitol - Infusion (IV) - 500 ml\t0\t10\t10
2026-12-17\tOndansetron - Injection (IV) - 8/4 mg/ml\t598\t30\t628
2026-12-17\tAmiodarone HCl - Injection (IV) - 150/3 mg/ml\t2184\t30\t2214
2026-12-17\tClopidogrel - Tablet (Oral) - 75 mg\t41\t200\t241
2026-12-17\tLignocaine - Gel (Topical) - 2/15 gm\t191\t50\t241
2026-12-17\tStreptokinase - Injection (IV) - 15,00,000 IU\t785\t4\t789
2026-12-17\tMagnesium Sulphate - Injection (IV) - 500 mg/ml\t1\t22\t23
2026-12-17\tParacetamol - Infusion (IV) - 10/100 mg/ml\t4616\t48\t4626
2026-12-17\tLabetalol - Injection (IV) - 10 ml\t8\t37\t45
2026-12-17\tHydralazine HCl - Injection (IV) - 20 mg/ml\t3\t27\t30`,
};

const STEP_META: {
  id: ImportStep;
  stepNum: number;
  label: string;
  shortDesc: string;
}[] = [
  {
    id: 'stock_listing',
    stepNum: 1,
    label: 'Stock Listing',
    shortDesc: 'Present Stock',
  },
  {
    id: 'ipd_indent',
    stepNum: 2,
    label: 'IPD Indent',
    shortDesc: 'Adds to Stock In',
  },
  {
    id: 'count_note',
    stepNum: 3,
    label: 'CountNote',
    shortDesc: 'Adds to Stock In',
  },
  {
    id: 'finish',
    stepNum: 4,
    label: 'Finish & Print',
    shortDesc: 'Ready A4 File',
  },
];

const NEXT_STEP_MAP: Record<ImportMode, ImportStep> = {
  stock_listing: 'ipd_indent',
  ipd_indent: 'count_note',
  count_note: 'finish',
};

const PREV_STEP_MAP: Record<ImportStep, ImportStep | null> = {
  stock_listing: null,
  ipd_indent: 'stock_listing',
  count_note: 'ipd_indent',
  finish: 'count_note',
};

export const ImportView: React.FC<ImportViewProps> = ({
  selectedDate,
  catalog,
  currentSheet,
  receiptsForDate,
  initialMode,
  initialModeToken,
  onApplyImport,
  onOpenDailySheet,
  onExportExcel,
  onExportPdf,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadedMatrixRef = useRef<string[][] | null>(null);
  const [step, setStep] = useState<ImportStep>(initialMode || 'stock_listing');
  const [rawText, setRawText] = useState('');
  const [sourceFileName, setSourceFileName] = useState('');
  const [preview, setPreview] = useState<RawSheetPreview | null>(null);
  const [nameCol, setNameCol] = useState(0);
  const [qtyCol, setQtyCol] = useState(1);
  const [subCol, setSubCol] = useState(-1);
  const [aggregateDuplicates, setAggregateDuplicates] = useState(true);
  const [applyStrategy, setApplyStrategy] = useState<'replace' | 'add'>('replace');
  const [title, setTitle] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [manualMappings, setManualMappings] = useState<Record<number, string>>({});
  const [createNewFlags, setCreateNewFlags] = useState<Record<number, ItemCategory>>({});
  const [skipNewFlags, setSkipNewFlags] = useState<Record<number, boolean>>({});
  const [parseError, setParseError] = useState('');
  const [lastStepMsg, setLastStepMsg] = useState('');
  const [hideZeroRows, setHideZeroRows] = useState(false);

  const isImportMode = step !== 'finish';
  const mode: ImportMode = step === 'finish' ? 'count_note' : step;

  useEffect(() => {
    if (initialMode) {
      setStep(initialMode);
    }
  }, [initialMode, initialModeToken]);

  useEffect(() => {
    if (step === 'finish') {
      setParseError('');
      return;
    }
    setApplyStrategy('replace');
    setTitle(
      step === 'stock_listing'
        ? `Stock Listing — ${formatShortDate(selectedDate)}`
        : step === 'ipd_indent'
          ? `IPD Indent Summary — ${formatShortDate(selectedDate)}`
          : `Summary Stock CountNote — ${formatShortDate(selectedDate)}`
    );
    setReferenceNo('');
    setNotes('');
    setParseError('');
    setManualMappings({});
    setCreateNewFlags({});
    setSkipNewFlags({});
    if (rawText.trim()) {
      const result = parsePastedText(rawText, step);
      setPreview(result);
      setNameCol(result.suggestedNameCol);
      setQtyCol(result.suggestedQtyCol);
      setSubCol(-1);
    } else if (uploadedMatrixRef.current && uploadedMatrixRef.current.length > 0) {
      const result = analyzeMatrix(uploadedMatrixRef.current, step);
      setPreview(result);
      setNameCol(result.suggestedNameCol);
      setQtyCol(result.suggestedQtyCol);
      setSubCol(-1);
    }
  }, [step, selectedDate]);

  const parsedLines: ParsedImportLine[] = useMemo(() => {
    if (!preview || preview.rows.length === 0 || step === 'finish') return [];
    return buildParsedImportLines(
      preview.rows,
      nameCol,
      qtyCol,
      subCol,
      catalog,
      aggregateDuplicates
    );
  }, [preview, nameCol, qtyCol, subCol, catalog, aggregateDuplicates, step]);

  const activeCatalogSorted = useMemo(
    () =>
      catalog
        .filter((c) => c.active)
        .sort((a, b) => {
          if (a.category !== b.category) return a.category === 'Medicine' ? -1 : 1;
          if (a.srNo !== b.srNo) return a.srNo - b.srNo;
          return a.name.localeCompare(b.name);
        }),
    [catalog]
  );

  const isAutoAddMode = step === 'ipd_indent' || step === 'count_note';

  const stats = useMemo(() => {
    let matched = 0;
    let autoNew = 0;
    let unmatched = 0;
    let totalQty = 0;
    let duplicates = 0;
    parsedLines.forEach((line, idx) => {
      const mapped = manualMappings[idx] || line.matchedItemId;
      const skipped = Boolean(skipNewFlags[idx]);
      const createNew =
        !mapped && !skipped && (Boolean(createNewFlags[idx]) || isAutoAddMode);
      if (mapped) matched += 1;
      else if (createNew) autoNew += 1;
      else unmatched += 1;
      if (line.occurrences > 1) duplicates += line.occurrences - 1;
      totalQty += line.qty;
    });
    return {
      totalRows: parsedLines.length,
      matched,
      autoNew,
      unmatched,
      duplicates,
      totalQty: Math.round(totalQty * 100) / 100,
    };
  }, [parsedLines, manualMappings, createNewFlags, skipNewFlags, isAutoAddMode]);

  const missingUploads = useMemo(
    () => getMissingUploads(currentSheet, receiptsForDate),
    [currentSheet, receiptsForDate]
  );

  const stepCompletion = useMemo(() => {
    const listingReceipts = receiptsForDate.filter((r) => r.type === 'stock_listing');
    const indentReceipts = receiptsForDate.filter((r) => r.type === 'ipd_indent');
    const countNoteReceipts = receiptsForDate.filter((r) => r.type === 'count_note');
    const listingDone =
      listingReceipts.some((r) => r.totalQty > 0) || currentSheet.totalPresent > 0;
    const indentDone =
      indentReceipts.some((r) => r.totalQty > 0) || currentSheet.totalIndent > 0;
    const countNoteDone =
      countNoteReceipts.some((r) => r.totalQty > 0) || currentSheet.totalCountNote > 0;
    return {
      stock_listing: {
        done: listingDone,
        receipts: listingReceipts,
        total: currentSheet.totalPresent,
      },
      ipd_indent: {
        done: indentDone,
        receipts: indentReceipts,
        total: currentSheet.totalIndent,
      },
      count_note: {
        done: countNoteDone,
        receipts: countNoteReceipts,
        total: currentSheet.totalCountNote,
      },
      finish: {
        done: listingDone && indentDone && countNoteDone,
        receipts: receiptsForDate,
        total: currentSheet.totalStockOut,
      },
    };
  }, [receiptsForDate, currentSheet]);

  const activeStepCount = useMemo(() => {
    const entries = Object.values(currentSheet.entries);
    return {
      openingItems: entries.filter((e) => e.o > 0).length,
      presentItems: entries.filter((e) => e.p > 0).length,
      indentItems: entries.filter((e) => e.i > 0).length,
      countNoteItems: entries.filter((e) => e.c > 0).length,
      stockInItems: entries.filter((e) => e.i + e.c > 0).length,
    };
  }, [currentSheet.entries]);

  const resetCurrentInputs = () => {
    uploadedMatrixRef.current = null;
    setRawText('');
    setSourceFileName('');
    setPreview(null);
    setManualMappings({});
    setCreateNewFlags({});
    setSkipNewFlags({});
    setParseError('');
  };

  const goToStep = (target: ImportStep) => {
    resetCurrentInputs();
    setStep(target);
  };

  const handleAnalyzePaste = (text: string) => {
    uploadedMatrixRef.current = null;
    setRawText(text);
    setSourceFileName('Pasted from Spreadsheet');
    setParseError('');
    setLastStepMsg('');
    setManualMappings({});
    setCreateNewFlags({});
    setSkipNewFlags({});
    if (!text.trim()) {
      setPreview(null);
      return;
    }
    const result = parsePastedText(text, mode);
    setPreview(result);
    setNameCol(result.suggestedNameCol);
    setQtyCol(result.suggestedQtyCol);
    setSubCol(-1);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError('');
    setLastStepMsg('');
    setManualMappings({});
    setCreateNewFlags({});
    setSkipNewFlags({});
    try {
      const result = await parseUploadedSpreadsheet(file, mode);
      if (result.rows.length === 0) {
        setParseError('No readable rows found in this file.');
        return;
      }
      uploadedMatrixRef.current = result.hasHeaderRow
        ? [result.headers, ...result.rows]
        : result.rows;
      setSourceFileName(file.name);
      setRawText('');
      setPreview(result);
      setNameCol(result.suggestedNameCol);
      setQtyCol(result.suggestedQtyCol);
      setSubCol(-1);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to parse spreadsheet file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCommitAndAdvance = () => {
    if (step === 'finish') return;
    const itemsById: Record<string, number> = {};
    const newCatalogItems: {
      rawName: string;
      qty: number;
      category: ItemCategory;
      filterTag?: FilterTag;
    }[] = [];

    parsedLines.forEach((line, idx) => {
      const resolvedId = manualMappings[idx] || line.matchedItemId;
      if (resolvedId) {
        itemsById[resolvedId] = Math.round(((itemsById[resolvedId] || 0) + line.qty) * 100) / 100;
      } else if (!skipNewFlags[idx] && (createNewFlags[idx] || isAutoAddMode)) {
        const autoCat = createNewFlags[idx] || detectItemCategory(line.rawName);
        newCatalogItems.push({
          rawName: line.rawName,
          qty: line.qty,
          category: autoCat,
          filterTag: step === 'count_note' ? 'LP Item' : '',
        });
      }
    });

    const totalApplied = Object.keys(itemsById).length + newCatalogItems.length;
    if (totalApplied === 0) {
      setParseError('No matched items to apply. Map items or mark unmatched rows to add.');
      return;
    }

    const appliedQty =
      Object.values(itemsById).reduce((sum, q) => sum + q, 0) +
      newCatalogItems.reduce((sum, nc) => sum + nc.qty, 0);
    if (appliedQty <= 0) {
      setParseError(
        `Cannot apply empty ${
          step === 'stock_listing'
            ? 'Stock Listing'
            : step === 'ipd_indent'
              ? 'IPD Indent'
              : 'CountNote'
        }. Check that the quantity column has values greater than zero.`
      );
      return;
    }

    onApplyImport({
      mode: step,
      applyStrategy,
      title: title.trim() || `${step.replace('_', ' ')} — ${formatShortDate(selectedDate)}`,
      referenceNo: referenceNo.trim(),
      sourceFileName: sourceFileName || 'Manual Paste',
      notes: notes.trim(),
      itemsById,
      newCatalogItems,
    });

    const nextStep = NEXT_STEP_MAP[step];
    const stepLabel =
      step === 'stock_listing'
        ? 'Stock Listing (Present Stock)'
        : step === 'ipd_indent'
          ? 'IPD Indent (Stock In)'
          : 'CountNote (Stock In)';

    const remainingAfterCommit = missingUploads.filter((m) => m.mode !== step);
    if (nextStep === 'finish' && remainingAfterCommit.length > 0) {
      setLastStepMsg('');
      setParseError(
        `${stepLabel} saved, but the print-ready sheet cannot be created yet. Missing upload: ${remainingAfterCommit
          .map((m) => m.label)
          .join(', ')}.`
      );
    } else {
      setLastStepMsg(
        `${stepLabel} updated with ${totalApplied} item${totalApplied === 1 ? '' : 's'}${
          newCatalogItems.length > 0
            ? ` (${newCatalogItems.length} new added alphabetically${
                step === 'count_note' ? ' under LP Items' : ''
              })`
            : ''
        } (qty ${stats.totalQty.toLocaleString()}). ${
          nextStep === 'finish'
            ? 'Your print-ready daily sheet is now up to date.'
            : 'Proceed with the next step below.'
        }`
      );
    }

    resetCurrentInputs();
    setStep(nextStep);
  };

  const nextLabel =
    step === 'stock_listing'
      ? 'Apply & Next: IPD Indent'
      : step === 'ipd_indent'
        ? 'Apply & Next: CountNote'
        : 'Apply & Finish (Print Ready)';

  const skipLabel =
    step === 'stock_listing'
      ? 'Skip to IPD Indent'
      : step === 'ipd_indent'
        ? 'Skip to CountNote'
        : 'Skip to Finish';

  const prevStep = PREV_STEP_MAP[step];

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Guided 4-Step Progress Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-slate-900">
              Daily Update Steps — {formatShortDate(selectedDate)}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload Listing → IPD Indent → CountNote → Finish with an automatically updated, print-ready A4 sheet.
            </p>
          </div>
          {step !== 'stock_listing' && (
            <button
              type="button"
              onClick={() => {
                setLastStepMsg('');
                goToStep('stock_listing');
              }}
              className="text-xs font-medium text-slate-600 hover:text-teal-700 whitespace-nowrap self-start sm:self-center"
            >
              Restart from Step 1
            </button>
          )}
        </div>

        <ol className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
          {STEP_META.map((item) => {
            const isActive = step === item.id;
            const isDone = stepCompletion[item.id].done;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    setLastStepMsg('');
                    goToStep(item.id);
                  }}
                  className={`w-full text-left p-2.5 sm:p-3 rounded-lg border transition-colors flex items-center gap-2.5 ${
                    isActive
                      ? 'bg-teal-50 border-teal-600 ring-1 ring-teal-600/20'
                      : isDone
                        ? 'bg-slate-50 border-slate-300 hover:border-teal-400'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-full text-xs font-semibold flex items-center justify-center shrink-0 ${
                      isActive
                        ? 'bg-teal-700 text-white'
                        : isDone
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {isDone && !isActive ? <Check className="w-3.5 h-3.5" /> : item.stepNum}
                  </span>
                  <div className="min-w-0">
                    <p
                      className={`text-xs font-semibold truncate ${
                        isActive ? 'text-teal-950' : 'text-slate-900'
                      }`}
                    >
                      {item.label}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">{item.shortDesc}</p>
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {lastStepMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 sm:p-4 flex items-start gap-2.5 text-xs text-emerald-900">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          <span>{lastStepMsg}</span>
        </div>
      )}

      {parseError && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-3.5 sm:p-4 flex items-start gap-2.5 text-xs text-red-900">
          <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
          <span>{parseError}</span>
        </div>
      )}

      {/* STEP 4: FINISH — AUTOMATICALLY UPDATED, PRINT-READY FILE (BLOCKED IF ANY INPUT MISSING) */}
      {step === 'finish' && (
        <div className="space-y-4 sm:space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
            {missingUploads.length > 0 ? (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4 space-y-3">
                <div className="flex items-start gap-2.5 text-red-900">
                  <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-red-900">
                      Cannot Create Sheet — Missing Required Upload
                      {missingUploads.length > 1 ? 's' : ''}
                    </h3>
                    <p className="text-xs text-red-800 mt-1">
                      Please upload{' '}
                      <span className="font-semibold">
                        {missingUploads.map((m) => m.label).join(', ')}
                      </span>{' '}
                      for {formatShortDate(selectedDate)} before generating, exporting, or printing
                      the daily sheet.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-7">
                  {missingUploads.map((m) => (
                    <button
                      key={m.mode}
                      type="button"
                      onClick={() => {
                        setLastStepMsg('');
                        goToStep(m.mode);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      Upload {m.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wide">
                    Step 4 · Ready to Print
                  </p>
                  <h3 className="text-xl font-semibold text-slate-900 mt-1">
                    Daily Sheet Automatically Updated
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Formula applied for {formatShortDate(selectedDate)}:{' '}
                    <span className="font-mono font-medium text-slate-900">
                      Opening + Stock In (Indent + CountNote) − Present Stock = Stock Out
                    </span>
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none whitespace-nowrap bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 self-start">
                  <input
                    type="checkbox"
                    checked={hideZeroRows}
                    onChange={(e) => setHideZeroRows(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  Hide zero present stock rows
                </label>
              </div>
            )}

            {/* Step Checklist Summary */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(
                [
                  {
                    id: 'stock_listing' as const,
                    title: '1. Stock Listing',
                    subtitle: 'Present Stock updated',
                    count: `${activeStepCount.presentItems} items with stock`,
                    receiptCount: stepCompletion.stock_listing.receipts.length,
                  },
                  {
                    id: 'ipd_indent' as const,
                    title: '2. IPD Indent',
                    subtitle: 'Added to Stock In',
                    count: `${activeStepCount.indentItems} items received`,
                    receiptCount: stepCompletion.ipd_indent.receipts.length,
                  },
                  {
                    id: 'count_note' as const,
                    title: '3. CountNote',
                    subtitle: 'Added to Stock In',
                    count: `${activeStepCount.countNoteItems} items received`,
                    receiptCount: stepCompletion.count_note.receipts.length,
                  },
                ]
              ).map((row) => {
                const done = stepCompletion[row.id].done;
                return (
                  <div
                    key={row.id}
                    className={`rounded-lg border p-3.5 flex flex-col justify-between gap-2 ${
                      done ? 'bg-emerald-50/40 border-emerald-200' : 'bg-red-50/50 border-red-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-900">{row.title}</p>
                        <span
                          className={`text-[11px] font-semibold ${
                            done ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {done ? 'Uploaded' : 'Missing'}
                        </span>
                      </div>
                      <p className="text-xs font-mono tabular-nums text-slate-700 mt-1.5">
                        {done ? row.count : 'Required before print'}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {row.receiptCount} saved receipt{row.receiptCount === 1 ? '' : 's'} · {row.subtitle}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setLastStepMsg('');
                        goToStep(row.id);
                      }}
                      className={`text-[11px] font-semibold text-left ${
                        done
                          ? 'text-teal-700 hover:text-teal-900'
                          : 'text-red-700 hover:text-red-900'
                      }`}
                    >
                      {done ? 'Update / Add more →' : 'Upload now (required) →'}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Balance Totals Strip */}
            {missingUploads.length === 0 && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <p className="text-[11px] text-slate-500">Opening Stock</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                    {currentSheet.totalOpening.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg bg-teal-50/60 border border-teal-200 p-3">
                  <p className="text-[11px] text-teal-800">Indent + CountNote</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-teal-900 mt-0.5">
                    {currentSheet.totalStockIn.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <p className="text-[11px] text-slate-500">Stock Out (Calculated)</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                    {currentSheet.totalStockOut.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <p className="text-[11px] text-slate-500">Present Stock</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                    {currentSheet.totalPresent.toLocaleString()}
                  </p>
                </div>
              </div>
            )}

            {/* Print & Export Actions */}
            <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setLastStepMsg('');
                  goToStep(missingUploads[0]?.mode || 'count_note');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 self-start sm:self-center"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {missingUploads.length > 0
                  ? `Go to ${missingUploads[0].label}`
                  : 'Back to CountNote'}
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={missingUploads.length > 0}
                  onClick={() => {
                    if (missingUploads.length > 0) return;
                    onOpenDailySheet({ hideZeroRows, autoPrint: false });
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg whitespace-nowrap"
                >
                  Open Daily Sheet
                </button>
                <button
                  type="button"
                  disabled={missingUploads.length > 0}
                  onClick={() => {
                    if (missingUploads.length > 0) return;
                    onExportExcel(hideZeroRows);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Excel (.xlsx)
                </button>
                <button
                  type="button"
                  disabled={missingUploads.length > 0}
                  onClick={() => {
                    if (missingUploads.length > 0) return;
                    onExportPdf(hideZeroRows);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  PDF File
                </button>
                <button
                  type="button"
                  disabled={missingUploads.length > 0}
                  onClick={() => {
                    if (missingUploads.length > 0) return;
                    onOpenDailySheet({ hideZeroRows, autoPrint: true });
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 disabled:cursor-not-allowed rounded-lg whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print A4 Ready File
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEPS 1–3: UPLOAD / PASTE AREA */}
      {isImportMode && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label className="text-sm font-semibold text-slate-900">
                    {mode === 'stock_listing'
                      ? 'Step 1: Upload or Paste Stock Listing'
                      : mode === 'ipd_indent'
                        ? 'Step 2: Upload or Paste IPD Indent'
                        : 'Step 3: Upload or Paste CountNote'}
                  </label>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {mode === 'stock_listing'
                      ? 'Sets today’s Present Stock so Stock Out can be calculated automatically.'
                      : 'Reads only the quantity column (ignores opening_qty & closing_qty) and sums duplicates into Stock In.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleAnalyzePaste(SAMPLE_PASTES[mode])}
                    className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
                  >
                    Load sample
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      resetCurrentInputs();
                      setLastStepMsg('');
                    }}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                </div>
              </div>

              <textarea
                value={rawText}
                onChange={(e) => handleAnalyzePaste(e.target.value)}
                rows={8}
                placeholder={
                  mode === 'stock_listing'
                    ? 'Copy cells from Excel (e.g. Item Name | Present Stock) and paste here...'
                    : 'Copy cells from Excel (e.g. transaction_date | medicine_name | opening_qty | quantity | closing_qty) — only the quantity column is added to Stock In...'
                }
                className="w-full px-3 py-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/25 focus:border-teal-600"
              />

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-3 min-w-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,.tsv"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                    Upload Excel / CSV File
                  </button>
                  {sourceFileName && (
                    <span className="text-xs text-slate-600 truncate max-w-xs">
                      Source: {sourceFileName}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 ml-auto">
                  {prevStep && (
                    <button
                      type="button"
                      onClick={() => {
                        setLastStepMsg('');
                        goToStep(prevStep);
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      Back
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setLastStepMsg('');
                      goToStep(NEXT_STEP_MAP[mode]);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-teal-700 whitespace-nowrap"
                  >
                    {skipLabel}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Receipt Metadata & Options */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3 min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">Step Settings</h3>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Receipt Title</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Reference / Indent No
                </label>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="e.g., IND-2026-1218"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Update Strategy</label>
                <select
                  value={applyStrategy}
                  onChange={(e) => setApplyStrategy(e.target.value as 'replace' | 'add')}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50"
                >
                  <option value="replace">
                    Replace existing{' '}
                    {mode === 'stock_listing'
                      ? 'Present Stock'
                      : mode === 'ipd_indent'
                        ? 'Indent'
                        : 'CountNote'}{' '}
                    for matched items
                  </option>
                  <option value="add">
                    Add to existing{' '}
                    {mode === 'stock_listing'
                      ? 'Present Stock'
                      : mode === 'ipd_indent'
                        ? 'Indent'
                        : 'CountNote'}{' '}
                    (multiple batches)
                  </option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Remarks</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional note for receipt archive"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={aggregateDuplicates}
                  onChange={(e) => setAggregateDuplicates(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                Auto-sum duplicate item rows (Pivot sum)
              </label>
            </div>
          </div>

          {/* Column Mapping & Match Preview */}
          {preview && preview.headers.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
              <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
                <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-xs">
                  <div>
                    <span className="text-slate-500 mr-1.5">Item Column:</span>
                    <select
                      value={nameCol}
                      onChange={(e) => setNameCol(Number(e.target.value))}
                      className="px-2 py-1 border border-slate-300 rounded-md bg-white font-medium"
                    >
                      {preview.headers.map((h, i) => (
                        <option key={i} value={i}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <span className="text-slate-500 mr-1.5">
                      {mode === 'stock_listing'
                        ? 'Present Stock Column:'
                        : 'Quantity Column (Stock In):'}
                    </span>
                    <select
                      value={qtyCol}
                      onChange={(e) => setQtyCol(Number(e.target.value))}
                      className="px-2 py-1 border border-slate-300 rounded-md bg-white font-medium"
                    >
                      {preview.headers.map((h, i) => (
                        <option key={i} value={i}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  {(mode === 'ipd_indent' || mode === 'count_note') &&
                    isOpeningOrClosingHeader(preview.headers[qtyCol] || '') && (
                      <span className="text-amber-700 font-medium">
                        Opening/closing column selected — choose the quantity column for Stock In.
                      </span>
                    )}
                  {(mode === 'ipd_indent' || mode === 'count_note') &&
                    !isOpeningOrClosingHeader(preview.headers[qtyCol] || '') &&
                    preview.headers.some((h) => isOpeningOrClosingHeader(h)) && (
                      <span className="text-slate-500">
                        Ignoring opening_qty / closing_qty columns
                      </span>
                    )}
                </div>

                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 sm:gap-3 shrink-0">
                  <span className="text-xs text-slate-600 font-mono tabular-nums">
                    {stats.matched} matched
                    {stats.autoNew > 0 ? ` · ${stats.autoNew} auto-add new` : ''}
                    {stats.unmatched > 0 ? ` · ${stats.unmatched} skipped/unmatched` : ''} · Sum{' '}
                    {stats.totalQty.toLocaleString()}
                  </span>
                  <button
                    type="button"
                    onClick={handleCommitAndAdvance}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {nextLabel}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto max-h-[420px] sheet-scroll">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                    <tr>
                      <th className="py-2.5 px-4">Imported Item Name</th>
                      <th className="py-2.5 px-3 text-right w-24">Qty</th>
                      <th className="py-2.5 px-3 w-36">Match / Action</th>
                      <th className="py-2.5 px-4 min-w-[280px]">Catalog Item / Category (Auto-Alphabetical)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {parsedLines.map((line, idx) => {
                      const currentMappedId = manualMappings[idx] ?? line.matchedItemId ?? '';
                      const isSkipped = Boolean(skipNewFlags[idx]);
                      const autoCategory = createNewFlags[idx] || detectItemCategory(line.rawName);
                      const willAutoAdd =
                        !currentMappedId && !isSkipped && (Boolean(createNewFlags[idx]) || isAutoAddMode);
                      return (
                        <tr
                          key={`${line.rawName}-${idx}`}
                          className={
                            willAutoAdd
                              ? 'bg-teal-50/35'
                              : !currentMappedId
                                ? 'bg-amber-50/40'
                                : 'hover:bg-slate-50'
                          }
                        >
                          <td className="py-2 px-4 text-slate-900">
                            <span className="font-medium">{line.rawName}</span>
                            {line.occurrences > 1 && (
                              <span className="ml-2 text-[11px] text-teal-700 font-mono">
                                (summed ×{line.occurrences})
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {line.qty.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {currentMappedId && !manualMappings[idx] && (
                              <span
                                className={`font-medium ${
                                  line.matchType === 'exact'
                                    ? 'text-emerald-700'
                                    : line.matchType === 'normalized'
                                      ? 'text-teal-700'
                                      : 'text-amber-700'
                                }`}
                              >
                                {line.matchType === 'exact'
                                  ? 'Exact'
                                  : line.matchType === 'normalized'
                                    ? 'Smart Match'
                                    : 'Fuzzy Match'}
                              </span>
                            )}
                            {manualMappings[idx] && (
                              <span className="text-teal-700 font-medium">Mapped</span>
                            )}
                            {willAutoAdd && (
                              <span className="text-teal-800 font-semibold">
                                New{step === 'count_note' ? ' · LP' : ''}
                              </span>
                            )}
                            {!currentMappedId && !willAutoAdd && (
                              <span className="text-amber-700 font-medium">
                                {isSkipped ? 'Skipped' : 'Unmatched'}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                value={currentMappedId}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setManualMappings((prev) => ({ ...prev, [idx]: val }));
                                  if (val) {
                                    setCreateNewFlags((prev) => {
                                      const next = { ...prev };
                                      delete next[idx];
                                      return next;
                                    });
                                    setSkipNewFlags((prev) => {
                                      const next = { ...prev };
                                      delete next[idx];
                                      return next;
                                    });
                                  }
                                }}
                                className="flex-1 min-w-[200px] px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                              >
                                <option value="">
                                  {isAutoAddMode
                                    ? '— Auto-add as new item (alphabetical) —'
                                    : '— Select catalog item —'}
                                </option>
                                {activeCatalogSorted.map((item) => (
                                  <option key={item.id} value={item.id}>
                                    #{item.srNo} [{item.category === 'Medicine' ? 'Med' : 'Surg'}]{' '}
                                    {item.name}
                                  </option>
                                ))}
                              </select>

                              {!currentMappedId && willAutoAdd && (
                                <select
                                  value={autoCategory}
                                  onChange={(e) =>
                                    setCreateNewFlags((prev) => ({
                                      ...prev,
                                      [idx]: e.target.value as ItemCategory,
                                    }))
                                  }
                                  className="px-2 py-1 text-[11px] font-medium border border-teal-300 text-teal-900 rounded bg-white"
                                  aria-label={`Category for new item ${line.rawName}`}
                                >
                                  <option value="Medicine">Medicine</option>
                                  <option value="Surgical Disposable">Surgical Disposable</option>
                                </select>
                              )}

                              {!currentMappedId && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (isAutoAddMode) {
                                      setSkipNewFlags((prev) => ({ ...prev, [idx]: !prev[idx] }));
                                    } else {
                                      setCreateNewFlags((prev) => {
                                        if (prev[idx]) {
                                          const next = { ...prev };
                                          delete next[idx];
                                          return next;
                                        }
                                        return { ...prev, [idx]: detectItemCategory(line.rawName) };
                                      });
                                    }
                                  }}
                                  className={`px-2 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${
                                    willAutoAdd
                                      ? 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                                      : 'bg-teal-700 text-white border-teal-700'
                                  }`}
                                >
                                  {willAutoAdd
                                    ? isAutoAddMode
                                      ? 'Skip'
                                      : 'Remove'
                                    : isAutoAddMode
                                      ? '+ Add New'
                                      : '+ Create New'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
