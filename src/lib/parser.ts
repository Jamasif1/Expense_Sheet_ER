import * as XLSX from 'xlsx';
import { CatalogItem, ParsedImportLine } from '../types/inventory';

const SKIP_LABELS = new Set([
  'grand total',
  'total',
  '(blank)',
  'blank',
  'row labels',
  'generic/item name',
  'item name',
  'name of items',
  'medicine name',
  'particulars',
  'description',
  'ipd indent',
  'ipd lp countnote',
  'indent page summary',
  'surgical disposable items',
  'medicines',
]);

export interface RawSheetPreview {
  headers: string[];
  rows: string[][];
  suggestedNameCol: number;
  suggestedQtyCol: number;
  suggestedSubCol: number;
  hasHeaderRow: boolean;
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bsterlized\b/g, 'sterilized')
    .replace(/\bdiposabel\b/g, 'disposable')
    .replace(/\binsuline\b/g, 'insulin')
    .replace(/\bsubactum\b/g, 'sulbactam')
    .replace(/\bsulbactum\b/g, 'sulbactam')
    .replace(/\bburrette\b/g, 'burette')
    .replace(/\bcannula\b/g, 'cannula')
    .replace(/\bfoley,s\b/g, 'foleys')
    .replace(/\bfoley's\b/g, 'foleys')
    .replace(/\binj\.?\b/g, 'injection')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSet(str: string): Set<string> {
  return new Set(
    normalizeName(str)
      .split(' ')
      .filter((t) => t.length >= 2 && t !== 'na' && t !== 'the' && t !== 'of' && t !== 'and')
  );
}

function jaccardScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) {
    if (b.has(t)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function parseNumericCell(raw: string | number | undefined | null): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const cleaned = String(raw).replace(/,/g, '').replace(/\s+/g, '').trim();
  if (cleaned === '' || cleaned === '-' || cleaned === '—' || cleaned === '#N/A') return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

export type ParseImportMode = 'stock_listing' | 'ipd_indent' | 'count_note';

export function parsePastedText(text: string, mode: ParseImportMode = 'stock_listing'): RawSheetPreview {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0);

  if (lines.length === 0) {
    return {
      headers: [],
      rows: [],
      suggestedNameCol: 0,
      suggestedQtyCol: 1,
      suggestedSubCol: -1,
      hasHeaderRow: false,
    };
  }

  // Detect delimiter: prefer tab (Excel paste), otherwise semicolon or comma
  const firstSample = lines.slice(0, Math.min(5, lines.length)).join('\n');
  const delimiter = firstSample.includes('\t')
    ? '\t'
    : firstSample.split(';').length > firstSample.split(',').length
      ? ';'
      : ',';

  const matrix = lines.map((line) => {
    if (delimiter === '\t') {
      return line.split('\t').map((c) => c.trim());
    }
    return splitDelimitedLine(line, delimiter).map((c) => c.trim());
  });

  return analyzeMatrix(matrix, mode);
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

export async function parseUploadedSpreadsheet(
  file: File,
  mode: ParseImportMode = 'stock_listing'
): Promise<RawSheetPreview> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rawMatrix = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  const matrix = rawMatrix
    .map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell).trim())))
    .filter((row) => row.some((c) => c.length > 0));

  return analyzeMatrix(matrix, mode);
}

export function isOpeningOrClosingHeader(header: string): boolean {
  const normalized = header.toLowerCase().replace(/[_\s-]+/g, ' ').trim();
  return /\b(opening|closing|open qty|close qty|op qty|cl qty|prev stock|previous stock)\b/.test(
    normalized
  );
}

function isDateLikeValue(val: string): boolean {
  return /^\d{4}-\d{1,2}-\d{1,2}/.test(val) || /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(val);
}

