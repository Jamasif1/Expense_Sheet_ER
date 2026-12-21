import React, { useMemo, useRef, useState } from 'react';
import { Cloud, Download, Plus, Search, Upload } from 'lucide-react';
import {
  CatalogItem,
  FilterTag,
  ItemCategory,
  LocalDatabaseSnapshot,
  WorkspaceProfile,
} from '../types/inventory';
import { AuthRole } from '../types/pharmacies';
import { PharmacyUsersPanel } from './PharmacyUsersPanel';

interface CatalogSettingsViewProps {
  profile: WorkspaceProfile;
  catalog: CatalogItem[];
  isSignedIn: boolean;
  userEmail: string | null;
  totalSavedDates: number;
  totalReceipts: number;
  onUpdateProfile: (profile: WorkspaceProfile) => void;
  onUpdateCatalogItem: (item: CatalogItem) => void;
  onAddCatalogItem: (item: {
    name: string;
    category: ItemCategory;
    filterTag: FilterTag;
    unit: string;
    minThreshold: number;
  }) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onSyncAllToCloud: () => void;
  onPullFromCloud: () => void;
  onExportBackup: () => void;
  onImportBackup: (snapshot: LocalDatabaseSnapshot) => void;
  onLoadManualBaseline: () => void;
  authRole?: AuthRole;
  authMode?: 'server' | 'browser';
  sessionToken?: string | null;
  onNotify?: (text: string, tone?: 'ok' | 'err') => void;
}

