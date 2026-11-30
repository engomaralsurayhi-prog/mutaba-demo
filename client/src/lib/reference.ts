import { useQuery } from '@tanstack/react-query';
import type { Permission, Role } from '@shared/domain';
import { apiGet } from './api';

export interface Reference {
  sites: { id: string; name: string; sort: number; allowed: boolean }[];
  departments: { id: number; name: string }[];
  users: { id: number; name: string; role: Role; self: boolean }[];
  today: string;
  roles: { key: Role; label: string; permissions: Permission[] }[];
}

export function useReference() {
  return useQuery({ queryKey: ['reference'], queryFn: () => apiGet<Reference>('/reference'), staleTime: 5 * 60_000 });
}

export function siteName(ref: Reference | undefined, id: string | null | undefined): string {
  if (!id) return 'كل المواقع';
  return ref?.sites.find((s) => s.id === id)?.name ?? id;
}
