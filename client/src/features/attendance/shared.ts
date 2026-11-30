export const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));

export interface AttendanceRow {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  position_title: string;
  site_id: string | null;
  site_name: string | null;
  date: string;
  status: 'present' | 'absent' | 'late' | 'early_leave';
  check_in: string | null;
  check_out: string | null;
  source: 'import' | 'manual';
  entered_by_name: string;
  import_filename: string | null;
  review_status: 'pending' | 'justified' | 'unjustified' | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  justification_id: number | null;
  justification_status: 'pending' | 'approved' | 'rejected' | null;
  justification_type: 'leave' | 'assignment' | 'excuse' | null;
}
