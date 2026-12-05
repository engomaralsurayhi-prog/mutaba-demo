// Shared domain vocabulary used by both server and client.
// Keys are stable English identifiers; labels are the Arabic copy shown to users.

export const ROLES = ['leader', 'supervisor', 'executor', 'approver', 'admin'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  leader: 'قيادي',
  supervisor: 'مشرف الطرف الأول',
  executor: 'منفذ/مسؤول إجراء',
  approver: 'معتمد',
  admin: 'مدير المنصة',
};

export const RECORD_TYPES = ['transaction', 'deliverable', 'attendance', 'observation', 'fact'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const RECORD_TYPE_LABELS: Record<RecordType, string> = {
  transaction: 'المعاملات والمهام',
  deliverable: 'مخرجات العقد',
  attendance: 'الحضور والتغطية',
  observation: 'الملاحظات والإجراءات',
  fact: 'الوقائع التعاقدية',
};

/** Labels for audit record types (superset of scoped record types). */
export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  transaction: 'معاملة',
  meeting_decision: 'قرار اجتماع',
  deliverable: 'مخرج',
  deliverable_version: 'إصدار مخرج',
  attendance: 'سجل حضور',
  justification: 'مبرر',
  employee: 'موظف',
  position: 'وظيفة مطلوبة',
  import_batch: 'دفعة استيراد',
  observation: 'ملاحظة',
  fact: 'واقعة تعاقدية',
  user: 'مستخدم',
  site: 'موقع',
  department: 'مجال',
  org_unit: 'وحدة تنظيمية',
  attachment: 'مرفق',
  comment: 'تعليق',
  session: 'جلسة',
  telegram_link: 'ربط تليجرام',
  telegram_prefs: 'إعدادات إشعارات تليجرام',
  assistant: 'مساعد المنصة',
  security: 'حدث أمني',
};

/** Levels of the organisation chart. */
export const ORG_UNIT_KINDS = ['general', 'office', 'administration', 'section'] as const;
export type OrgUnitKind = (typeof ORG_UNIT_KINDS)[number];
export const ORG_UNIT_KIND_LABELS: Record<OrgUnitKind, string> = {
  general: 'إدارة عامة',
  office: 'مكتب',
  administration: 'إدارة',
  section: 'قسم',
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  create: 'إنشاء',
  update: 'تعديل',
  status_change: 'تغيير الحالة',
  assign: 'إسناد',
  transfer: 'تحويل',
  reply: 'رفع رد',
  close: 'إغلاق',
  convert_to_task: 'تحويل إلى مهمة',
  receive: 'استلام',
  start_review: 'بدء المراجعة',
  return: 'إعادة للاستكمال',
  forward_for_approval: 'رفع للاعتماد',
  approve: 'اعتماد',
  review: 'مراجعة',
  import: 'استيراد',
  verify: 'تحقق',
  reopen: 'إعادة فتح',
  present: 'عرض على المخول',
  decide: 'تسجيل قرار المخول',
  upload: 'إرفاق ملف',
  login: 'تسجيل دخول',
  logout: 'تسجيل خروج',
  login_denied: 'رفض دخول',
  login_locked: 'إيقاف مؤقت لمحاولات الدخول',
  rate_limited: 'تجاوز حد الطلبات',
  backup_created: 'إنشاء نسخة احتياطية',
  backup_restored: 'استعادة نسخة احتياطية',
  invite_issued: 'إصدار دعوة دخول',
  invite_accepted: 'تفعيل حساب عبر دعوة',
  credentials_revoked: 'إلغاء بيانات الدخول',
  upload_blocked: 'رفض ملف يحتوي على برمجية ضارة',
  csrf_blocked: 'رفض طلب من مصدر خارجي',
  scope_change: 'تغيير النطاق',
  link: 'ربط',
  relink: 'إعادة ربط',
  unlink: 'إلغاء الربط',
  ask: 'سؤال للمساعد',
};

export const TX_TYPES = ['incoming', 'outgoing', 'internal', 'task', 'meeting', 'decision'] as const;
export type TxType = (typeof TX_TYPES)[number];
export const TX_TYPE_LABELS: Record<TxType, string> = {
  incoming: 'وارد',
  outgoing: 'صادر',
  internal: 'داخلي',
  task: 'مهمة',
  meeting: 'اجتماع',
  decision: 'قرار',
};

export const TX_STATUSES = ['new', 'under_review', 'assigned', 'awaiting_reply', 'completed'] as const;
export type TxStatus = (typeof TX_STATUSES)[number];
export const TX_STATUS_LABELS: Record<TxStatus, string> = {
  new: 'جديدة',
  under_review: 'قيد المراجعة',
  assigned: 'مسندة',
  awaiting_reply: 'بانتظار رد/اعتماد',
  completed: 'مكتملة',
};

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = {
  low: 'منخفضة',
  medium: 'متوسطة',
  high: 'عالية',
  urgent: 'عاجلة',
};

