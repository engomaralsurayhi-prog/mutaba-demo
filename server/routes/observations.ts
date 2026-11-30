import { Router } from 'express';
import { OBS_SEVERITY_LABELS, OBS_STATUS_LABELS, OBS_TYPE_LABELS, type ObsSeverity, type ObsType } from '../../shared/domain';
import type { DB } from '../db/connection';
import { idParam } from '../lib/http';
import {
  createObservation,
  listObservations,
  observationAction,
  observationDetail,
  updateObservation,
  type ObservationRow,
} from '../repositories/observations';
import { body, ctxOf, listQuery, respondList } from './util';

export function observationsRouter(db: DB): Router {
  const r = Router();

  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listObservations(ctx, lq), {
      title: 'الملاحظات والإجراءات التصحيحية',
      filename: 'observations',
      columns: [
        { header: 'الرقم', value: (o: ObservationRow) => o.ref },
        { header: 'النوع', value: (o) => OBS_TYPE_LABELS[o.type as ObsType] ?? o.type },
        { header: 'الموقع', value: (o) => o.site_name },
        { header: 'الموقع التفصيلي', value: (o) => o.location_detail },
        { header: 'الأهمية', value: (o) => OBS_SEVERITY_LABELS[o.severity as ObsSeverity] ?? o.severity },
        { header: 'الوصف', value: (o) => o.description },
        { header: 'الجهة المسؤولة', value: (o) => o.responsible_party },
        { header: 'المتابع من الطرف الأول', value: (o) => o.follow_up_name },
        { header: 'الموعد المستهدف', value: (o) => o.due_date },
        { header: 'الحالة', value: (o) => OBS_STATUS_LABELS[o.status] },
        { header: 'متأخر (أيام)', value: (o) => (o.is_overdue ? o.overdue_days : '') },
        { header: 'الخطوة التالية', value: (o) => o.next_step },
        { header: 'مرات إعادة الفتح', value: (o) => o.reopen_count },
        { header: 'تاريخ الإغلاق', value: (o) => o.closed_date },
        { header: 'آخر تحديث', value: (o) => o.updated_at },
      ],
    });
  });

  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(observationDetail(ctx, idParam(req)));
  });

  r.post('/', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(createObservation(ctx, body(req)));
  });

  r.patch('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(updateObservation(ctx, idParam(req), body(req)));
  });

  r.post('/:id/actions/:action', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(observationAction(ctx, idParam(req), String(req.params.action), body(req)));
  });

  return r;
}