export function analyzeMatrix(matrix: string[][], mode: ParseImportMode): RawSheetPreview {
  if (matrix.length === 0) {
    return {
      headers: [],
      rows: [],
      suggestedNameCol: 0,
      suggestedQtyCol: 1,
      suggestedSubCol: -1,
      hasHeaderRow: false,
    };
  }

  const maxCols = Math.max(...matrix.map((r) => r.length));
  const padded = matrix.map((r) => {
    const copy = [...r];
    while (copy.length < maxCols) copy.push('');
    return copy;
  });

  // Scan first 5 rows to find the actual header row (skips report title rows above headers)
  const headerKeywords =
    /name|item|generic|medicine|drug|qty|quantity|requested|stock|present|count|subcat|sr|s\.?no|sum|label|unit|opening|closing|transaction|date|batch/i;
  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(5, padded.length); i += 1) {
    const row = padded[i];
    const matches = row.filter((cell) => headerKeywords.test(cell)).length;
    const allNonNumeric = row.every((cell) => cell === '' || parseNumericCell(cell) === null);
    if (matches >= 2 && allNonNumeric) {
      headerRowIdx = i;
      break;
    }
    if (headerRowIdx === -1 && matches >= 1 && allNonNumeric && i === 0) {
      headerRowIdx = i;
    }
  }
  const hasHeaderRow = headerRowIdx >= 0;

  const headers = hasHeaderRow
    ? padded[headerRowIdx].map((h, i) => h || `Column ${i + 1}`)
    : Array.from({ length: maxCols }, (_, i) => `Column ${i + 1}`);

  const dataRows = hasHeaderRow ? padded.slice(headerRowIdx + 1) : padded;

  // Auto-detect name column (prefer medicine_name / generic / item name; skip dates & batch)
  let suggestedNameCol = 0;
  let bestTextScore = -9999;
  for (let col = 0; col < maxCols; col += 1) {
    const hdr = headers[col].toLowerCase().replace(/[_\s-]+/g, ' ').trim();
    let score = 0;
    if (/generic|item name|medicine|drug|name of item|particular/.test(hdr)) score += 160;
    else if (/\bname\b|\bitem\b|\blabel\b/.test(hdr)) score += 110;
    if (/transaction|date|batch|exp|expiry|sr|s\.?no|subcategory|subcat|code|id|qty|quantity|opening|closing/.test(hdr)) {
      score -= 180;
    }

    let avgLen = 0;
    let textCells = 0;
    let dateCells = 0;
    const sampleRows = dataRows.slice(0, 30);
    for (const r of sampleRows) {
      const val = r[col];
      if (!val) continue;
      if (isDateLikeValue(val)) {
        dateCells += 1;
      } else if (parseNumericCell(val) === null && val.length >= 3) {
        textCells += 1;
        avgLen += val.length;
      }
    }
    score += textCells * 3 + (textCells > 0 ? avgLen / textCells : 0) - dateCells * 8;
    if (score > bestTextScore) {
      bestTextScore = score;
      suggestedNameCol = col;
    }
  }

  // Detect mathematical triplet: opening_qty + quantity = closing_qty (even when headers are missing!)
  const sampleForTriad = dataRows.slice(0, 40);
  let triadOpenCol = -1;
  let triadQtyCol = -1;
  let triadCloseCol = -1;
  let bestTriadHits = 0;

  const numericCols: number[] = [];
  for (let col = 0; col < maxCols; col += 1) {
    if (col === suggestedNameCol) continue;
    const count = sampleForTriad.filter((r) => parseNumericCell(r[col]) !== null).length;
    if (count >= Math.max(2, Math.floor(sampleForTriad.length * 0.5))) {
      numericCols.push(col);
    }
  }

  if (numericCols.length >= 3) {
    for (let i = 0; i < numericCols.length - 2; i += 1) {
      const cA = numericCols[i];
      const cB = numericCols[i + 1];
      const cC = numericCols[i + 2];
      let hits = 0;
      let checked = 0;
      for (const r of sampleForTriad) {
        const a = parseNumericCell(r[cA]);
        const b = parseNumericCell(r[cB]);
        const c = parseNumericCell(r[cC]);
        if (a !== null && b !== null && c !== null) {
          checked += 1;
          if (b >= 0 && Math.abs(a + b - c) < 0.01) {
            hits += 1;
          }
        }
      }
      if (checked >= 2 && hits >= Math.ceil(checked * 0.5) && hits > bestTriadHits) {
        bestTriadHits = hits;
        triadOpenCol = cA;
        triadQtyCol = cB;
        triadCloseCol = cC;
      }
    }
  }

  // Auto-detect quantity column:
  // - For IPD Indent & CountNote (Stock In): strictly pick `quantity` / `requested qty` and ignore `opening_qty` / `closing_qty`!
  // - For Stock Listing: pick `present stock` / `closing_qty` / `quantity`.
  let suggestedQtyCol = Math.min(1, maxCols - 1);
  let bestQtyScore = -9999;
  const isStockInMode = mode === 'ipd_indent' || mode === 'count_note';

  for (let col = 0; col < maxCols; col += 1) {
    if (col === suggestedNameCol) continue;
    const hdr = headers[col].toLowerCase().replace(/[_\s-]+/g, ' ').trim();
    let score = 0;

    if (isStockInMode) {
      if (hdr === 'quantity' || hdr === 'qty' || hdr === 'requested qty' || hdr === 'sum of requested qty' || hdr === 'stock in' || hdr === 'indent qty') {
        score += 450;
      } else if (/\b(requested|sum of requested|indent qty|stock in|issue qty|received qty|count qty)\b/.test(hdr)) {
        score += 360;
      } else if (/\b(quantity|qty)\b/.test(hdr) && !isOpeningOrClosingHeader(hdr)) {
        score += 300;
      }

      // Apply triad math result (works even with ZERO headers!)
      if (col === triadQtyCol) score += 260;
      if (col === triadOpenCol || col === triadCloseCol) score -= 450;

      // Hard-exclude opening_qty, closing_qty, balance, present stock, metadata cols
      if (isOpeningOrClosingHeader(hdr) || /\b(present|balance|current|subcategory|subcat|batch|date|transaction|sr|no|id|code)\b/.test(hdr)) {
        score -= 500;
      }
    } else {
      // Stock Listing (Present Stock)
      if (/\b(present stock|present|closing qty|closing stock|closing|current stock|available)\b/.test(hdr)) {
        score += 350;
      } else if (/\b(quantity|qty|stock|count)\b/.test(hdr) && !/\bopening\b/.test(hdr)) {
        score += 220;
      }
      if (col === triadCloseCol) score += 200;
      if (col === triadOpenCol) score -= 300;
      if (/\b(opening|subcategory|subcat|batch|date|transaction|sr|no|id|code)\b/.test(hdr)) {
        score -= 400;
      }
    }

    const sampleRows = dataRows.slice(0, 30);
    const numCount = sampleRows.filter((r) => parseNumericCell(r[col]) !== null).length;
    score += numCount * 4;
    if (numCount === 0) score -= 200;

    if (score > bestQtyScore) {
      bestQtyScore = score;
      suggestedQtyCol = col;
    }
  }

  return {
    headers,
    rows: dataRows,
    suggestedNameCol,
    suggestedQtyCol,
    suggestedSubCol: -1, // Never map opening/closing columns into indent/countnote imports
    hasHeaderRow,
  };
}