export const CatalogSettingsView: React.FC<CatalogSettingsViewProps> = ({
  profile,
  catalog,
  isSignedIn,
  userEmail,
  totalSavedDates,
  totalReceipts,
  onUpdateProfile,
  onUpdateCatalogItem,
  onAddCatalogItem,
  onSignIn,
  onSignOut,
  onSyncAllToCloud,
  onPullFromCloud,
  onExportBackup,
  onImportBackup,
  onLoadManualBaseline,
  authRole,
  authMode = 'server',
  sessionToken,
  onNotify,
}) => {
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ItemCategory>('all');
  const [draftProfile, setDraftProfile] = useState<WorkspaceProfile>(profile);
  React.useEffect(() => {
    setDraftProfile(profile);
  }, [profile]);
  const [savedNotice, setSavedNotice] = useState('');
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<ItemCategory>('Medicine');
  const [newFilterTag, setNewFilterTag] = useState<FilterTag>('');
  const [newUnit, setNewUnit] = useState('Nos');
  const [newThreshold, setNewThreshold] = useState(15);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog
      .filter((item) => {
        if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
        if (q && !item.name.toLowerCase().includes(q) && !String(item.srNo).includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.category !== b.category) return a.category === 'Medicine' ? -1 : 1;
        if (a.srNo !== b.srNo) return a.srNo - b.srNo;
        return a.name.localeCompare(b.name);
      });
  }, [catalog, search, categoryFilter]);

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateProfile({
      ...draftProfile,
      updatedAtIso: new Date().toISOString(),
    });
    setSavedNotice('Print header & threshold settings saved.');
    setTimeout(() => setSavedNotice(''), 3000);
  };

  const handleAddItem = (e: React.FormEvent) => {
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
  };

  const handleBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as LocalDatabaseSnapshot;
      if (parsed && Array.isArray(parsed.catalog) && typeof parsed.sheets === 'object') {
        onImportBackup(parsed);
        setSavedNotice('Backup restored successfully.');
        setTimeout(() => setSavedNotice(''), 3500);
      } else {
        setSavedNotice('Invalid backup file format.');
      }
    } catch {
      setSavedNotice('Failed to read backup file.');
    } finally {
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {authRole === 'admin' && sessionToken && (
        <PharmacyUsersPanel
          authMode={authMode}
          sessionToken={sessionToken}
          onNotify={(text, tone) => onNotify?.(text, tone)}
        />
      )}

      {/* Cloud Sync & Multi-Year Backup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4 min-w-0">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Cloud Sync &amp; Local Storage</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                All daily sheets save instantly to local storage and sync across devices when signed in.
              </p>
            </div>
            <Cloud className={`w-5 h-5 shrink-0 ${isSignedIn ? 'text-teal-700' : 'text-slate-400'}`} />
          </div>

          <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
            <p className="font-mono tabular-nums">
              {totalSavedDates} saved date{totalSavedDates === 1 ? '' : 's'} · {totalReceipts} receipt
              {totalReceipts === 1 ? '' : 's'} · {catalog.length} catalog items
            </p>
            <p>
              Account: <span className="font-medium text-slate-900">{isSignedIn ? userEmail : 'Local only (not signed in)'}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isSignedIn ? (
              <button
                type="button"
                onClick={onSignIn}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
              >
                Sign in with Google for Cloud Sync
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onSyncAllToCloud}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
                >
                  Push Local to Cloud
                </button>
                <button
                  type="button"
                  onClick={onPullFromCloud}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
                >
                  Pull from Cloud
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                >
                  Sign Out
                </button>
              </>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export Full JSON Backup
            </button>
            <input
              ref={backupInputRef}
              type="file"
              accept=".json"
              onChange={handleBackupFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Restore Backup
            </button>
            <button
              type="button"
              onClick={onLoadManualBaseline}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg whitespace-nowrap"
            >
              Reset 18-Dec Baseline (348 items)
            </button>
          </div>
        </div>

        {/* Facility Print Header Settings */}
        <form onSubmit={handleSaveProfile} className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3 min-w-0">
          <h2 className="text-base font-semibold text-slate-900">A4 Print &amp; PDF Header Settings</h2>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Facility / Hospital Name</label>
            <input
              type="text"
              value={draftProfile.facilityName}
              onChange={(e) => setDraftProfile({ ...draftProfile, facilityName: e.target.value })}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Prepared By</label>
              <input
                type="text"
                value={draftProfile.preparedBy}
                onChange={(e) => setDraftProfile({ ...draftProfile, preparedBy: e.target.value })}
                placeholder="Name / Designation"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Checked By</label>
              <input
                type="text"
                value={draftProfile.checkedBy}
                onChange={(e) => setDraftProfile({ ...draftProfile, checkedBy: e.target.value })}
                placeholder="Pharmacist / In-Charge"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>
          <div className="flex items-end justify-between gap-3 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Default Low-Stock Threshold</label>
              <input
                type="number"
                min={0}
                value={draftProfile.defaultLowStockThreshold}
                onChange={(e) =>
                  setDraftProfile({ ...draftProfile, defaultLowStockThreshold: Number(e.target.value) })
                }
                className="w-32 px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-slate-50"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
            >
              Save Settings
            </button>
          </div>
          {savedNotice && <p className="text-xs text-emerald-700 font-medium">{savedNotice}</p>}
        </form>
      </div>

      {/* Add Item Bar */}
      <form
        onSubmit={handleAddItem}
        className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3"
      >
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs font-medium text-slate-700 mb-1">Add New Master Item</label>
          <input
            type="text"
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Exact item / generic name"
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-teal-600"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as ItemCategory)}
            className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50"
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
            className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50"
          >
            <option value="">None</option>
            <option value="Antibiotic">Antibiotic</option>
            <option value="LP Item">LP Item</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Unit</label>
          <input
            type="text"
            value={newUnit}
            onChange={(e) => setNewUnit(e.target.value)}
            className="w-20 px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Min Alert</label>
          <input
            type="number"
            min={0}
            value={newThreshold}
            onChange={(e) => setNewThreshold(Number(e.target.value))}
            className="w-20 px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-slate-50"
          />
        </div>
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </form>

      {/* Master Catalog Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search master catalog..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto sheet-scroll">
            {(['all', 'Medicine', 'Surgical Disposable'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  categoryFilter === cat ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {cat === 'all' ? 'All Items' : cat === 'Medicine' ? 'Medicines' : 'Surgical'}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto max-h-[420px] sheet-scroll">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
              <tr>
                <th className="py-2.5 px-3 w-14 text-center">Sr No</th>
                <th className="py-2.5 px-3 min-w-[260px]">Name of Items</th>
                <th className="py-2.5 px-3 w-36">Category</th>
                <th className="py-2.5 px-3 w-28">Filter Tag</th>
                <th className="py-2.5 px-3 w-20">Unit</th>
                <th className="py-2.5 px-3 w-24 text-right">Min Alert</th>
                <th className="py-2.5 px-3 w-20 text-center">Active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredCatalog.map((item) => (
                <tr key={item.id} className={item.active ? 'hover:bg-slate-50' : 'bg-slate-50/70 opacity-60'}>
                  <td className="py-1.5 px-3 text-center font-mono tabular-nums text-slate-500">{item.srNo}</td>
                  <td className="py-1.5 px-3 font-medium text-slate-900">{item.name}</td>
                  <td className="py-1.5 px-3">
                    <select
                      value={item.category}
                      onChange={(e) =>
                        onUpdateCatalogItem({ ...item, category: e.target.value as ItemCategory })
                      }
                      className="px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                    >
                      <option value="Medicine">Medicine</option>
                      <option value="Surgical Disposable">Surgical Disposable</option>
                    </select>
                  </td>
                  <td className="py-1.5 px-3">
                    <select
                      value={item.filterTag}
                      onChange={(e) =>
                        onUpdateCatalogItem({ ...item, filterTag: e.target.value as FilterTag })
                      }
                      className="px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                    >
                      <option value="">None</option>
                      <option value="Antibiotic">Antibiotic</option>
                      <option value="LP Item">LP Item</option>
                    </select>
                  </td>
                  <td className="py-1.5 px-3">
                    <input
                      type="text"
                      value={item.unit}
                      onChange={(e) => onUpdateCatalogItem({ ...item, unit: e.target.value })}
                      className="w-16 px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                    />
                  </td>
                  <td className="py-1.5 px-3 text-right">
                    <input
                      type="number"
                      min={0}
                      value={item.minThreshold}
                      onChange={(e) =>
                        onUpdateCatalogItem({
                          ...item,
                          minThreshold: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-16 text-right font-mono tabular-nums px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                    />
                  </td>
                  <td className="py-1.5 px-3 text-center">
                    <input
                      type="checkbox"
                      checked={item.active}
                      onChange={(e) => onUpdateCatalogItem({ ...item, active: e.target.checked })}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
