import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  Cloud,
  FileSpreadsheet,
  LayoutDashboard,
  LogOut,
  Menu,
  ReceiptText,
  Settings,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { CatalogSettingsView } from './components/CatalogSettingsView';
import { DailySheetView } from './components/DailySheetView';
import { DashboardView } from './components/DashboardView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ImportMode, ImportView } from './components/ImportView';
import { LoginView } from './components/LoginView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ReceiptsView } from './components/ReceiptsView';
import {
  CATALOG_BASELINE_VERSION,
  DEFAULT_CATALOG,
  getSampleReceiptsFor2026_12_18,
  getSampleSeedEntriesFor2026_12_17,
  getSampleSeedEntriesFor2026_12_18,
} from './data/defaultCatalog';
import {
  exportDailySheetToExcel,
  exportDailySheetToPdf,
  exportPresentStockToExcel,
  exportPresentStockToPdf,
} from './lib/exports';
import { auth, googleProvider, testConnection } from './lib/firebase';
import { isBrowserAdminConfigured } from './lib/localAuth';
import {
  buildCarryForwardEntries,
  buildDailySheetSnapshot,
  cascadeOpeningForward,
  computeSheetRows,
  findMostRecentPreviousSheet,
  getMissingUploads,
  reconcileOpeningChain,
  sortCatalogAlphabeticallyAndReindex,
  toDateIndexSummary,
} from './lib/sheetMath';
import {
  cloudDeleteReceipt,
  cloudFetchAllUserData,
  cloudFetchDailySheetByDate,
  cloudSaveCatalog,
  cloudSaveDailySheet,
  cloudSaveProfile,
  cloudSaveReceipt,
  loadLocalDatabase,
  saveLocalDatabase,
} from './lib/storage';
import {
  CatalogItem,
  DailyItemEntry,
  DailySheet,
  DateIndexSummary,
  FilterTag,
  formatShortDate,
  getTodayDateKey,
  ItemCategory,
  LocalDatabaseSnapshot,
  ReceiptRecord,
  shiftDateKey,
  WorkspaceProfile,
} from './types/inventory';
import { AuthUser, PHARMACIES, PHARMACY_MAP, PharmacyId } from './types/pharmacies';

type NavTab = 'dashboard' | 'sheet' | 'import' | 'receipts' | 'settings';

export default function App() {
  return (
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  );
}