export function buildParsedImportLines(
  rows: string[][],
  nameCol: number,
  qtyCol: number,
  subCol: number,
  catalog: CatalogItem[],
  aggregateDuplicates: boolean
): ParsedImportLine[] {
  // Build fast lookup maps
  const exactMap = new Map<string, CatalogItem>();
  const normMap = new Map<string, CatalogItem>();
  const tokenIndex: { item: CatalogItem; tokens: Set<string>; norm: string }[] = [];

  for (const item of catalog) {
    if (!item.active) continue;
    const lower = item.name.toLowerCase().trim();
    const norm = normalizeName(item.name);
    exactMap.set(lower, item);
    normMap.set(norm, item);
    tokenIndex.push({ item, tokens: tokenSet(item.name), norm });
  }

  const grouped = new Map<
    string,
    { rawName: string; qty: number; occurrences: number; subcategoryHint?: string }
  >();

  for (const row of rows) {
    const rawName = (row[nameCol] ?? '').trim();
    if (!rawName) continue;
    const lower = rawName.toLowerCase();
    if (SKIP_LABELS.has(lower) || lower.startsWith('grand total') || lower === '(blank)') {
      continue;
    }
    const qtyVal = parseNumericCell(row[qtyCol]);
    if (qtyVal === null || qtyVal < 0) continue;

    const subHint = subCol >= 0 ? (row[subCol] ?? '').trim() : undefined;
    const key = aggregateDuplicates ? normalizeName(rawName) || lower : `${lower}__${grouped.size}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.qty = Math.round((existing.qty + qtyVal) * 100) / 100;
      existing.occurrences += 1;
    } else {
      grouped.set(key, {
        rawName,
        qty: Math.round(qtyVal * 100) / 100,
        occurrences: 1,
        subcategoryHint: subHint,
      });
    }
  }

  const result: ParsedImportLine[] = [];
  for (const entry of grouped.values()) {
    const lower = entry.rawName.toLowerCase().trim();
    const norm = normalizeName(entry.rawName);

    let matchedItem: CatalogItem | null = null;
    let matchType: ParsedImportLine['matchType'] = 'unmatched';

    if (exactMap.has(lower)) {
      matchedItem = exactMap.get(lower)!;
      matchType = 'exact';
    } else if (normMap.has(norm)) {
      matchedItem = normMap.get(norm)!;
      matchType = 'normalized';
    } else {
      // Fuzzy token matching
      const entryTokens = tokenSet(entry.rawName);
      let bestScore = 0;
      let bestCandidate: CatalogItem | null = null;
      for (const cand of tokenIndex) {
        let score = jaccardScore(entryTokens, cand.tokens);
        // Substring bonus when lengths are close
        if (norm.length >= 6 && (cand.norm.includes(norm) || norm.includes(cand.norm))) {
          score = Math.max(score, 0.72);
        }
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = cand.item;
        }
      }
      if (bestCandidate && bestScore >= 0.6) {
        matchedItem = bestCandidate;
        matchType = 'fuzzy';
      }
    }

    result.push({
      rawName: entry.rawName,
      qty: entry.qty,
      occurrences: entry.occurrences,
      matchedItemId: matchedItem?.id ?? null,
      matchedItemName: matchedItem?.name ?? null,
      matchType,
      subcategoryHint: entry.subcategoryHint,
    });
  }

  return result;
}
