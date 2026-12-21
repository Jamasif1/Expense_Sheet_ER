export type PharmacyId =
  | 'lr_pharmacy'
  | 'er_pharmacy'
  | 'peads_er_pharmacy'
  | 'children_pharmacy'
  | 'ccu_pharmacy';

export interface PharmacyDefinition {
  id: PharmacyId;
  name: string;
}

export const PHARMACIES: readonly PharmacyDefinition[] = [
  { id: 'lr_pharmacy', name: 'LR Pharmacy' },
  { id: 'er_pharmacy', name: 'ER Pharmacy' },
  { id: 'peads_er_pharmacy', name: 'Peads ER Pharmacy' },
  { id: 'children_pharmacy', name: 'Children Pharmacy' },
  { id: 'ccu_pharmacy', name: 'CCU Pharmacy' },
] as const;

export const PHARMACY_MAP: Record<PharmacyId, PharmacyDefinition> = {
  lr_pharmacy: { id: 'lr_pharmacy', name: 'LR Pharmacy' },
  er_pharmacy: { id: 'er_pharmacy', name: 'ER Pharmacy' },
  peads_er_pharmacy: { id: 'peads_er_pharmacy', name: 'Peads ER Pharmacy' },
  children_pharmacy: { id: 'children_pharmacy', name: 'Children Pharmacy' },
  ccu_pharmacy: { id: 'ccu_pharmacy', name: 'CCU Pharmacy' },
};

export function isPharmacyId(value: unknown): value is PharmacyId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(PHARMACY_MAP, value)
  );
}

export type AuthRole = 'admin' | 'pharmacist';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: AuthRole;
  pharmacyId: PharmacyId | null;
  pharmacyName: string;
}

export interface ManagedPharmacistRecord {
  id: string;
  pharmacyId: PharmacyId;
  pharmacyName: string;
  username: string;
  displayName: string;
  active: boolean;
  createdAtIso: string;
}
