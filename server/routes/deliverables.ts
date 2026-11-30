import { Router } from 'express';
import { DL_STAGE_LABELS, DL_TYPE_LABELS, PERIODICITY_LABELS, type DlType, type Periodicity } from '../../shared/domain';
import type { DB } from '../db/connection';
import { idParam } from '../lib/http';
import {
  createDeliverable,
  deliverableAction,
  deliverableDetail,
  listDeliverables,
  updateDeliverable,
  type DeliverableRow,
} from '../repositories/deliverables';
import { body, ctxOf, listQuery, respondList } from './util';

export function deliverablesRouter(db: DB): Router {
  const r = Router();

  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listDeliverables(ctx, lq), {
      title: 'مخرجات العقد',
      filename: 'deliverables',
      columns: [
        { header: 'المرجع', value: (d: DeliverableRow) => d.ref },
        { header: 'اسم المخرج', value: (d) => d.name },
        { header: 'النوع', value: (d) => DL_TYPE_LABELS[d.type as DlType] ?? d.type },
        { header: 'الدورية', value: (d) => PERIODICITY_LABELS[d.periodicity as Periodicity] ?? d.periodicity },
        { header: 'المواقع', value: (d) => d.site_names },
        { header: 'مرجع بند العقد', value: (d) => d.clause_ref },
        { header: 'موعد التقديم', value: (d) => d.submission_due ?? 'غير محدد' },
        { header: 'موعد الاعتماد', value: (d) => d.approval_due ?? 'غير محدد' },
        { header: 'الحالة', value: (d) => DL_STAGE_LABELS[d.stage] },
        { header: 'متأخر (أيام)', value: (d) => (d.is_overdue ? d.overdue_days : '') },
        { header: 'الإصدار', value: (d) => d.current_version },
        { header: 'مسؤول التقديم (الطرف الثاني)', value: (d) => d.submitter_name },
        { header: 'المراجع', value: (d) => d.reviewer_name },
        { header: 'المعتمد', value: (d) => d.approver_name },
        { header: 'الخطوة التالية', value: (d) => d.next_step },
        { header: 'تاريخ التقديم الفعلي', value: (d) => d.received_date },
        { header: 'تاريخ الاعتماد', value: (d) => d.approved_date },
      ],
    });
  });

  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(deliverableDetail(ctx, idParam(req)));
  });

  r.post('/', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(createDeliverable(ctx, body(req)));
  });

  r.patch('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(updateDeliverable(ctx, idParam(req), body(req)));
  });

  r.post('/:id/actions/:action', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(deliverableAction(ctx, idParam(req), String(req.params.action), body(req)));
  });

  return r;
}
