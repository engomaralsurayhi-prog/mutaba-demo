import type { Tone } from '@shared/types';

export const TX_STATUS_TONE: Record<string, Tone> = {
  new: 'neutral',
  under_review: 'info',
  assigned: 'neutral',
  awaiting_reply: 'info',
  completed: 'success',
};

export const DL_STAGE_TONE: Record<string, Tone> = {
  not_due: 'neutral',
  due: 'warning',
  received: 'info',
  under_review: 'info',
  returned: 'warning',
  awaiting_approval: 'info',
  approved: 'success',
};

export const OBS_STATUS_TONE: Record<string, Tone> = {
  open: 'neutral',
  assigned: 'neutral',
  replied: 'info',
  awaiting_verification: 'info',
  closed: 'success',
  reopened: 'warning',
};

export const FACT_STATUS_TONE: Record<string, Tone> = {
  observed: 'neutral',
  under_assessment: 'info',
  presented: 'info',
  archived: 'success',
};

export const ATT_STATUS_TONE: Record<string, Tone> = {
  present: 'success',
  absent: 'danger',
  late: 'warning',
  early_leave: 'warning',
};

export const REVIEW_TONE: Record<string, Tone> = {
  pending: 'warning',
  justified: 'success',
  unjustified: 'danger',
  approved: 'success',
  rejected: 'danger',
};