export const NEXT_PARTIES = ['first_party', 'second_party', 'other'] as const;
export type NextParty = (typeof NEXT_PARTIES)[number];
export const NEXT_PARTY_LABELS: Record<NextParty, string> = {
  first_party: 'الطرف الأول',
  second_party: 'الطرف الثاني',
  other: 'جهة أخرى',
};

export const DL_STAGES = ['not_due', 'due', 'received', 'under_review', 'returned', 'awaiting_approval', 'approved'] as const;
export type DlStage = (typeof DL_STAGES)[number];
export const DL_STAGE_LABELS: Record<DlStage, string> = {
  not_due: 'لم يحن موعده',
  due: 'مستحق',
  received: 'مستلم',
  under_review: 'قيد المراجعة',
  returned: 'معاد للاستكمال',
  awaiting_approval: 'بانتظار الاعتماد',
  approved: 'معتمد',
};
/** Stored workflow statuses for deliverables. "not_due"/"due" are derived from the stored "pending". */
export const DL_STORED_STATUSES = ['pending', 'received', 'under_review', 'returned', 'awaiting_approval', 'approved'] as const;
export type DlStoredStatus = (typeof DL_STORED_STATUSES)[number];

export const DL_TYPES = ['schedule', 'plan', 'report', 'study', 'procedure'] as const;
export type DlType = (typeof DL_TYPES)[number];
export const DL_TYPE_LABELS: Record<DlType, string> = {
  schedule: 'جدول زمني',
  plan: 'خطة',
  report: 'تقرير',
  study: 'دراسة',
  procedure: 'إجراءات',
};

export const PERIODICITIES = ['once', 'weekly', 'monthly', 'quarterly'] as const;
export type Periodicity = (typeof PERIODICITIES)[number];
export const PERIODICITY_LABELS: Record<Periodicity, string> = {
  once: 'مرة واحدة',
  weekly: 'أسبوعي',
  monthly: 'شهري',
  quarterly: 'ربع سنوي',
};

export const ATT_STATUSES = ['present', 'absent', 'late', 'early_leave'] as const;
export type AttStatus = (typeof ATT_STATUSES)[number];
export const ATT_STATUS_LABELS: Record<AttStatus, string> = {
  present: 'حاضر',
  absent: 'غائب',
  late: 'متأخر',
  early_leave: 'انصراف مبكر',
};

export const ABSENCE_REVIEW = ['pending', 'justified', 'unjustified'] as const;
export type AbsenceReview = (typeof ABSENCE_REVIEW)[number];
export const ABSENCE_REVIEW_LABELS: Record<AbsenceReview, string> = {
  pending: 'بانتظار المراجعة',
  justified: 'مبرر معتمد',
  unjustified: 'غياب غير مبرر',
};

export const ATT_SOURCES = ['import', 'manual'] as const;
export type AttSource = (typeof ATT_SOURCES)[number];
export const ATT_SOURCE_LABELS: Record<AttSource, string> = {
  import: 'استيراد',
  manual: 'إدخال يدوي',
};

export const JUST_TYPES = ['leave', 'assignment', 'excuse'] as const;
export type JustType = (typeof JUST_TYPES)[number];
export const JUST_TYPE_LABELS: Record<JustType, string> = {
  leave: 'إجازة',
  assignment: 'تكليف',
  excuse: 'عذر',
};

export const JUST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type JustStatus = (typeof JUST_STATUSES)[number];
export const JUST_STATUS_LABELS: Record<JustStatus, string> = {
  pending: 'بانتظار المراجعة',
  approved: 'مبرر معتمد',
  rejected: 'مرفوض — غياب غير مبرر',
};

export const POSITION_CATEGORIES = ['manager', 'engineer', 'specialist', 'technician', 'other'] as const;
export type PositionCategory = (typeof POSITION_CATEGORIES)[number];
export const POSITION_CATEGORY_LABELS: Record<PositionCategory, string> = {
  manager: 'مدير',
  engineer: 'مهندس',
  specialist: 'أخصائي',
  technician: 'فني',
  other: 'أخرى',
};

export const EMPLOYERS = ['second_party', 'subcontractor'] as const;
export type Employer = (typeof EMPLOYERS)[number];
export const EMPLOYER_LABELS: Record<Employer, string> = {
  second_party: 'الطرف الثاني',
  subcontractor: 'مقاول من الباطن',
};

export const EMP_APPROVAL = ['approved', 'pending', 'rejected'] as const;
export type EmpApproval = (typeof EMP_APPROVAL)[number];
export const EMP_APPROVAL_LABELS: Record<EmpApproval, string> = {
  approved: 'معتمد',
  pending: 'بانتظار الاعتماد',
  rejected: 'غير معتمد',
};

export const OBS_TYPES = ['safety', 'maintenance', 'cleanliness', 'discipline', 'crowd', 'visitor_experience', 'quality'] as const;
export type ObsType = (typeof OBS_TYPES)[number];
export const OBS_TYPE_LABELS: Record<ObsType, string> = {
  safety: 'سلامة',
  maintenance: 'صيانة',
  cleanliness: 'نظافة',
  discipline: 'انضباط',
  crowd: 'حشود',
  visitor_experience: 'تجربة الزائر',
  quality: 'جودة',
};

