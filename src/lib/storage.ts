import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  CATALOG_BASELINE_VERSION,
  DEFAULT_CATALOG,
  DEFAULT_PROFILE,
  getSampleReceiptsFor2026_12_18,
  getSampleSeedEntriesFor2026_12_17,
  getSampleSeedEntriesFor2026_12_18,
} from '../data/defaultCatalog';
import {
  CatalogItem,
  DailySheet,
  DateIndexSummary,
  LocalDatabaseSnapshot,
  ReceiptRecord,
  WorkspaceProfile,
} from '../types/inventory';
import { db, handleFirestoreError, OperationType } from './firebase';
import { buildDailySheetSnapshot, reconcileOpeningChain, toDateIndexSummary } from './sheetMath';
import { PHARMACY_MAP, PharmacyId } from '../types/pharmacies';

const LEGACY_LOCAL_STORAGE_KEY = 'medstock_ledger_v1';

export function getPharmacyStorageKey(pharmacyId: PharmacyId): string {
  return `medstock_ledger_v2_${pharmacyId}`;
}

export function createCleanPharmacyDatabase(pharmacyId: PharmacyId): LocalDatabaseSnapshot {
  const pharmacyName = PHARMACY_MAP[pharmacyId]?.name ?? 'Hospital Pharmacy';
  return {
    version: CATALOG_BASELINE_VERSION,
    profile: {
      ...DEFAULT_PROFILE,
      facilityName: pharmacyName,
      departmentName: pharmacyName,
      preparedBy: '',
      checkedBy: '',
      updatedAtIso: new Date().toISOString(),
    },
    catalog: structuredClone(DEFAULT_CATALOG),
    catalogVersion: CATALOG_BASELINE_VERSION,
    sheets: {},
    receipts: [],
  };
}

export function createInitialLocalDatabase(): LocalDatabaseSnapshot {
  const sheet17 = buildDailySheetSnapshot(
    '2026-12-17',
    DEFAULT_CATALOG,
    getSampleSeedEntriesFor2026_12_17(),
    DEFAULT_PROFILE.defaultLowStockThreshold,
    {
      openingSource: 'manual',
      notes: 'Previous day closing snapshot (closing stock automatically carries forward as 18 Dec opening).',
      syncedToCloud: false,
    }
  );
  const sheet18 = buildDailySheetSnapshot(
    '2026-12-18',
    DEFAULT_CATALOG,
    getSampleSeedEntriesFor2026_12_18(),
    DEFAULT_PROFILE.defaultLowStockThreshold,
    {
      openingSource: 'previous_day',
      previousDateKey: '2026-12-17',
      notes: 'Sample Emergency Expense Detailed Sheet populated from IPD Indent and IPD LP CountNote.',
      syncedToCloud: false,
    }
  );
  return {
    version: CATALOG_BASELINE_VERSION,
    profile: { ...DEFAULT_PROFILE },
    catalog: structuredClone(DEFAULT_CATALOG),
    catalogVersion: CATALOG_BASELINE_VERSION,
    sheets: {
      '2026-12-17': sheet17,
      '2026-12-18': sheet18,
    },
    receipts: getSampleReceiptsFor2026_12_18(),
  };
}

const CLOSING_QTY_REPAIR_MAP: Record<string, { bad: number; good: number }> = {
  srg_102: { bad: 29, good: 3 }, // Breathing Circuit Adult
  srg_117: { bad: 9, good: 7 }, // ECG Roll 80mm
  med_091: { bad: 3950, good: 50 }, // Tetanus Toxoid
  med_068: { bad: 39, good: 10 }, // Naloxone
  med_061: { bad: 10, good: 10 }, // Mannitol
  med_073: { bad: 628, good: 30 }, // Ondansetron
  med_008: { bad: 2214, good: 30 }, // Amiodarone HCl
  med_029: { bad: 241, good: 200 }, // Clopidogrel
  med_057: { bad: 241, good: 50 }, // Lignocaine Gel
  med_088: { bad: 789, good: 4 }, // Streptokinase
  med_060: { bad: 23, good: 22 }, // Magnesium Sulphate
  med_074: { bad: 4626, good: 48 }, // Paracetamol Infusion
  med_054: { bad: 45, good: 37 }, // Labetalol
  med_045: { bad: 30, good: 27 }, // Hydralazine HCl
};