function AuthGate() {
  const [statusLoading, setStatusLoading] = useState(true);
  const [authMode, setAuthMode] = useState<'server' | 'browser'>('server');
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  // Session token & user kept strictly in JS memory (never localStorage/sessionStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [adminSelectedPharmacyId, setAdminSelectedPharmacyId] =
    useState<PharmacyId>('er_pharmacy');

  const fetchAuthStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/auth/status', { cache: 'no-store' });
      const contentType = resp.headers.get('content-type') || '';
      const isStaticHostFallback =
        resp.status === 404 ||
        resp.status === 405 ||
        (resp.ok && contentType.includes('text/html'));
      if (isStaticHostFallback) {
        setAuthMode('browser');
        setServerError(null);
        setAdminConfigured(isBrowserAdminConfigured());
        return;
      }
      if (!resp.ok || !contentType.includes('application/json')) {
        setServerError(
          `Service temporarily unavailable (HTTP ${resp.status}). Please check your internet connection and retry.`
        );
        setAdminConfigured(true);
        return;
      }
      const data = await resp.json().catch(() => null);
      if (!data || typeof data.adminConfigured !== 'boolean') {
        setServerError('Service returned an unexpected response. Please retry.');
        setAdminConfigured(true);
        return;
      }
      setAuthMode('server');
      setServerError(null);
      setAdminConfigured(data.adminConfigured);
    } catch {
      setServerError(
        'No internet connection. Please connect once to sign in — once signed in, work saves temporarily offline and syncs automatically.'
      );
      setAdminConfigured(true);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAuthStatus();
  }, [fetchAuthStatus]);

  const handleAuthenticated = useCallback((token: string, user: AuthUser) => {
    setSessionToken(token);
    setAuthUser(user);
    setAdminConfigured(true);
    if (user.role === 'pharmacist' && user.pharmacyId) {
      setAdminSelectedPharmacyId(user.pharmacyId);
    }
  }, []);

  const handleAppLogout = useCallback(async () => {
    const token = sessionToken;
    const mode = authMode;
    setSessionToken(null);
    setAuthUser(null);
    if (token && mode === 'server') {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    await fetchAuthStatus();
  }, [sessionToken, authMode, fetchAuthStatus]);

  if (statusLoading) {
    return (
      <div className="min-h-screen bg-[#F6F8FA] flex items-center justify-center p-4">
        <p className="text-sm text-slate-600">Loading MedStock Ledger...</p>
      </div>
    );
  }

  if (!sessionToken || !authUser) {
    return (
      <LoginView
        authMode={authMode}
        adminConfigured={adminConfigured}
        serverError={serverError}
        onRetryServer={fetchAuthStatus}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const activePharmacyId: PharmacyId =
    authUser.role === 'admin'
      ? adminSelectedPharmacyId
      : (authUser.pharmacyId ?? 'er_pharmacy');

  return (
    <InventoryWorkspace
      key={`${authUser.id}:${activePharmacyId}`}
      authMode={authMode}
      pharmacyId={activePharmacyId}
      authUser={authUser}
      sessionToken={sessionToken}
      onSwitchPharmacy={
        authUser.role === 'admin' ? setAdminSelectedPharmacyId : undefined
      }
      onLogoutApp={handleAppLogout}
    />
  );
}

interface InventoryWorkspaceProps {
  authMode: 'server' | 'browser';
  pharmacyId: PharmacyId;
  authUser: AuthUser;
  sessionToken: string;
  onSwitchPharmacy?: (next: PharmacyId) => void;
  onLogoutApp: () => void;
}

function InventoryWorkspace({
  authMode,
  pharmacyId,
  authUser,
  sessionToken,
  onSwitchPharmacy,
  onLogoutApp,
}: InventoryWorkspaceProps) {
  const initialDb = useMemo(() => loadLocalDatabase(pharmacyId), [pharmacyId]);

  const [profile, setProfile] = useState<WorkspaceProfile>(initialDb.profile);
  const [catalog, setCatalog] = useState<CatalogItem[]>(initialDb.catalog);
  const [catalogVersion, setCatalogVersion] = useState<number>(initialDb.catalogVersion || 1);
  const [sheets, setSheets] = useState<Record<string, DailySheet>>(initialDb.sheets);
  const [receipts, setReceipts] = useState<ReceiptRecord[]>(initialDb.receipts);
  const [cloudDateIndex, setCloudDateIndex] = useState<Record<string, DateIndexSummary>>({});
  const [serverHydrated, setServerHydrated] = useState(false);
  const serverDirtyRef = useRef(false);
  const serverSaveTimerRef = useRef<number | null>(null);

  // Always start on the device's current local date (previous closing stock carries forward automatically)
  const [todayKey, setTodayKey] = useState<string>(() => getTodayDateKey());
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayDateKey());
  const lastAutoTodayRef = useRef<string>(getTodayDateKey());

  useEffect(() => {
    const syncToday = () => {
      const latest = getTodayDateKey();
      if (latest !== lastAutoTodayRef.current) {
        const prevToday = lastAutoTodayRef.current;
        lastAutoTodayRef.current = latest;
        setTodayKey(latest);
        // If user was parked on the previous day, automatically roll forward to the new today
        setSelectedDate((curr) => (curr === prevToday ? latest : curr));
      }
    };
    const interval = window.setInterval(syncToday, 60_000);
    window.addEventListener('focus', syncToday);
    document.addEventListener('visibilitychange', syncToday);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', syncToday);
      document.removeEventListener('visibilitychange', syncToday);
    };
  }, []);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [importInitialMode, setImportInitialMode] = useState<ImportMode>('stock_listing');
  const [importInitialModeToken, setImportInitialModeToken] = useState(0);
  const [sheetInitialFilter, setSheetInitialFilter] = useState<string>('all');
  const [sheetHideZeroRows, setSheetHideZeroRows] = useState<boolean>(false);
  const [printRequestToken, setPrintRequestToken] = useState<number>(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  const pendingCloudSheetRef = useRef<DailySheet | null>(null);
  const pendingCloudMetaRef = useRef(false);
  const isFlushingCloudRef = useRef(false);
  const cloudDebounceRef = useRef<number | null>(null);
  const sheetsRef = useRef<Record<string, DailySheet>>(sheets);
  useEffect(() => {
    sheetsRef.current = sheets;
  }, [sheets]);

  const latestSnapshotRef = useRef<LocalDatabaseSnapshot>({
    version: CATALOG_BASELINE_VERSION,
    profile,
    catalog,
    catalogVersion,
    sheets,
    receipts,
  });
  useEffect(() => {
    latestSnapshotRef.current = {
      version: CATALOG_BASELINE_VERSION,
      profile,
      catalog,
      catalogVersion,
      sheets,
      receipts,
    };
  }, [profile, catalog, catalogVersion, sheets, receipts]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 3200);
  }, []);

  // Test Firestore connectivity once at startup
  useEffect(() => {
    testConnection().catch(() => {});
  }, []);

  // Subscribe to Firebase Auth readiness
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      setUser(fbUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Hydrate isolated pharmacy data from server when workspace mounts (skip on static hosts)
  useEffect(() => {
    if (authMode === 'browser') {
      setServerHydrated(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(`/api/pharmacies/${encodeURIComponent(pharmacyId)}/data`, {
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
        if (resp.status === 401) {
          onLogoutApp();
          return;
        }
        if (resp.ok) {
          const payload = await resp.json().catch(() => ({}));
          const remote = payload?.data as LocalDatabaseSnapshot | null | undefined;
          if (!cancelled && remote && Array.isArray(remote.catalog) && remote.sheets) {
            const threshold =
              remote.profile?.defaultLowStockThreshold ??
              initialDb.profile.defaultLowStockThreshold;
            const reconciled = reconcileOpeningChain(remote.sheets, remote.catalog, threshold);
            setProfile(remote.profile);
            setCatalog(remote.catalog);
            setCatalogVersion(remote.catalogVersion || 1);
            setSheets(reconciled.sheets);
            setReceipts(Array.isArray(remote.receipts) ? remote.receipts : []);
            saveLocalDatabase(
              {
                version: remote.version || CATALOG_BASELINE_VERSION,
                profile: remote.profile,
                catalog: remote.catalog,
                catalogVersion: remote.catalogVersion || 1,
                sheets: reconciled.sheets,
                receipts: Array.isArray(remote.receipts) ? remote.receipts : [],
              },
              pharmacyId
            );
          }
        }
      } catch {
        // Offline / transient network error: keep namespaced local data active
      } finally {
        if (!cancelled) {
          setServerHydrated(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authMode, pharmacyId, sessionToken, onLogoutApp, initialDb.profile.defaultLowStockThreshold]);

  // Persist local database (strictly namespaced by pharmacyId) and sync back to local server
  const persistSnapshotToServer = useCallback(
    async (snapshot: LocalDatabaseSnapshot): Promise<boolean> => {
      if (authMode === 'browser') {
        return true;
      }
      try {
        const resp = await fetch(`/api/pharmacies/${encodeURIComponent(pharmacyId)}/data`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify(snapshot),
        });
        if (resp.status === 401) {
          onLogoutApp();
          return false;
        }
        return resp.ok;
      } catch {
        // Keep local copy safely saved; will retry on next edit or reconnect
        return false;
      }
    },
    [authMode, pharmacyId, sessionToken, onLogoutApp]
  );

  // Automatically flush any unsynced local changes to cloud when internet is connected
  const flushUnsyncedToCloud = useCallback(async () => {
    if (isFlushingCloudRef.current) return;
    isFlushingCloudRef.current = true;
    try {
      const snap = latestSnapshotRef.current;
      if (serverDirtyRef.current) {
        const ok = await persistSnapshotToServer(snap);
        if (ok) serverDirtyRef.current = false;
      }

      if (!user || !navigator.onLine) return;

      if (pendingCloudMetaRef.current) {
        try {
          await cloudSaveProfile(user.uid, snap.profile);
          await cloudSaveCatalog(user.uid, snap.catalog, snap.catalogVersion);
          pendingCloudMetaRef.current = false;
        } catch {
          return;
        }
      }

      const unsyncedSheets = Object.values(snap.sheets).filter((s) => !s.syncedToCloud);
      for (const sheet of unsyncedSheets) {
        if (!navigator.onLine || !auth.currentUser) return;
        try {
          await cloudSaveDailySheet(auth.currentUser.uid, sheet);
          setSheets((prev) =>
            prev[sheet.dateKey]
              ? { ...prev, [sheet.dateKey]: { ...prev[sheet.dateKey], syncedToCloud: true } }
              : prev
          );
        } catch {
          return;
        }
      }

      const unsyncedReceipts = snap.receipts.filter((r) => !r.syncedToCloud);
      for (const rcpt of unsyncedReceipts) {
        if (!navigator.onLine || !auth.currentUser) return;
        try {
          await cloudSaveReceipt(auth.currentUser.uid, rcpt);
          setReceipts((prev) =>
            prev.map((r) => (r.id === rcpt.id ? { ...r, syncedToCloud: true } : r))
          );
        } catch {
          return;
        }
      }
    } finally {
      isFlushingCloudRef.current = false;
    }
  }, [user, persistSnapshotToServer]);

  const firstRenderRef = useRef(true);
  useEffect(() => {
    const snapshot: LocalDatabaseSnapshot = {
      version: CATALOG_BASELINE_VERSION,
      profile,
      catalog,
      catalogVersion,
      sheets,
      receipts,
    };
    // Always save immediately to localhost browser storage (works 100% offline)
    saveLocalDatabase(snapshot, pharmacyId);

    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return;
    }
    if (!serverHydrated) {
      return;
    }
    serverDirtyRef.current = true;
    if (serverSaveTimerRef.current) {
      window.clearTimeout(serverSaveTimerRef.current);
    }
    serverSaveTimerRef.current = window.setTimeout(async () => {
      const ok = await persistSnapshotToServer(snapshot);
      if (ok) serverDirtyRef.current = false;
    }, 600);
    return () => {
      if (serverSaveTimerRef.current) {
        window.clearTimeout(serverSaveTimerRef.current);
      }
    };
  }, [profile, catalog, catalogVersion, sheets, receipts, pharmacyId, serverHydrated, persistSnapshotToServer]);

  // Auto-sync pending changes to cloud whenever internet connects or user signs in
  useEffect(() => {
    if (!serverHydrated || !isOnline || !user) return;
    const timer = window.setTimeout(() => {
      flushUnsyncedToCloud();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [serverHydrated, isOnline, user, flushUnsyncedToCloud]);

  // Combined date index (local sheets + cloud year-by-year index)
  const dateIndex = useMemo(() => {
    const merged: Record<string, DateIndexSummary> = { ...cloudDateIndex };
    for (const [dk, sheet] of Object.entries(sheets)) {
      merged[dk] = toDateIndexSummary(sheet);
    }
    return merged;
  }, [cloudDateIndex, sheets]);

  // Resolve most recent prior day with actual closing stock (skips missing or blank days like Sunday)
  const previousSheet = useMemo(
    () => findMostRecentPreviousSheet(selectedDate, sheets),
    [selectedDate, sheets]
  );

  const currentSheet: DailySheet = useMemo(() => {
    const existing = sheets[selectedDate];
    if (existing) {
      // Auto-shift last recorded closing stock into opening even if an existing sheet
      // was opened before Saturday's closing stock arrived or after a missing Sunday.
      if (previousSheet && existing.previousDateKey !== previousSheet.dateKey) {
        const { sheets: reconciled } = reconcileOpeningChain(
          { ...sheets, [selectedDate]: existing },
          catalog,
          profile.defaultLowStockThreshold
        );
        if (reconciled[selectedDate]) {
          return reconciled[selectedDate];
        }
      }
      return existing;
    }
    const carryEntries = buildCarryForwardEntries(previousSheet);
    return buildDailySheetSnapshot(
      selectedDate,
      catalog,
      carryEntries,
      profile.defaultLowStockThreshold,
      {
        openingSource: previousSheet ? 'carry_forward' : 'manual',
        previousDateKey: previousSheet?.dateKey ?? '',
        notes: '',
        syncedToCloud: false,
      }
    );
  }, [sheets, selectedDate, previousSheet, catalog, profile.defaultLowStockThreshold]);

  const computedRows = useMemo(
    () => computeSheetRows(catalog, currentSheet.entries, profile.defaultLowStockThreshold),
    [catalog, currentSheet.entries, profile.defaultLowStockThreshold]
  );

  // Pull a historical date on-demand from Firestore when signed in and missing locally
  const handleSelectDate = useCallback(
    async (dateKey: string) => {
      if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return;
      setSelectedDate(dateKey);
      if (authReady && user && !sheets[dateKey] && cloudDateIndex[dateKey]) {
        try {
          const remote = await cloudFetchDailySheetByDate(user.uid, dateKey);
          if (remote) {
            setSheets((prev) => {
              const merged = { ...prev, [dateKey]: remote };
              return reconcileOpeningChain(merged, catalog, profile.defaultLowStockThreshold).sheets;
            });
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to fetch historical date.', 'err');
        }
      }
    },
    [authReady, user, sheets, cloudDateIndex, catalog, profile.defaultLowStockThreshold, showToast]
  );

  const scheduleCloudSheetSave = useCallback(
    (sheet: DailySheet) => {
      if (!user) return;
      pendingCloudSheetRef.current = sheet;
      if (cloudDebounceRef.current) {
        window.clearTimeout(cloudDebounceRef.current);
      }
      cloudDebounceRef.current = window.setTimeout(async () => {
        const target = pendingCloudSheetRef.current;
        if (!target || !auth.currentUser) return;
        pendingCloudSheetRef.current = null;
        try {
          await cloudSaveDailySheet(auth.currentUser.uid, target);
          setSheets((prev) =>
            prev[target.dateKey]
              ? { ...prev, [target.dateKey]: { ...prev[target.dateKey], syncedToCloud: true } }
              : prev
          );
        } catch (err) {
          console.error('Background sync failed:', err);
        }
      }, 1200);
    },
    [user]
  );

  const commitSheet = useCallback(
    (nextSheet: DailySheet, immediateCloud = false) => {
      const merged = { ...sheetsRef.current, [nextSheet.dateKey]: nextSheet };
      const { sheets: cascadedSheets, changedSheets } = cascadeOpeningForward(
        merged,
        nextSheet.dateKey,
        catalog,
        profile.defaultLowStockThreshold
      );
      sheetsRef.current = cascadedSheets;
      setSheets(cascadedSheets);
      if (user) {
        if (immediateCloud) {
          cloudSaveDailySheet(user.uid, nextSheet)
            .then(() => {
              setSheets((prev) =>
                prev[nextSheet.dateKey]
                  ? { ...prev, [nextSheet.dateKey]: { ...prev[nextSheet.dateKey], syncedToCloud: true } }
                  : prev
              );
              changedSheets.forEach((cs) => {
                cloudSaveDailySheet(user.uid, cs).catch(() => {});
              });
            })
            .catch((err) => {
              showToast(err instanceof Error ? err.message : 'Cloud save failed.', 'err');
            });
        } else {
          scheduleCloudSheetSave(nextSheet);
          changedSheets.forEach((cs) => {
            cloudSaveDailySheet(user.uid, cs).catch(() => {});
          });
        }
      }
    },
    [user, catalog, profile.defaultLowStockThreshold, scheduleCloudSheetSave, showToast]
  );

  const handleUpdateCell = useCallback(
    (itemId: string, field: keyof DailyItemEntry | 'stock_in', value: number) => {
      const existingEntry = currentSheet.entries[itemId] ?? { o: 0, i: 0, c: 0, p: 0 };
      const nextEntry: DailyItemEntry =
        field === 'stock_in'
          ? { ...existingEntry, i: value, c: 0 }
          : { ...existingEntry, [field]: value };
      const nextEntries = {
        ...currentSheet.entries,
        [itemId]: nextEntry,
      };
      const updated = buildDailySheetSnapshot(
        selectedDate,
        catalog,
        nextEntries,
        profile.defaultLowStockThreshold,
        {
          openingSource: currentSheet.openingSource,
          previousDateKey: currentSheet.previousDateKey,
          notes: currentSheet.notes,
          syncedToCloud: false,
        }
      );
      commitSheet(updated, false);
    },
    [currentSheet, selectedDate, catalog, profile.defaultLowStockThreshold, commitSheet]
  );

  const handleUpdateNotes = useCallback(
    (notes: string) => {
      const updated = buildDailySheetSnapshot(
        selectedDate,
        catalog,
        currentSheet.entries,
        profile.defaultLowStockThreshold,
        {
          openingSource: currentSheet.openingSource,
          previousDateKey: currentSheet.previousDateKey,
          notes,
          syncedToCloud: false,
        }
      );
      commitSheet(updated, false);
    },
    [currentSheet, selectedDate, catalog, profile.defaultLowStockThreshold, commitSheet]
  );

  const handleAddCatalogItem = useCallback(
    (input: {
      name: string;
      category: ItemCategory;
      filterTag: FilterTag;
      unit: string;
      minThreshold: number;
    }) => {
      const prefix = input.category === 'Medicine' ? 'med' : 'srg';
      const newItem: CatalogItem = {
        id: `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        srNo: catalog.length + 1,
        name: input.name,
        category: input.category,
        filterTag: input.filterTag,
        unit: input.unit,
        minThreshold: input.minThreshold,
        active: true,
      };
      const nextCatalog = sortCatalogAlphabeticallyAndReindex([...catalog, newItem]);
      const nextVersion = catalogVersion + 1;
      setCatalog(nextCatalog);
      setCatalogVersion(nextVersion);
      if (user && isOnline) {
        cloudSaveCatalog(user.uid, nextCatalog, nextVersion).catch(() => {
          pendingCloudMetaRef.current = true;
        });
      } else {
        pendingCloudMetaRef.current = true;
      }
      showToast(`Added "${input.name}" alphabetically under ${input.category}.`);
    },
    [catalog, catalogVersion, user, isOnline, showToast]
  );

  const handleUpdateCatalogItem = useCallback(
    (updatedItem: CatalogItem) => {
      const nextCatalog = catalog.map((c) => (c.id === updatedItem.id ? updatedItem : c));
      const nextVersion = catalogVersion + 1;
      setCatalog(nextCatalog);
      setCatalogVersion(nextVersion);
      if (user && isOnline) {
        cloudSaveCatalog(user.uid, nextCatalog, nextVersion).catch(() => {
          pendingCloudMetaRef.current = true;
        });
      } else {
        pendingCloudMetaRef.current = true;
      }
    },
    [catalog, catalogVersion, user, isOnline]
  );

  const handleUpdateProfile = useCallback(
    (nextProfile: WorkspaceProfile) => {
      setProfile(nextProfile);
      if (user && isOnline) {
        cloudSaveProfile(user.uid, nextProfile).catch(() => {
          pendingCloudMetaRef.current = true;
        });
      } else {
        pendingCloudMetaRef.current = true;
      }
      showToast('Settings saved.');
    },
    [user, isOnline, showToast]
  );

  const handleApplyImport = useCallback(
    (payload: {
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
    }) => {
      let workingCatalog = catalog;
      const mergedItems: Record<string, number> = { ...payload.itemsById };

      if (payload.newCatalogItems.length > 0) {
        const created: CatalogItem[] = [];
        const baseTs = Date.now();
        payload.newCatalogItems.forEach((nc, idx) => {
          const id = `${nc.category === 'Medicine' ? 'med' : 'srg'}_${baseTs}_${idx}`;
          const resolvedTag: FilterTag =
            payload.mode === 'count_note' ? 'LP Item' : nc.filterTag || '';
          created.push({
            id,
            srNo: workingCatalog.length + idx + 1,
            name: nc.rawName.trim(),
            category: nc.category,
            filterTag: resolvedTag,
            unit: 'Nos',
            minThreshold: profile.defaultLowStockThreshold,
            active: true,
          });
          mergedItems[id] = nc.qty;
        });
        workingCatalog = sortCatalogAlphabeticallyAndReindex([...workingCatalog, ...created]);
        const nextVersion = catalogVersion + 1;
        setCatalog(workingCatalog);
        setCatalogVersion(nextVersion);
        if (user && isOnline) {
          cloudSaveCatalog(user.uid, workingCatalog, nextVersion).catch(() => {
            pendingCloudMetaRef.current = true;
          });
        } else {
          pendingCloudMetaRef.current = true;
        }
      }

      const nextEntries: Record<string, DailyItemEntry> = { ...currentSheet.entries };
      const field: keyof DailyItemEntry =
        payload.mode === 'stock_listing' ? 'p' : payload.mode === 'ipd_indent' ? 'i' : 'c';

      let totalQty = 0;
      for (const [itemId, qty] of Object.entries(mergedItems)) {
        const cur = nextEntries[itemId] ?? { o: 0, i: 0, c: 0, p: 0 };
        const updatedVal =
          payload.applyStrategy === 'add'
            ? Math.round((cur[field] + qty) * 100) / 100
            : Math.round(qty * 100) / 100;
        nextEntries[itemId] = { ...cur, [field]: updatedVal };
        totalQty += qty;
      }

      const updatedSheet = buildDailySheetSnapshot(
        selectedDate,
        workingCatalog,
        nextEntries,
        profile.defaultLowStockThreshold,
        {
          openingSource: currentSheet.openingSource,
          previousDateKey: currentSheet.previousDateKey,
          notes: currentSheet.notes,
          syncedToCloud: false,
        }
      );
      commitSheet(updatedSheet, true);

      const receipt: ReceiptRecord = {
        id: `rcpt_${selectedDate.replace(/-/g, '')}_${Date.now()}`,
        dateKey: selectedDate,
        year: Number(selectedDate.slice(0, 4)),
        type: payload.mode,
        title: payload.title,
        referenceNo: payload.referenceNo,
        sourceFileName: payload.sourceFileName,
        notes: payload.notes,
        itemCount: Object.keys(mergedItems).length,
        totalQty: Math.round(totalQty * 100) / 100,
        items: mergedItems,
        createdAtIso: new Date().toISOString(),
        syncedToCloud: false,
      };
      setReceipts((prev) => [receipt, ...prev]);

      if (user && isOnline) {
        cloudSaveReceipt(user.uid, receipt)
          .then(() => {
            setReceipts((prev) =>
              prev.map((r) => (r.id === receipt.id ? { ...r, syncedToCloud: true } : r))
            );
          })
          .catch(() => {});
      }

      showToast(`Imported ${receipt.itemCount} items into ${formatShortDate(selectedDate)}.`);
    },
    [catalog, catalogVersion, currentSheet, selectedDate, profile.defaultLowStockThreshold, commitSheet, user, isOnline, showToast]
  );

  const handleDeleteReceipt = useCallback(
    (receiptId: string) => {
      setReceipts((prev) => prev.filter((r) => r.id !== receiptId));
      if (user) {
        cloudDeleteReceipt(user.uid, receiptId).catch(() => {});
      }
      showToast('Receipt removed.');
    },
    [user, showToast]
  );

  const handlePullFromCloud = useCallback(async () => {
    if (!user) return;
    try {
      const remote = await cloudFetchAllUserData(user.uid);
      const activeCatalog =
        remote.catalog && remote.catalog.length > 0 ? remote.catalog : catalog;
      const activeThreshold =
        remote.profile?.defaultLowStockThreshold ?? profile.defaultLowStockThreshold;
      if (remote.profile) setProfile(remote.profile);
      if (remote.catalog && remote.catalog.length > 0) {
        setCatalog(remote.catalog);
        setCatalogVersion(remote.catalogVersion);
      }
      setCloudDateIndex(remote.dateIndex);
      if (Object.keys(remote.recentSheets).length > 0) {
        setSheets((prev) => {
          const merged = { ...prev, ...remote.recentSheets };
          return reconcileOpeningChain(merged, activeCatalog, activeThreshold).sheets;
        });
      }
      if (remote.receipts.length > 0) {
        setReceipts((prev) => {
          const map = new Map<string, ReceiptRecord>();
          prev.forEach((r) => map.set(r.id, r));
          remote.receipts.forEach((r) => map.set(r.id, r));
          return Array.from(map.values()).sort(
            (a, b) => b.dateKey.localeCompare(a.dateKey) || b.createdAtIso.localeCompare(a.createdAtIso)
          );
        });
      }
      showToast('Synced latest data from cloud.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to pull cloud data.', 'err');
    }
  }, [user, catalog, profile.defaultLowStockThreshold, showToast]);

  const handleSyncAllToCloud = useCallback(async () => {
    if (!user) return;
    try {
      await cloudSaveProfile(user.uid, profile);
      await cloudSaveCatalog(user.uid, catalog, catalogVersion);
      const localSheets = Object.values(sheets);
      for (const s of localSheets) {
        await cloudSaveDailySheet(user.uid, s);
      }
      for (const r of receipts) {
        await cloudSaveReceipt(user.uid, r);
      }
      pendingCloudMetaRef.current = false;
      setSheets((prev) => {
        const next: Record<string, DailySheet> = {};
        for (const [k, v] of Object.entries(prev)) {
          next[k] = { ...v, syncedToCloud: true };
        }
        return next;
      });
      setReceipts((prev) => prev.map((r) => ({ ...r, syncedToCloud: true })));
      showToast(`Uploaded ${localSheets.length} daily sheet(s) & ${receipts.length} receipt(s) to cloud.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cloud upload failed.', 'err');
    }
  }, [user, profile, catalog, catalogVersion, sheets, receipts, showToast]);

  const handleSignIn = useCallback(async () => {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (result.user) {
        showToast(`Signed in as ${result.user.email}.`);
        // Automatically check for existing cloud data without overwriting local data blindly
        const remote = await cloudFetchAllUserData(result.user.uid);
        setCloudDateIndex(remote.dateIndex);
        if (remote.profile) setProfile(remote.profile);
        if (remote.catalog && remote.catalog.length > 0) {
          setCatalog(remote.catalog);
          setCatalogVersion(remote.catalogVersion);
        }
        if (Object.keys(remote.recentSheets).length > 0) {
          const activeCatalog =
            remote.catalog && remote.catalog.length > 0 ? remote.catalog : catalog;
          const activeThreshold =
            remote.profile?.defaultLowStockThreshold ?? profile.defaultLowStockThreshold;
          setSheets((prev) => {
            const merged = { ...prev, ...remote.recentSheets };
            return reconcileOpeningChain(merged, activeCatalog, activeThreshold).sheets;
          });
        }
        if (remote.receipts.length > 0) {
          setReceipts((prev) => {
            const map = new Map<string, ReceiptRecord>();
            prev.forEach((r) => map.set(r.id, r));
            remote.receipts.forEach((r) => map.set(r.id, r));
            return Array.from(map.values()).sort(
              (a, b) => b.dateKey.localeCompare(a.dateKey) || b.createdAtIso.localeCompare(a.createdAtIso)
            );
          });
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Google sign-in was cancelled.', 'err');
    }
  }, [catalog, profile.defaultLowStockThreshold, showToast]);

  const handleSignOut = useCallback(async () => {
    await signOut(auth);
    setCloudDateIndex({});
    showToast('Signed out. Local data remains saved.');
  }, [showToast]);

  const handleExportBackup = useCallback(() => {
    const snapshot: LocalDatabaseSnapshot = {
      version: CATALOG_BASELINE_VERSION,
      profile,
      catalog,
      catalogVersion,
      sheets,
      receipts,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MedStock_Ledger_${pharmacyId}_${selectedDate}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Downloaded full multi-year JSON backup.');
  }, [profile, catalog, catalogVersion, sheets, receipts, pharmacyId, selectedDate, showToast]);

  const handleImportBackup = useCallback((snapshot: LocalDatabaseSnapshot) => {
    const reconciled = reconcileOpeningChain(
      snapshot.sheets,
      snapshot.catalog,
      snapshot.profile?.defaultLowStockThreshold ?? 15
    );
    setProfile(snapshot.profile);
    setCatalog(snapshot.catalog);
    setCatalogVersion(snapshot.catalogVersion || 1);
    setSheets(reconciled.sheets);
    setReceipts(snapshot.receipts || []);
  }, []);

  const handleLoadManualBaseline = useCallback(() => {
    const nextCatalog = structuredClone(DEFAULT_CATALOG);
    const nextVersion = catalogVersion + 1;
    const sheet17 = buildDailySheetSnapshot(
      '2026-12-17',
      nextCatalog,
      getSampleSeedEntriesFor2026_12_17(),
      profile.defaultLowStockThreshold,
      {
        openingSource: 'manual',
        notes: 'Baseline opening snapshot matching 18 Dec 2026 manual Excel sheet.',
        syncedToCloud: false,
      }
    );
    const sheet18 = buildDailySheetSnapshot(
      '2026-12-18',
      nextCatalog,
      getSampleSeedEntriesFor2026_12_18(),
      profile.defaultLowStockThreshold,
      {
        openingSource: 'previous_day',
        previousDateKey: '2026-12-17',
        notes: 'Matched to manual Emergency Expense Detailed Sheet (348 items, 18-Dec-2026).',
        syncedToCloud: false,
      }
    );
    setCatalog(nextCatalog);
    setCatalogVersion(nextVersion);
    setSheets((prev) => ({
      ...prev,
      '2026-12-17': sheet17,
      '2026-12-18': sheet18,
    }));
    setReceipts((prev) => {
      const others = prev.filter(
        (r) => r.id !== 'rcpt_20261218_ipd_indent' && r.id !== 'rcpt_20261218_lp_countnote'
      );
      return [...getSampleReceiptsFor2026_12_18(), ...others];
    });
    setSelectedDate('2026-12-18');
    setActiveTab('sheet');
    if (user) {
      cloudSaveCatalog(user.uid, nextCatalog, nextVersion).catch(() => {});
      cloudSaveDailySheet(user.uid, sheet17).catch(() => {});
      cloudSaveDailySheet(user.uid, sheet18).catch(() => {});
    }
    showToast('Loaded 348-item manual baseline for 18 Dec 2026.');
  }, [catalogVersion, profile.defaultLowStockThreshold, user, showToast]);

  const receiptsForDate = useMemo(
    () => receipts.filter((r) => r.dateKey === selectedDate),
    [receipts, selectedDate]
  );

  const missingUploads = useMemo(
    () => getMissingUploads(currentSheet, receiptsForDate),
    [currentSheet, receiptsForDate]
  );

  const guardSheetComplete = useCallback(() => {
    if (missingUploads.length > 0) {
      showToast(
        `Cannot create sheet. Missing upload: ${missingUploads.map((m) => m.label).join(', ')}.`,
        'err'
      );
      return false;
    }
    return true;
  }, [missingUploads, showToast]);

  const navItems: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'import', label: 'Import Steps', icon: Upload },
    { id: 'sheet', label: 'Daily Sheet', icon: FileSpreadsheet },
    { id: 'receipts', label: 'Receipts', icon: ReceiptText },
    { id: 'settings', label: 'Catalog & Sync', icon: Settings },
  ];

  const activeTitle =
    activeTab === 'dashboard'
      ? 'Dashboard'
      : activeTab === 'sheet'
        ? 'Daily Sheet'
        : activeTab === 'import'
          ? 'Daily Update Steps'
          : activeTab === 'receipts'
            ? 'Receipt Archive'
            : 'Catalog & Sync';

  return (
    <div className="print-reset-shell min-h-screen flex bg-[#F6F8FA] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden lg:flex lg:flex-col w-60 shrink-0 bg-white border-r border-slate-200 sticky top-0 h-screen">
        <div className="px-5 py-3.5 border-b border-slate-200 space-y-2">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap block">
            MedStock Ledger
          </span>
          {onSwitchPharmacy ? (
            <select
              value={pharmacyId}
              onChange={(e) => onSwitchPharmacy(e.target.value as PharmacyId)}
              className="w-full px-2.5 py-1.5 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-lg focus:outline-none"
              aria-label="Switch pharmacy view"
            >
              {PHARMACIES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded-lg px-2.5 py-1.5">
              <Building2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{PHARMACY_MAP[pharmacyId].name}</span>
            </div>
          )}
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map(({ id, label, icon: Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-teal-50 text-teal-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {label}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="text-[11px] text-slate-600 space-y-0.5">
            <p className="font-semibold text-slate-900 truncate">{authUser.displayName}</p>
            <p className="text-slate-500 font-mono tabular-nums">
              {Object.keys(dateIndex).length} days · {receipts.length} receipts
            </p>
          </div>
          {authReady && !user ? (
            <button
              type="button"
              onClick={handleSignIn}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap"
            >
              <Cloud className="w-3.5 h-3.5" />
              Connect Cloud Sync
            </button>
          ) : user ? (
            <div className="text-[11px] text-slate-600 truncate" title={user.email || ''}>
              Cloud: {user.email}
            </div>
          ) : null}
          <PWAInstallButton />
          <button
            type="button"
            onClick={onLogoutApp}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile / Tablet Drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="px-4 py-3 border-b border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-display text-base font-bold text-slate-900">MedStock Ledger</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 text-slate-500"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              {onSwitchPharmacy ? (
                <select
                  value={pharmacyId}
                  onChange={(e) => {
                    onSwitchPharmacy(e.target.value as PharmacyId);
                    setMobileMenuOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-lg"
                >
                  {PHARMACIES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded-lg px-2.5 py-1.5 truncate">
                  {PHARMACY_MAP[pharmacyId].name}
                </div>
              )}
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setActiveTab(id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium ${
                    activeTab === id ? 'bg-teal-50 text-teal-800' : 'text-slate-700'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {label}
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2">
              <p className="text-xs font-medium text-slate-900 truncate">{authUser.displayName}</p>
              <PWAInstallButton />
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onLogoutApp();
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
          <div
            className="flex-1 bg-slate-900/30"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="print-reset-shell flex-1 min-w-0 flex flex-col">
        {/* Top Bar (Responsive Date Navigator + Primary Save Action) */}
        <header className="no-print h-14 sm:h-16 bg-white border-b border-slate-200 px-2.5 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded-lg shrink-0"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-semibold text-slate-900 whitespace-nowrap truncate">
                {activeTitle}
              </h1>
              <p className="text-[11px] text-teal-700 font-medium truncate leading-tight lg:hidden">
                {PHARMACY_MAP[pharmacyId].name}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Multi-Year Date Fetch Navigator */}
            <div className="flex items-center bg-slate-100 rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => handleSelectDate(shiftDateKey(selectedDate, -1))}
                className="p-1 sm:p-1.5 text-slate-600 hover:text-slate-900 hover:bg-white rounded-md transition-colors"
                title="Previous day"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <label className="relative flex items-center px-1 sm:px-2 cursor-pointer">
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => handleSelectDate(e.target.value)}
                  className="bg-transparent text-[11px] sm:text-xs font-mono font-medium text-slate-900 focus:outline-none cursor-pointer w-[112px] sm:w-auto"
                  aria-label="Select inventory date"
                />
              </label>
              <button
                type="button"
                onClick={() => handleSelectDate(shiftDateKey(selectedDate, 1))}
                className="p-1 sm:p-1.5 text-slate-600 hover:text-slate-900 hover:bg-white rounded-md transition-colors"
                title="Next day"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            {selectedDate !== todayKey && (
              <button
                type="button"
                onClick={() => handleSelectDate(todayKey)}
                className="px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                title={`Jump to today (${formatShortDate(todayKey)})`}
              >
                Today
              </button>
            )}
          </div>
        </header>

        {/* Workspace Viewport */}
        <main className="print-reset-shell flex-1 p-3 sm:p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'dashboard' && (
            <DashboardView
              selectedDate={selectedDate}
              currentSheet={currentSheet}
              rows={computedRows}
              dateIndex={dateIndex}
              onSelectDate={(dk) => handleSelectDate(dk)}
              onGoToSheet={(f) => {
                setSheetInitialFilter(f || 'all');
                setActiveTab('sheet');
              }}
              onGoToImport={(m) => {
                setImportInitialMode(m || 'stock_listing');
                setImportInitialModeToken((t) => t + 1);
                setActiveTab('import');
              }}
            />
          )}

          {activeTab === 'sheet' && (
            <DailySheetView
              sheet={currentSheet}
              rows={computedRows}
              profile={profile}
              initialFilter={sheetInitialFilter}
              initialHideZeroRows={sheetHideZeroRows}
              printRequestToken={printRequestToken}
              missingUploads={missingUploads}
              onGoToUpload={(m) => {
                setImportInitialMode(m);
                setImportInitialModeToken((t) => t + 1);
                setActiveTab('import');
              }}
              onUpdateCell={handleUpdateCell}
              onUpdateNotes={handleUpdateNotes}
              onAddCatalogItem={handleAddCatalogItem}
              onExportExcel={(hideZero, presentOnly) => {
                if (presentOnly) {
                  if (missingUploads.some((m) => m.mode === 'stock_listing')) {
                    showToast('Upload Stock Listing before exporting Present Stock List.', 'err');
                    return;
                  }
                  exportPresentStockToExcel(currentSheet, computedRows, profile, hideZero);
                  return;
                }
                if (!guardSheetComplete()) return;
                exportDailySheetToExcel(currentSheet, computedRows, receiptsForDate, profile, hideZero);
              }}
              onExportPdf={(hideZero, presentOnly) => {
                if (presentOnly) {
                  if (missingUploads.some((m) => m.mode === 'stock_listing')) {
                    showToast('Upload Stock Listing before exporting Present Stock List.', 'err');
                    return;
                  }
                  exportPresentStockToPdf(currentSheet, computedRows, profile, hideZero);
                  return;
                }
                if (!guardSheetComplete()) return;
                exportDailySheetToPdf(currentSheet, computedRows, profile, hideZero);
              }}
              onPrintA4={(presentOnly) => {
                if (presentOnly) {
                  if (missingUploads.some((m) => m.mode === 'stock_listing')) {
                    showToast('Upload Stock Listing before printing Present Stock List.', 'err');
                    return;
                  }
                  window.print();
                  return;
                }
                if (!guardSheetComplete()) return;
                window.print();
              }}
            />
          )}

          {activeTab === 'import' && (
            <ImportView
              selectedDate={selectedDate}
              catalog={catalog}
              currentSheet={currentSheet}
              receiptsForDate={receiptsForDate}
              initialMode={importInitialMode}
              initialModeToken={importInitialModeToken}
              onApplyImport={handleApplyImport}
              onOpenDailySheet={(options) => {
                if (!guardSheetComplete()) return;
                if (typeof options?.hideZeroRows === 'boolean') {
                  setSheetHideZeroRows(options.hideZeroRows);
                }
                setSheetInitialFilter('all');
                if (options?.autoPrint) {
                  setPrintRequestToken((t) => t + 1);
                }
                setActiveTab('sheet');
              }}
              onExportExcel={(hideZero) => {
                if (!guardSheetComplete()) return;
                exportDailySheetToExcel(currentSheet, computedRows, receiptsForDate, profile, hideZero);
              }}
              onExportPdf={(hideZero) => {
                if (!guardSheetComplete()) return;
                exportDailySheetToPdf(currentSheet, computedRows, profile, hideZero);
              }}
            />
          )}

          {activeTab === 'receipts' && (
            <ReceiptsView
              selectedDate={selectedDate}
              receipts={receipts}
              catalog={catalog}
              profile={profile}
              onSelectDate={(dk) => {
                handleSelectDate(dk);
                setActiveTab('sheet');
              }}
              onDeleteReceipt={handleDeleteReceipt}
            />
          )}

          {activeTab === 'settings' && (
            <CatalogSettingsView
              profile={profile}
              catalog={catalog}
              isSignedIn={Boolean(user)}
              userEmail={user?.email ?? null}
              totalSavedDates={Object.keys(dateIndex).length}
              totalReceipts={receipts.length}
              onUpdateProfile={handleUpdateProfile}
              onUpdateCatalogItem={handleUpdateCatalogItem}
              onAddCatalogItem={handleAddCatalogItem}
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
              onSyncAllToCloud={handleSyncAllToCloud}
              onPullFromCloud={handlePullFromCloud}
              onExportBackup={handleExportBackup}
              onImportBackup={handleImportBackup}
              onLoadManualBaseline={handleLoadManualBaseline}
              authRole={authUser.role}
              authMode={authMode}
              sessionToken={sessionToken}
              onNotify={showToast}
            />
          )}
        </main>
      </div>

      {/* Quiet Offline Banner (only appears when internet disconnects) */}
      {!isOnline && (
        <div
          role="status"
          className="no-print fixed bottom-5 left-5 z-50 inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium bg-amber-700 text-white shadow-lg border border-amber-800 max-w-[90vw]"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>Offline — changes saved temporarily in browser; will auto-sync when online.</span>
        </div>
      )}

      {/* Transient Toast Notice */}
      {toast && (
        <div
          className={`no-print fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-lg text-xs font-medium shadow-lg border ${
            toast.tone === 'err'
              ? 'bg-red-700 text-white border-red-800'
              : 'bg-slate-900 text-white border-slate-800'
          }`}
          role="status"
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