export const OBS_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type ObsSeverity = (typeof OBS_SEVERITIES)[number];
export const OBS_SEVERITY_LABELS: Record<ObsSeverity, string> = {
  low: 'منخفضة',
  medium: 'متوسطة',
  high: 'عالية',
  critical: 'حرجة',
};

export const OBS_STATUSES = ['open', 'assigned', 'replied', 'awaiting_verification', 'closed', 'reopened'] as const;
export type ObsStatus = (typeof OBS_STATUSES)[number];
export const OBS_STATUS_LABELS: Record<ObsStatus, string> = {
  open: 'مفتوحة',
  assigned: 'مسندة',
  replied: 'رد الطرف الثاني',
  awaiting_verification: 'بانتظار التحقق',
  closed: 'مغلقة',
  reopened: 'معاد فتحها',
};

export const FACT_STATUSES = ['observed', 'under_assessment', 'presented', 'archived'] as const;
export type FactStatus = (typeof FACT_STATUSES)[number];
export const FACT_STATUS_LABELS: Record<FactStatus, string> = {
  observed: 'مرصودة',
  under_assessment: 'قيد التقييم',
  presented: 'معروضة على المخول',
  archived: 'محفوظة',
};

/** Reference clauses (Appendix B of the concept). Display only — no amounts. */
export const FACT_CLAUSES = [
  'عدم تقديم جدول زمني للاعتماد (بعد 30 يوماً من استلام الموقع)',
  'عدم اعتماد المخرجات حسب برنامج سير العمل في الوقت المحدد',
  'تكرار تأخير المخرجات',
  'تقرير غير مكتمل أو غير مطابق',
  'عدم تمكين ممثل الهيئة من ولوج برامج الحضور',
  'عدم ارتداء البطاقة/الزي',
  'عدم تجهيز المكاتب (بعد 15 يوماً)',
  'تأخر تأمين وظيفة أو توقفها بلا مبرر',
] as const;

export const PERIODS = ['all', 'this_week', 'this_month', 'last_30', 'last_month', 'this_quarter'] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_LABELS: Record<Period, string> = {
  all: 'كل الفترات',
  this_week: 'هذا الأسبوع',
  this_month: 'هذا الشهر',
  last_30: 'آخر 30 يوماً',
  last_month: 'الشهر الماضي',
  this_quarter: 'هذا الربع',
};

/** Days before a deadline at which a record is flagged "قريب من الاستحقاق" (proposal, configurable). */
export const DUE_SOON_DAYS = 7;
/** Confirmed contract rule: submission due = approval due − 14 days. */
export const SUBMISSION_LEAD_DAYS = 14;
/** Confirmed: replacement must be provided within 15 days of a removal request. */
export const REPLACEMENT_DAYS = 15;

export const ALL = '*';

export interface UserScope {
  sites: string[]; // ['*'] = all
  departments: string[]; // ['*'] = all (department ids as strings)
  recordTypes: string[]; // ['*'] = all
  units: string[]; // ['*'] = all; otherwise org unit ids (each covers its sub-units)
}

export interface SessionUser {
  id: number;
  name: string;
  username: string;
  role: Role;
  roleLabel: string;
  scope: UserScope;
  orgUnitId: number | null;
  isDemo: boolean;
  permissions: Permission[];
}

export const PERMISSIONS = [
  'dashboard.view',
  'records.create',
  'records.assign',
  'records.update',
  'deliverable.review',
  'deliverable.approve',
  'justification.review',
  'employee.private_docs',
  'facts.view',
  'facts.manage',
  'attendance.manage',
  'admin.manage',
  'audit.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Role → permission matrix (mirrors section 3 of the concept). */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  leader: ['dashboard.view', 'facts.view', 'audit.view'],
  supervisor: [
    'dashboard.view',
    'records.create',
    'records.assign',
    'records.update',
    'deliverable.review',
    'justification.review',
    'employee.private_docs',
    'facts.view',
    'facts.manage',
    'attendance.manage',
    'audit.view',
  ],
  executor: ['dashboard.view', 'records.create', 'records.update'],
  approver: [
    'dashboard.view',
    'deliverable.review',
    'deliverable.approve',
    'justification.review',
    'employee.private_docs',
    'facts.view',
    'audit.view',
  ],
  admin: ['dashboard.view', 'admin.manage', 'audit.view'],
};

export function hasPermission(role: Role, p: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(p);
}

/** Generic list response returned by every list endpoint. */
export interface ListResponse<T> {
  total: number;
  page: number;
  pageSize: number;
  rows: T[];
}

export interface DueInfo {
  due_date: string | null;
  is_overdue: number; // 0/1 computed on the server
  overdue_days: number | null;
  days_left: number | null;
}