function repairStaleClosingQtyImports(snapshot: LocalDatabaseSnapshot): LocalDatabaseSnapshot {
  let repaired = false;
  const nextSheets: Record<string, DailySheet> = { ...snapshot.sheets };

  for (const [dk, sheet] of Object.entries(snapshot.sheets)) {
    // Only repair a sheet if it carries the exact corrupted Amiodarone closing_qty fingerprint (2214)
    const amio = sheet.entries?.['med_008'];
    if (amio && (amio.c === 2214 || amio.i === 2214)) {
      const fixedEntries = { ...sheet.entries };
      for (const [itemId, pair] of Object.entries(CLOSING_QTY_REPAIR_MAP)) {
        const entry = fixedEntries[itemId];
        if (!entry) continue;
        let changed = false;
        let nextC = entry.c;
        let nextI = entry.i;
        if (entry.c === pair.bad) {
          nextC = pair.good;
          changed = true;
        } else if (entry.i === pair.bad && itemId === 'med_008') {
          nextI = pair.good;
          changed = true;
        }
        if (changed) {
          fixedEntries[itemId] = { ...entry, i: nextI, c: nextC };
        }
      }
      nextSheets[dk] = buildDailySheetSnapshot(
        dk,
        snapshot.catalog,
        fixedEntries,
        snapshot.profile.defaultLowStockThreshold,
        {
          openingSource: sheet.openingSource,
          previousDateKey: sheet.previousDateKey,
          notes: sheet.notes,
          syncedToCloud: false,
        }
      );
      repaired = true;
    }
  }

  const nextReceipts = snapshot.receipts.map((rcpt) => {
    if (rcpt.type === 'count_note' && rcpt.items?.['med_008'] === 2214) {
      const fixedItems = { ...rcpt.items };
      let totalQty = 0;
      for (const [itemId, qty] of Object.entries(fixedItems)) {
        const pair = CLOSING_QTY_REPAIR_MAP[itemId];
        fixedItems[itemId] = pair && qty === pair.bad ? pair.good : qty;
        totalQty += fixedItems[itemId];
      }
      repaired = true;
      return {
        ...rcpt,
        items: fixedItems,
        totalQty: Math.round(totalQty * 100) / 100,
        syncedToCloud: false,
      };
    }
    return rcpt;
  });

  if (!repaired) return snapshot;
  return { ...snapshot, sheets: nextSheets, receipts: nextReceipts };
}

function normItemKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function migrateToFullBaseline(snapshot: LocalDatabaseSnapshot): LocalDatabaseSnapshot {
  if ((snapshot.version || 1) >= CATALOG_BASELINE_VERSION) return snapshot;

  // Build lookup from normalized name -> new canonical 348-item ID
  const newByName = new Map<string, CatalogItem>();
  for (const item of DEFAULT_CATALOG) {
    newByName.set(normItemKey(item.name), item);
  }

  // Remap any old IDs -> new canonical IDs for extra user dates (preserve all other dates!)
  const idRemap = new Map<string, string>();
  const customExtras: CatalogItem[] = [];
  let maxSr = DEFAULT_CATALOG.reduce((m, c) => Math.max(m, c.srNo), 0);

  for (const oldItem of snapshot.catalog || []) {
    const matched = newByName.get(normItemKey(oldItem.name));
    if (matched) {
      idRemap.set(oldItem.id, matched.id);
    } else if (!/^(med|srg)_\d{3}$/.test(oldItem.id)) {
      // User-created custom item — keep it!
      maxSr += 1;
      customExtras.push({ ...oldItem, srNo: maxSr });
      idRemap.set(oldItem.id, oldItem.id);
    }
  }

  const nextCatalog = [...structuredClone(DEFAULT_CATALOG), ...customExtras];
  const nextSheets: Record<string, DailySheet> = {};

  // Remap any dates created outside the sample 17/18 Dec pair
  for (const [dk, sheet] of Object.entries(snapshot.sheets || {})) {
    if (dk === '2026-12-17' || dk === '2026-12-18') continue;
    const remappedEntries: Record<string, { o: number; i: number; c: number; p: number }> = {};
    for (const [oldId, entry] of Object.entries(sheet.entries || {})) {
      const targetId = idRemap.get(oldId) ?? oldId;
      remappedEntries[targetId] = entry;
    }
    nextSheets[dk] = buildDailySheetSnapshot(
      dk,
      nextCatalog,
      remappedEntries,
      snapshot.profile?.defaultLowStockThreshold ?? DEFAULT_PROFILE.defaultLowStockThreshold,
      {
        openingSource: sheet.openingSource,
        previousDateKey: sheet.previousDateKey,
        notes: sheet.notes,
        syncedToCloud: false,
      }
    );
  }

  // Install exact manual 18-Dec-2026 baseline & matching 17-Dec closing stock
  nextSheets['2026-12-17'] = buildDailySheetSnapshot(
    '2026-12-17',
    nextCatalog,
    getSampleSeedEntriesFor2026_12_17(),
    snapshot.profile?.defaultLowStockThreshold ?? DEFAULT_PROFILE.defaultLowStockThreshold,
    {
      openingSource: 'manual',
      notes: 'Baseline opening snapshot matching 18 Dec 2026 manual Excel sheet.',
      syncedToCloud: false,
    }
  );
  nextSheets['2026-12-18'] = buildDailySheetSnapshot(
    '2026-12-18',
    nextCatalog,
    getSampleSeedEntriesFor2026_12_18(),
    snapshot.profile?.defaultLowStockThreshold ?? DEFAULT_PROFILE.defaultLowStockThreshold,
    {
      openingSource: 'previous_day',
      previousDateKey: '2026-12-17',
      notes: 'Matched to manual Emergency Expense Detailed Sheet (348 items, 18-Dec-2026).',
      syncedToCloud: false,
    }
  );

  // Refresh the two sample receipts with exact new IDs while keeping any user-uploaded receipts
  const customReceipts = (snapshot.receipts || []).filter(
    (r) => r.id !== 'rcpt_20261218_ipd_indent' && r.id !== 'rcpt_20261218_lp_countnote'
  );
  const nextReceipts = [...getSampleReceiptsFor2026_12_18(), ...customReceipts];

  return {
    ...snapshot,
    version: CATALOG_BASELINE_VERSION,
    catalog: nextCatalog,
    catalogVersion: Math.max(CATALOG_BASELINE_VERSION, (snapshot.catalogVersion || 1) + 1),
    sheets: nextSheets,
    receipts: nextReceipts,
  };
}

export function loadLocalDatabase(pharmacyId: PharmacyId = 'er_pharmacy'): LocalDatabaseSnapshot {
  const storageKey = getPharmacyStorageKey(pharmacyId);
  try {
    let raw = localStorage.getItem(storageKey);

    // Migrate legacy single-pharmacy ER data ONLY into ER Pharmacy so other pharmacies stay clean
    if (!raw && pharmacyId === 'er_pharmacy') {
      raw = localStorage.getItem(LEGACY_LOCAL_STORAGE_KEY);
    }

    if (!raw) {
      const fresh =
        pharmacyId === 'er_pharmacy'
          ? createInitialLocalDatabase()
          : createCleanPharmacyDatabase(pharmacyId);
      saveLocalDatabase(fresh, pharmacyId);
      return fresh;
    }

    const parsed = JSON.parse(raw) as LocalDatabaseSnapshot;
    if (!parsed || !Array.isArray(parsed.catalog) || typeof parsed.sheets !== 'object') {
      throw new Error('Invalid local schema');
    }

    let current = repairStaleClosingQtyImports(parsed);
    const migrated = migrateToFullBaseline(current);
    const changedMigration = migrated !== parsed;
    if (changedMigration) {
      current = migrated;
    }

    const reconciled = reconcileOpeningChain(
      current.sheets,
      current.catalog,
      current.profile?.defaultLowStockThreshold ?? DEFAULT_PROFILE.defaultLowStockThreshold
    );
    if (reconciled.changedSheets.length > 0) {
      current = { ...current, sheets: reconciled.sheets };
    }

    if (changedMigration || reconciled.changedSheets.length > 0 || !localStorage.getItem(storageKey)) {
      saveLocalDatabase(current, pharmacyId);
    }
    return current;
  } catch {
    const fresh =
      pharmacyId === 'er_pharmacy'
        ? createInitialLocalDatabase()
        : createCleanPharmacyDatabase(pharmacyId);
    saveLocalDatabase(fresh, pharmacyId);
    return fresh;
  }
}

