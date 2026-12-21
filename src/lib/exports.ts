import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  CatalogItem,
  ComputedSheetRow,
  DailySheet,
  formatShortDate,
  ReceiptRecord,
  WorkspaceProfile,
} from '../types/inventory';

export function exportDailySheetToExcel(
  sheet: DailySheet,
  rows: ComputedSheetRow[],
  receiptsForDate: ReceiptRecord[],
  profile: WorkspaceProfile,
  hideZeroRows: boolean
): void {
  const wb = XLSX.utils.book_new();
  const displayRows = hideZeroRows ? rows.filter((r) => r.presentStock > 0) : rows;
  const dateLabel = formatShortDate(sheet.dateKey);

  // Sheet 1: Prnt File (6 columns — Filter removed; counts instead of sums at bottom)
  const openingCount = displayRows.filter((r) => r.opening > 0).length;
  const stockInCount = displayRows.filter((r) => r.stockIn > 0).length;
  const stockOutCount = displayRows.filter((r) => r.stockOut !== 0).length;
  const presentCount = displayRows.filter((r) => r.presentStock > 0).length;

  const aoa: (string | number)[][] = [
    [`${profile.facilityName} — Emergency Expense Detailed Sheet`, '', '', '', dateLabel, ''],
    ['Formula: Opening + Indent (Stock-in) − Present Stock = Stock Out', '', '', '', '', ''],
    [],
    ['Sr #', 'Opening', 'Name of Items', 'Indent\n(Stock-in)', 'Stock\nOut', 'Present\nStock'],
  ];

  const meds = displayRows.filter((r) => r.category === 'Medicine');
  const surgical = displayRows.filter((r) => r.category === 'Surgical Disposable');

  meds.forEach((r) => {
    aoa.push([
      r.srNo,
      r.opening,
      r.name,
      r.stockIn,
      r.stockOut,
      r.presentStock,
    ]);
  });

  if (surgical.length > 0) {
    aoa.push(['-', '-', 'Surgical Disposable Items', '-', '-', '-']);
    surgical.forEach((r) => {
      aoa.push([
        r.srNo,
        r.opening,
        r.name,
        r.stockIn,
        r.stockOut,
        r.presentStock,
      ]);
    });
  }

  aoa.push([
    displayRows.length,
    openingCount,
    'Total Stock Count (Items)',
    stockInCount,
    stockOutCount,
    presentCount,
  ]);

  const wsMain = XLSX.utils.aoa_to_sheet(aoa);
  const colMax = [4, 7, 15, 10, 5, 7];
  for (let rIdx = 3; rIdx < aoa.length; rIdx += 1) {
    const row = aoa[rIdx];
    for (let cIdx = 0; cIdx < 6; cIdx += 1) {
      const val = String(row[cIdx] ?? '');
      const longestLine = val.split('\n').reduce((m, s) => Math.max(m, s.length), 0);
      if (longestLine > colMax[cIdx]) colMax[cIdx] = longestLine;
    }
  }
  wsMain['!cols'] = colMax.map((len, idx) => ({
    wch: idx === 2 ? Math.min(Math.max(len + 2, 32), 72) : Math.max(len + 2, 6),
  }));
  wsMain['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
    { s: { r: 0, c: 4 }, e: { r: 0, c: 5 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 5 } },
  ];
  wsMain['!autofilter'] = { ref: `A4:F${aoa.length - 1}` };
  wsMain['!margins'] = { left: 0.25, right: 0.25, top: 0.35, bottom: 0.35, header: 0.2, footer: 0.2 };
  XLSX.utils.book_append_sheet(wb, wsMain, 'Prnt File');

  // Sheet 2: Indent & CountNote Summary
  const indentAoa: (string | number)[][] = [
    [`Indent & CountNote Summary — ${dateLabel}`],
    [],
    ['Type', 'Title', 'Reference No', 'Source File', 'Item Count', 'Total Qty', 'Notes'],
  ];
  receiptsForDate.forEach((rcpt) => {
    indentAoa.push([
      rcpt.type,
      rcpt.title,
      rcpt.referenceNo,
      rcpt.sourceFileName,
      rcpt.itemCount,
      rcpt.totalQty,
      rcpt.notes,
    ]);
  });
  const wsIndent = XLSX.utils.aoa_to_sheet(indentAoa);
  wsIndent['!cols'] = [
    { wch: 16 },
    { wch: 32 },
    { wch: 16 },
    { wch: 28 },
    { wch: 12 },
    { wch: 12 },
    { wch: 36 },
  ];
  XLSX.utils.book_append_sheet(wb, wsIndent, 'Receipts');

  // Sheet 3: Stock Alerts
  const alertRows = rows.filter((r) => r.status !== 'ok');
  const alertAoa: (string | number)[][] = [
    [`Stock Alerts — ${dateLabel}`],
    [],
    ['Sr No', 'Name of Items', 'Category', 'Present Stock', 'Min Threshold', 'Stock Out', 'Alert Status', 'Filter'],
  ];
  alertRows.forEach((r) => {
    const label =
      r.status === 'zero'
        ? 'Out of Stock'
        : r.status === 'low'
          ? 'Low Stock'
          : 'Negative Variance';
    alertAoa.push([
      r.srNo,
      r.name,
      r.category,
      r.presentStock,
      r.minThreshold,
      r.stockOut,
      label,
      r.filterTag,
    ]);
  });
  const wsAlerts = XLSX.utils.aoa_to_sheet(alertAoa);
  wsAlerts['!cols'] = [
    { wch: 7 },
    { wch: 48 },
    { wch: 20 },
    { wch: 14 },
    { wch: 14 },
    { wch: 12 },
    { wch: 18 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, wsAlerts, 'Alerts');

  XLSX.writeFile(wb, `Emergency_Expense_Sheet_${sheet.dateKey}.xlsx`);
}

export function exportDailySheetToPdf(
  sheet: DailySheet,
  rows: ComputedSheetRow[],
  profile: WorkspaceProfile,
  hideZeroRows: boolean
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const dateLabel = formatShortDate(sheet.dateKey);
  const displayRows = hideZeroRows ? rows.filter((r) => r.presentStock > 0) : rows;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(profile.facilityName || 'Emergency Pharmacy & Medical Store', 10, 11);

  doc.setFontSize(9.5);
  doc.text(`Emergency Expense Detailed Sheet — ${dateLabel}`, 10, 16);

  const openingCount = displayRows.filter((r) => r.opening > 0).length;
  const stockInCount = displayRows.filter((r) => r.stockIn > 0).length;
  const stockOutCount = displayRows.filter((r) => r.stockOut !== 0).length;
  const presentCount = displayRows.filter((r) => r.presentStock > 0).length;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Formula: Opening + Indent (Stock-in) - Present Stock = Stock Out   |   Items: ${displayRows.length}   Opening: ${openingCount}   Indent: ${stockInCount}   Stock Out: ${stockOutCount}   Present: ${presentCount}`,
    10,
    20.5
  );
  doc.setTextColor(15, 23, 42);

  const meds = displayRows.filter((r) => r.category === 'Medicine');
  const surgical = displayRows.filter((r) => r.category === 'Surgical Disposable');

  const body: (string | number | { content: string; colSpan: number; styles: Record<string, unknown> })[][] = [];

  meds.forEach((r) => {
    body.push([
      r.srNo,
      r.opening || '-',
      r.name,
      r.stockIn || '-',
      r.stockOut !== 0 ? r.stockOut : '-',
      r.presentStock || '-',
    ]);
  });

  if (surgical.length > 0) {
    body.push([
      {
        content: 'Surgical Disposable Items',
        colSpan: 6,
        styles: {
          fillColor: [254, 240, 138],
          textColor: [0, 0, 0],
          fontStyle: 'bold',
          halign: 'center',
        },
      },
    ]);
    surgical.forEach((r) => {
      body.push([
        r.srNo,
        r.opening || '-',
        r.name,
        r.stockIn || '-',
        r.stockOut !== 0 ? r.stockOut : '-',
        r.presentStock || '-',
      ]);
    });
  }

  body.push([
    displayRows.length,
    openingCount,
    'Total Stock Count (Items)',
    stockInCount,
    stockOutCount,
    presentCount,
  ]);

  autoTable(doc, {
    startY: 23,
    margin: { left: 7, right: 7, top: 9, bottom: 13 },
    theme: 'grid',
    head: [['Sr #', 'Opening', 'Name of Items', 'Indent\n(Stock-in)', 'Stock\nOut', 'Present\nStock']],
    body,
    styles: {
      fontSize: 6.4,
      cellPadding: 1.05,
      lineColor: [0, 0, 0],
      lineWidth: 0.2,
      textColor: [0, 0, 0],
      valign: 'middle',
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      fontStyle: 'bold',
      fontSize: 6.8,
      halign: 'center',
      valign: 'middle',
    },
    alternateRowStyles: {
      fillColor: [255, 255, 255],
    },
    columnStyles: {
      0: { cellWidth: 'wrap', halign: 'center' },
      1: { cellWidth: 'wrap', halign: 'right' },
      2: { cellWidth: 'auto', halign: 'left' },
      3: { cellWidth: 'wrap', halign: 'right' },
      4: { cellWidth: 'wrap', halign: 'right' },
      5: { cellWidth: 'wrap', halign: 'right' },
    },
    didDrawPage: (data) => {
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `Prepared By: ${profile.preparedBy || '________________'}`,
        10,
        pageHeight - 6
      );
      doc.text(
        `Checked By: ${profile.checkedBy || '________________'}`,
        82,
        pageHeight - 6
      );
      doc.text(
        `Page ${data.pageNumber}`,
        doc.internal.pageSize.getWidth() - 18,
        pageHeight - 6
      );
    },
  });

  doc.save(`Emergency_Expense_Sheet_${sheet.dateKey}.pdf`);
}

export function exportReceiptToPdf(
  receipt: ReceiptRecord,
  catalogMap: Map<string, CatalogItem>,
  profile: WorkspaceProfile
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const dateLabel = formatShortDate(receipt.dateKey);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(profile.facilityName || 'Emergency Pharmacy & Medical Store', 12, 14);
  doc.setFontSize(10);
  doc.text(receipt.title, 12, 20);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    `Date: ${dateLabel}   |   Ref: ${receipt.referenceNo || '—'}   |   Type: ${receipt.type.replace(/_/g, ' ')}   |   Source: ${receipt.sourceFileName || 'Manual Entry'}`,
    12,
    26
  );

  const rows = Object.entries(receipt.items)
    .map(([id, qty]) => {
      const item = catalogMap.get(id);
      return {
        srNo: item?.srNo ?? 999,
        name: item?.name ?? id,
        category: item?.category ?? '—',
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

  autoTable(doc, {
    startY: 31,
    margin: { left: 12, right: 12 },
    head: [['#', 'Sr No', 'Item Name', 'Category', 'Quantity']],
    body: [
      ...rows.map((r, idx) => [idx + 1, r.srNo, r.name, r.category, r.qty]),
      ['', '', 'Total Quantity', `${rows.length} items`, receipt.totalQty],
    ],
    styles: { fontSize: 8, cellPadding: 2, lineColor: [203, 213, 225], lineWidth: 0.15 },
    headStyles: { fillColor: [15, 118, 110], textColor: [255, 255, 255] },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 14, halign: 'center' },
      2: { cellWidth: 108 },
      3: { cellWidth: 32 },
      4: { cellWidth: 22, halign: 'right' },
    },
  });

  doc.save(`Receipt_${receipt.dateKey}_${receipt.referenceNo || receipt.id}.pdf`);
}

export function exportPresentStockToExcel(
  sheet: DailySheet,
  rows: ComputedSheetRow[],
  profile: WorkspaceProfile,
  _hideZeroRows: boolean
): void {
  const wb = XLSX.utils.book_new();
  const displayRows = rows.filter((r) => r.presentStock > 0);
  const dateLabel = formatShortDate(sheet.dateKey);
  const presentCount = displayRows.length;

  const aoa: (string | number)[][] = [
    [`${profile.facilityName} — Present Stock List`, '', dateLabel],
    [],
    ['Sr #', 'Name of Items', 'Present Stock'],
  ];

  const meds = displayRows.filter((r) => r.category === 'Medicine');
  const surgical = displayRows.filter((r) => r.category === 'Surgical Disposable');

  meds.forEach((r) => {
    aoa.push([r.srNo, r.name, r.presentStock]);
  });

  if (surgical.length > 0) {
    aoa.push(['-', 'Surgical Disposable Items', '-']);
    surgical.forEach((r) => {
      aoa.push([r.srNo, r.name, r.presentStock]);
    });
  }

  aoa.push([displayRows.length, 'Total Stock Count (Items)', presentCount]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const longestName = aoa.slice(2).reduce((m, row) => Math.max(m, String(row[1] ?? '').length), 15);
  ws['!cols'] = [
    { wch: 7 },
    { wch: Math.min(Math.max(longestName + 2, 34), 76) },
    { wch: 15 },
  ];
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  ws['!autofilter'] = { ref: `A3:C${aoa.length - 1}` };
  XLSX.utils.book_append_sheet(wb, ws, 'Present Stock');
  XLSX.writeFile(wb, `Present_Stock_List_${sheet.dateKey}.xlsx`);
}

export function exportPresentStockToPdf(
  sheet: DailySheet,
  rows: ComputedSheetRow[],
  profile: WorkspaceProfile,
  _hideZeroRows: boolean
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const dateLabel = formatShortDate(sheet.dateKey);
  const displayRows = rows.filter((r) => r.presentStock > 0);
  const presentCount = displayRows.length;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(profile.facilityName || 'Emergency Pharmacy & Medical Store', 10, 11);

  doc.setFontSize(9.5);
  doc.text(`Present Stock List — ${dateLabel}`, 10, 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Items Shown: ${displayRows.length}   |   In Stock Count: ${presentCount}`, 10, 20.5);
  doc.setTextColor(15, 23, 42);

  const meds = displayRows.filter((r) => r.category === 'Medicine');
  const surgical = displayRows.filter((r) => r.category === 'Surgical Disposable');
  const body: (string | number | { content: string; colSpan: number; styles: Record<string, unknown> })[][] = [];

  meds.forEach((r) => {
    body.push([r.srNo, r.name, r.presentStock || '-']);
  });

  if (surgical.length > 0) {
    body.push([
      {
        content: 'Surgical Disposable Items',
        colSpan: 3,
        styles: {
          fillColor: [254, 240, 138],
          textColor: [0, 0, 0],
          fontStyle: 'bold',
          halign: 'center',
        },
      },
    ]);
    surgical.forEach((r) => {
      body.push([r.srNo, r.name, r.presentStock || '-']);
    });
  }

  body.push([displayRows.length, 'Total Stock Count (Items)', presentCount]);

  autoTable(doc, {
    startY: 23,
    margin: { left: 8, right: 8, top: 9, bottom: 13 },
    theme: 'grid',
    head: [['Sr #', 'Name of Items', 'Present Stock']],
    body,
    styles: {
      fontSize: 6.8,
      cellPadding: 1.2,
      lineColor: [0, 0, 0],
      lineWidth: 0.2,
      textColor: [0, 0, 0],
      valign: 'middle',
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      fontStyle: 'bold',
      fontSize: 7.2,
      halign: 'center',
      valign: 'middle',
    },
    columnStyles: {
      0: { cellWidth: 'wrap', halign: 'center' },
      1: { cellWidth: 'auto', halign: 'left' },
      2: { cellWidth: 'wrap', halign: 'right' },
    },
    didDrawPage: (data) => {
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text(`Prepared By: ${profile.preparedBy || '________________'}`, 10, pageHeight - 6);
      doc.text(`Checked By: ${profile.checkedBy || '________________'}`, 82, pageHeight - 6);
      doc.text(`Page ${data.pageNumber}`, doc.internal.pageSize.getWidth() - 18, pageHeight - 6);
    },
  });

  doc.save(`Present_Stock_List_${sheet.dateKey}.pdf`);
}
