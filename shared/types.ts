// API payload types shared by server and client.

export type Tone = 'danger' | 'warning' | 'info' | 'success' | 'neutral';

export interface KpiItem {
  key: string;
  label: string;
  count: number | null;
  /** Drill-down URL (client route + query) whose list total equals `count`. */
  link: string;
  tone?: Tone;
  context?: string;
  /** Optional ratio metrics (proposed performance indicators). */
  ratio?: { numerator: number; denominator: number; display: string } | null;
  proposed?: boolean;
}

export interface KpiGroup {
  key: string;
  title: string;
  kpis: KpiItem[];
  note?: string;
}

export interface CoveragePositionDto {
  id: number;
  title: string;
  category: string;
  site_id: string | null;
  required_count: number;
  count_confirmed: number;
  is_key: number;
  is_loaded: number;
  shift_note: string | null;
  approved_occupied: number;
  pending_occupied: number;
  open_vacancies: number;
  vacancy_since: string | null;
  substitute_names: string | null;
}

export interface SiteCoverageDto {
  site_id: string | null;
  site_name: string;
  required: number;
  approved_occupied: number;
  percent: number | null;
  vacancies: number;
  oldest_vacancy: string | null;
  key_vacancies: number;
  counts_confirmed: boolean;
  positions: CoveragePositionDto[];
}

export interface AlertItem {
  key: string;
  rule: string;
  ruleLabel: string;
  title: string;
  ref: string | null;
  link: string;
  site_id: string | null;
  site_name: string | null;
  date: string;
  tone: Tone;
  signal: string;
  read: boolean;
}

/* ───────── "ما المطلوب مني الآن" (personal action panel) ───────── */

export type MyWorkModule = 'transaction' | 'observation' | 'deliverable' | 'fact';

/** One drill-down list behind a summary chip; `count` equals that list's total. */
export interface MyWorkPart {
  module: MyWorkModule;
  label: string;
  count: number;
  link: string;
}

export interface MyWorkChip {
  key: 'overdue' | 'due_soon' | 'awaiting';
  label: string;
  tone: Tone;
  /** Sum of `parts[].count`. */
  count: number;
  parts: MyWorkPart[];
  hint: string;
}

export interface MyWorkItem {
  module: MyWorkModule;
  moduleLabel: string;
  id: number;
  ref: string;
  title: string;
  site_name: string | null;
  due_date: string | null;
  is_overdue: number;
  overdue_days: number | null;
  days_left: number | null;
  status_label: string;
  next_step: string | null;
  owner_name: string | null;
  link: string;
}

export interface MyWorkResponse {
  generatedAt: string;
  today: string;
  /** personal = records assigned to me; executive = leader view across the scope. */
  mode: 'personal' | 'executive';
  scopeText: string;
  chips: MyWorkChip[];
  topTitle: string;
  top: MyWorkItem[];
  actions: { newTask: boolean; newObservation: boolean; receiveDeliverable: boolean };
}

export interface DashboardResponse {
  generatedAt: string;
  today: string;
  site: string | null;
  period: string;
  groups: KpiGroup[];
  coverage: { sites: SiteCoverageDto[]; project: SiteCoverageDto | null; link: string } | null;
  alerts: AlertItem[];
  alertsUnread: number;
}

/** «اسأل متابعة» — the rule-based assistant's answer. Every count equals the total of the list its link opens. */
export interface AssistantItem {
  ref: string;
  title: string;
  meta: string;
  tone: 'danger' | 'warning' | 'neutral';
  link: string;
}
export interface AssistantGroup {
  title: string;
  count: number;
  link: string;
  items: AssistantItem[];
}
export interface AssistantResponse {
  answer: string;
  groups: AssistantGroup[];
  suggestions: string[];
}