export function saveLocalDatabase(
  snapshot: LocalDatabaseSnapshot,
  pharmacyId: PharmacyId = 'er_pharmacy'
): void {
  try {
    localStorage.setItem(getPharmacyStorageKey(pharmacyId), JSON.stringify(snapshot));
  } catch (err) {
    console.error('Failed to persist locally:', err);
  }
}

// ---------------------------------------------------------------------------
// Cloud Firestore Persistence (Strictly Owner-Scoped & Security-Rule Aligned)
// ---------------------------------------------------------------------------

function sanitizeCatalogMap(catalog: CatalogItem[]): Record<string, Omit<CatalogItem, 'id'>> {
  const map: Record<string, Omit<CatalogItem, 'id'>> = {};
  for (const item of catalog.slice(0, 1500)) {
    map[item.id] = {
      srNo: item.srNo,
      name: item.name.slice(0, 200),
      category: item.category,
      filterTag: item.filterTag,
      unit: item.unit.slice(0, 32),
      minThreshold: Math.max(0, Number(item.minThreshold) || 0),
      active: Boolean(item.active),
    };
  }
  return map;
}

export async function cloudSaveProfile(uid: string, profile: WorkspaceProfile): Promise<void> {
  const path = `users/${uid}/meta/profile`;
  try {
    const ref = doc(db, 'users', uid, 'meta', 'profile');
    const snap = await getDoc(ref);
    const payload = {
      ownerId: uid,
      facilityName: (profile.facilityName || 'Emergency Pharmacy').slice(0, 160),
      departmentName: (profile.departmentName || '').slice(0, 160),
      preparedBy: (profile.preparedBy || '').slice(0, 120),
      checkedBy: (profile.checkedBy || '').slice(0, 120),
      defaultLowStockThreshold: Math.max(0, Math.min(100000, Number(profile.defaultLowStockThreshold) || 0)),
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, {
        facilityName: payload.facilityName,
        departmentName: payload.departmentName,
        preparedBy: payload.preparedBy,
        checkedBy: payload.checkedBy,
        defaultLowStockThreshold: payload.defaultLowStockThreshold,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function cloudSaveCatalog(
  uid: string,
  catalog: CatalogItem[],
  version: number
): Promise<void> {
  const path = `users/${uid}/meta/catalog`;
  try {
    const ref = doc(db, 'users', uid, 'meta', 'catalog');
    const snap = await getDoc(ref);
    const itemsMap = sanitizeCatalogMap(catalog);
    const itemCount = Object.keys(itemsMap).length;
    if (snap.exists()) {
      await updateDoc(ref, {
        version: Math.max(1, version),
        itemCount,
        items: itemsMap,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        version: Math.max(1, version),
        itemCount,
        items: itemsMap,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function cloudSaveDailySheet(uid: string, sheet: DailySheet): Promise<void> {
  const path = `users/${uid}/dailySheets/${sheet.dateKey}`;
  try {
    const ref = doc(db, 'users', uid, 'dailySheets', sheet.dateKey);
    const snap = await getDoc(ref);

    const safeEntries: Record<string, { o: number; i: number; c: number; p: number }> = {};
    const entryPairs = Object.entries(sheet.entries).slice(0, 1500);
    for (const [id, e] of entryPairs) {
      safeEntries[id] = {
        o: Math.max(0, Number(e.o) || 0),
        i: Math.max(0, Number(e.i) || 0),
        c: Math.max(0, Number(e.c) || 0),
        p: Math.max(0, Number(e.p) || 0),
      };
    }

    const baseData = {
      year: Math.max(2000, Math.min(2100, Number(sheet.year) || 2026)),
      openingSource: sheet.openingSource,
      previousDateKey: sheet.previousDateKey || '',
      notes: (sheet.notes || '').slice(0, 1000),
      totalItems: Math.max(0, Math.min(1500, sheet.totalItems)),
      totalOpening: Math.max(0, sheet.totalOpening),
      totalIndent: Math.max(0, sheet.totalIndent),
      totalCountNote: Math.max(0, sheet.totalCountNote),
      totalStockIn: Math.max(0, sheet.totalStockIn),
      totalPresent: Math.max(0, sheet.totalPresent),
      totalStockOut: Number(sheet.totalStockOut) || 0,
      zeroStockCount: Math.max(0, sheet.zeroStockCount),
      lowStockCount: Math.max(0, sheet.lowStockCount),
      varianceCount: Math.max(0, sheet.varianceCount),
      entries: safeEntries,
      updatedAt: serverTimestamp(),
    };

    if (snap.exists()) {
      await updateDoc(ref, baseData);
    } else {
      await setDoc(ref, {
        ownerId: uid,
        dateKey: sheet.dateKey,
        ...baseData,
        createdAt: serverTimestamp(),
      });
    }

    // Also update compact dateIndex document (1 write per save for instant multi-year browsing)
    const idxRef = doc(db, 'users', uid, 'meta', 'dateIndex');
    const idxSnap = await getDoc(idxRef);
    const summary: DateIndexSummary = toDateIndexSummary(sheet);
    if (idxSnap.exists()) {
      const existingDates = (idxSnap.data().dates as Record<string, DateIndexSummary>) || {};
      await updateDoc(idxRef, {
        dates: { ...existingDates, [sheet.dateKey]: summary },
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(idxRef, {
        ownerId: uid,
        dates: { [sheet.dateKey]: summary },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function cloudSaveReceipt(uid: string, receipt: ReceiptRecord): Promise<void> {
  const safeId = receipt.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/receipts/${safeId}`;
  try {
    const ref = doc(db, 'users', uid, 'receipts', safeId);
    const existing = await getDoc(ref);
    if (existing.exists()) return; // Receipts are append-only
    await setDoc(ref, {
      ownerId: uid,
      dateKey: receipt.dateKey,
      year: Math.max(2000, Math.min(2100, Number(receipt.year) || 2026)),
      type: receipt.type,
      title: receipt.title.slice(0, 160),
      referenceNo: (receipt.referenceNo || '').slice(0, 64),
      sourceFileName: (receipt.sourceFileName || '').slice(0, 160),
      notes: (receipt.notes || '').slice(0, 500),
      itemCount: Math.max(0, Math.min(1500, receipt.itemCount)),
      totalQty: Math.max(0, receipt.totalQty),
      items: receipt.items,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function cloudDeleteReceipt(uid: string, receiptId: string): Promise<void> {
  const safeId = receiptId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/receipts/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'receipts', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function cloudFetchAllUserData(uid: string): Promise<{
  profile: WorkspaceProfile | null;
  catalog: CatalogItem[] | null;
  catalogVersion: number;
  dateIndex: Record<string, DateIndexSummary>;
  recentSheets: Record<string, DailySheet>;
  receipts: ReceiptRecord[];
}> {
  let profile: WorkspaceProfile | null = null;
  let catalog: CatalogItem[] | null = null;
  let catalogVersion = 1;
  let dateIndex: Record<string, DateIndexSummary> = {};
  const recentSheets: Record<string, DailySheet> = {};
  const receipts: ReceiptRecord[] = [];

  try {
    const profileSnap = await getDoc(doc(db, 'users', uid, 'meta', 'profile'));
    if (profileSnap.exists()) {
      const d = profileSnap.data();
      profile = {
        facilityName: String(d.facilityName ?? DEFAULT_PROFILE.facilityName),
        departmentName: String(d.departmentName ?? ''),
        preparedBy: String(d.preparedBy ?? ''),
        checkedBy: String(d.checkedBy ?? ''),
        defaultLowStockThreshold: Number(d.defaultLowStockThreshold ?? 15),
        updatedAtIso: d.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
      };
    }

    const catalogSnap = await getDoc(doc(db, 'users', uid, 'meta', 'catalog'));
    if (catalogSnap.exists()) {
      const d = catalogSnap.data();
      catalogVersion = Number(d.version ?? 1);
      const rawMap = (d.items ?? {}) as Record<string, Omit<CatalogItem, 'id'>>;
      catalog = Object.entries(rawMap)
        .map(([id, item]) => ({ id, ...item }))
        .sort((a, b) => {
          if (a.category !== b.category) return a.category === 'Medicine' ? -1 : 1;
          if (a.srNo !== b.srNo) return a.srNo - b.srNo;
          return a.name.localeCompare(b.name);
        });
    }

    const idxSnap = await getDoc(doc(db, 'users', uid, 'meta', 'dateIndex'));
    if (idxSnap.exists()) {
      dateIndex = ((idxSnap.data().dates ?? {}) as Record<string, DateIndexSummary>);
    }

    const sheetsQuery = query(
      collection(db, 'users', uid, 'dailySheets'),
      where('ownerId', '==', uid),
      limit(180)
    );
    const sheetsSnap = await getDocs(sheetsQuery);
    sheetsSnap.forEach((docSnap) => {
      const d = docSnap.data();
      recentSheets[docSnap.id] = {
        dateKey: String(d.dateKey),
        year: Number(d.year),
        openingSource: d.openingSource,
        previousDateKey: String(d.previousDateKey ?? ''),
        notes: String(d.notes ?? ''),
        totalItems: Number(d.totalItems ?? 0),
        totalOpening: Number(d.totalOpening ?? 0),
        totalIndent: Number(d.totalIndent ?? 0),
        totalCountNote: Number(d.totalCountNote ?? 0),
        totalStockIn: Number(d.totalStockIn ?? 0),
        totalPresent: Number(d.totalPresent ?? 0),
        totalStockOut: Number(d.totalStockOut ?? 0),
        zeroStockCount: Number(d.zeroStockCount ?? 0),
        lowStockCount: Number(d.lowStockCount ?? 0),
        varianceCount: Number(d.varianceCount ?? 0),
        entries: d.entries ?? {},
        updatedAtIso: d.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
        syncedToCloud: true,
      };
    });

    const receiptsQuery = query(
      collection(db, 'users', uid, 'receipts'),
      where('ownerId', '==', uid),
      limit(250)
    );
    const receiptsSnap = await getDocs(receiptsQuery);
    receiptsSnap.forEach((docSnap) => {
      const d = docSnap.data();
      receipts.push({
        id: docSnap.id,
        dateKey: String(d.dateKey),
        year: Number(d.year),
        type: d.type,
        title: String(d.title),
        referenceNo: String(d.referenceNo ?? ''),
        sourceFileName: String(d.sourceFileName ?? ''),
        notes: String(d.notes ?? ''),
        itemCount: Number(d.itemCount ?? 0),
        totalQty: Number(d.totalQty ?? 0),
        items: d.items ?? {},
        createdAtIso: d.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
        syncedToCloud: true,
      });
    });
    receipts.sort((a, b) => b.dateKey.localeCompare(a.dateKey) || b.createdAtIso.localeCompare(a.createdAtIso));

    return { profile, catalog, catalogVersion, dateIndex, recentSheets, receipts };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
  }
}

export async function cloudFetchDailySheetByDate(
  uid: string,
  dateKey: string
): Promise<DailySheet | null> {
  const path = `users/${uid}/dailySheets/${dateKey}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'dailySheets', dateKey));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      dateKey: String(d.dateKey),
      year: Number(d.year),
      openingSource: d.openingSource,
      previousDateKey: String(d.previousDateKey ?? ''),
      notes: String(d.notes ?? ''),
      totalItems: Number(d.totalItems ?? 0),
      totalOpening: Number(d.totalOpening ?? 0),
      totalIndent: Number(d.totalIndent ?? 0),
      totalCountNote: Number(d.totalCountNote ?? 0),
      totalStockIn: Number(d.totalStockIn ?? 0),
      totalPresent: Number(d.totalPresent ?? 0),
      totalStockOut: Number(d.totalStockOut ?? 0),
      zeroStockCount: Number(d.zeroStockCount ?? 0),
      lowStockCount: Number(d.lowStockCount ?? 0),
      varianceCount: Number(d.varianceCount ?? 0),
      entries: d.entries ?? {},
      updatedAtIso: d.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
      syncedToCloud: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}
