import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import {
  browserCreatePharmacist,
  browserDeletePharmacist,
  browserListPharmacists,
  browserUpdatePharmacist,
} from '../lib/localAuth';
import { ManagedPharmacistRecord, PHARMACIES, PharmacyId } from '../types/pharmacies';

interface PharmacyUsersPanelProps {
  authMode?: 'server' | 'browser';
  sessionToken: string;
  onNotify: (text: string, tone?: 'ok' | 'err') => void;
}

export const PharmacyUsersPanel: React.FC<PharmacyUsersPanelProps> = ({
  authMode = 'server',
  sessionToken,
  onNotify,
}) => {
  const [users, setUsers] = useState<ManagedPharmacistRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [pharmacyFilter, setPharmacyFilter] = useState<'all' | PharmacyId>('all');

  const [newPharmacyId, setNewPharmacyId] = useState<PharmacyId>('er_pharmacy');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [creating, setCreating] = useState(false);

  const [resetTargetId, setResetTargetId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const loadUsers = useCallback(async () => {
    if (authMode === 'browser') {
      setUsers(browserListPharmacists());
      return;
    }
    try {
      setLoading(true);
      const resp = await fetch('/api/admin/users', {
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onNotify(data.error || 'Failed to load pharmacist accounts.', 'err');
        return;
      }
      setUsers(Array.isArray(data.users) ? data.users : []);
    } catch {
      onNotify('Unable to load pharmacist accounts.', 'err');
    } finally {
      setLoading(false);
    }
  }, [authMode, sessionToken, onNotify]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || !newPassword) return;
    if (authMode === 'browser') {
      try {
        setCreating(true);
        const result = await browserCreatePharmacist({
          pharmacyId: newPharmacyId,
          displayName: newDisplayName.trim(),
          username: newUsername.trim(),
          password: newPassword,
        });
        if (!result.ok) {
          onNotify(result.error, 'err');
          return;
        }
        setNewDisplayName('');
        setNewUsername('');
        setNewPassword('');
        onNotify(`Created account for ${result.user.pharmacyName}.`);
        await loadUsers();
      } catch (err) {
        onNotify(
          err instanceof Error && err.message ? err.message : 'Could not create pharmacist account.',
          'err'
        );
      } finally {
        setCreating(false);
      }
      return;
    }
    try {
      setCreating(true);
      const resp = await fetch('/api/admin/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          pharmacyId: newPharmacyId,
          displayName: newDisplayName.trim(),
          username: newUsername.trim(),
          password: newPassword,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onNotify(data.error || 'Could not create pharmacist account.', 'err');
        return;
      }
      setNewDisplayName('');
      setNewUsername('');
      setNewPassword('');
      onNotify(`Created account for ${data.user.pharmacyName}.`);
      await loadUsers();
    } catch {
      onNotify('Server error creating pharmacist account.', 'err');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (rec: ManagedPharmacistRecord) => {
    if (authMode === 'browser') {
      const result = await browserUpdatePharmacist(rec.id, { active: !rec.active });
      if (!result.ok) {
        onNotify(result.error, 'err');
        return;
      }
      onNotify(`${rec.displayName} ${!rec.active ? 'activated' : 'disabled'}.`);
      await loadUsers();
      return;
    }
    try {
      const resp = await fetch(`/api/admin/users/${encodeURIComponent(rec.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ active: !rec.active }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onNotify(data.error || 'Failed to update account.', 'err');
        return;
      }
      onNotify(`${rec.displayName} ${!rec.active ? 'activated' : 'disabled'}.`);
      await loadUsers();
    } catch {
      onNotify('Server error updating account.', 'err');
    }
  };

  const handleResetPassword = async (id: string) => {
    if (resetPassword.length < 6) {
      onNotify('New password must be at least 6 characters.', 'err');
      return;
    }
    if (authMode === 'browser') {
      const result = await browserUpdatePharmacist(id, { password: resetPassword });
      if (!result.ok) {
        onNotify(result.error, 'err');
        return;
      }
      setResetTargetId(null);
      setResetPassword('');
      onNotify('Password updated successfully.');
      return;
    }
    try {
      const resp = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ password: resetPassword }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onNotify(data.error || 'Failed to reset password.', 'err');
        return;
      }
      setResetTargetId(null);
      setResetPassword('');
      onNotify('Password updated successfully.');
    } catch {
      onNotify('Server error updating password.', 'err');
    }
  };

  const handleDelete = async (rec: ManagedPharmacistRecord) => {
    if (authMode === 'browser') {
      const result = browserDeletePharmacist(rec.id);
      if (!result.ok) {
        onNotify(result.error, 'err');
        return;
      }
      onNotify(`Removed ${rec.username} from ${rec.pharmacyName}.`);
      await loadUsers();
      return;
    }
    try {
      const resp = await fetch(`/api/admin/users/${encodeURIComponent(rec.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        onNotify(data.error || 'Failed to delete account.', 'err');
        return;
      }
      onNotify(`Removed ${rec.username} from ${rec.pharmacyName}.`);
      await loadUsers();
    } catch {
      onNotify('Server error removing account.', 'err');
    }
  };

  const visibleUsers =
    pharmacyFilter === 'all' ? users : users.filter((u) => u.pharmacyId === pharmacyFilter);

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Pharmacist Accounts (Isolated by Pharmacy)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Each pharmacist can only sign in to and view data for their assigned pharmacy.
            </p>
          </div>
        </div>
        <select
          value={pharmacyFilter}
          onChange={(e) => setPharmacyFilter(e.target.value as 'all' | PharmacyId)}
          className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 self-start sm:self-auto"
          aria-label="Filter pharmacists by pharmacy"
        >
          <option value="all">All Pharmacies ({users.length})</option>
          {PHARMACIES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({users.filter((u) => u.pharmacyId === p.id).length})
            </option>
          ))}
        </select>
      </div>

      {/* Add Pharmacist Form */}
      <form
        onSubmit={handleCreate}
        className="bg-slate-50 border border-slate-200 rounded-lg p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end"
      >
        <div>
          <label className="block text-[11px] font-medium text-slate-700 mb-1">Pharmacy</label>
          <select
            value={newPharmacyId}
            onChange={(e) => setNewPharmacyId(e.target.value as PharmacyId)}
            className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
          >
            {PHARMACIES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-700 mb-1">Full Name</label>
          <input
            type="text"
            value={newDisplayName}
            onChange={(e) => setNewDisplayName(e.target.value)}
            placeholder="Pharmacist name"
            className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-700 mb-1">Username</label>
          <input
            type="text"
            required
            autoComplete="off"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder="e.g. er_shift1"
            className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-700 mb-1">Password</label>
          <input
            type="password"
            required
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Min 6 chars"
            className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
          />
        </div>
        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
        >
          <UserPlus className="w-3.5 h-3.5" />
          {creating ? 'Adding...' : 'Add Pharmacist'}
        </button>
      </form>

      {/* Accounts List */}
      <div className="overflow-x-auto sheet-scroll border border-slate-200 rounded-lg">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
            <tr>
              <th className="py-2.5 px-3">Pharmacy</th>
              <th className="py-2.5 px-3">Name</th>
              <th className="py-2.5 px-3">Username</th>
              <th className="py-2.5 px-3 text-center">Access</th>
              <th className="py-2.5 px-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-slate-500">
                  Loading accounts...
                </td>
              </tr>
            ) : visibleUsers.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-slate-500">
                  No pharmacist accounts created yet. Add accounts above for each pharmacy.
                </td>
              </tr>
            ) : (
              visibleUsers.map((rec) => (
                <tr key={rec.id} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                    {rec.pharmacyName}
                  </td>
                  <td className="py-2 px-3 text-slate-700">{rec.displayName}</td>
                  <td className="py-2 px-3 font-mono text-slate-700">{rec.username}</td>
                  <td className="py-2 px-3 text-center">
                    <button
                      type="button"
                      onClick={() => handleToggleActive(rec)}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                        rec.active
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}
                    >
                      {rec.active ? 'Active' : 'Disabled'}
                    </button>
                  </td>
                  <td className="py-2 px-3 text-right">
                    {resetTargetId === rec.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <input
                          type="password"
                          value={resetPassword}
                          onChange={(e) => setResetPassword(e.target.value)}
                          placeholder="New password"
                          className="w-28 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleResetPassword(rec.id)}
                          className="px-2 py-1 text-[11px] font-medium text-white bg-teal-700 rounded hover:bg-teal-800"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResetTargetId(null);
                            setResetPassword('');
                          }}
                          className="px-1.5 py-1 text-[11px] text-slate-500 hover:text-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setResetTargetId(rec.id);
                            setResetPassword('');
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:text-teal-900"
                          title="Reset password"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          Reset
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(rec)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 hover:text-red-800"
                          title="Delete account"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
