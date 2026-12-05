import { useQuery } from '@tanstack/react-query';
import type { OrgUnitKind, Permission, Role, SessionUser } from '@shared/domain';
import type { ActionField } from '../components/ActionDialog';
import { apiGet } from './api';

export interface Reference {
  sites: { id: string; name: string; sort: number; allowed: boolean }[];
  departments: { id: number; name: string }[];
  /** The organisation chart in tree order; `allowed` = inside the user's unit scope. */
  units: OrgUnitRef[];
  users: { id: number; name: string; role: Role; self: boolean }[];
  today: string;
  roles: { key: Role; label: string; permissions: Permission[] }[];
}

export interface OrgUnitRef {
  id: number;
  parent_id: number | null;
  name: string;
  kind: OrgUnitKind;
  site_id: string | null;
  active: number;
  depth: number;
  path: string;
  allowed: boolean;
}

/** Indented label for tree pickers (RTL-safe: the indent is leading spaces, rendered on the right). */
export function unitOptionLabel(u: OrgUnitRef): string {
  return `${'\u00A0\u00A0\u00A0'.repeat(u.depth)}${u.name}`;
}

export function useReference() {
  return useQuery({ queryKey: ['reference'], queryFn: () => apiGet<Reference>('/reference'), staleTime: 5 * 60_000 });
}

export function siteName(ref: Reference | undefined, id: string | null | undefined): string {
  if (!id) return 'كل المواقع';
  return ref?.sites.find((s) => s.id === id)?.name ?? id;
}

/**
 * «الوحدة التنظيمية المالكة» field for create forms: only active units inside the user's scope.
 * Default: the unit in the global filter, else the user's own unit. The server re-checks the scope.
 */
export function unitField(ref: Reference | undefined, user: SessionUser | null, requested?: string): ActionField {
  const units = (ref?.units ?? []).filter((u) => u.allowed && u.active);
  const has = (id: string | number | null | undefined) => id != null && units.some((u) => String(u.id) === String(id));
  const def = has(requested) ? String(requested) : has(user?.orgUnitId) ? String(user!.orgUnitId) : String(units[0]?.id ?? '');
  return {
    name: 'org_unit_id',
    label: 'الوحدة التنظيمية المالكة',
    type: 'select',
    required: true,
    options: units.map((u) => ({ value: String(u.id), label: unitOptionLabel(u) })),
    defaultValue: def,
  };
}
