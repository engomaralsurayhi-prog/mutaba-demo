import { Router } from 'express';
import { FACT_STATUS_LABELS } from '../../shared/domain';
import type { DB } from '../db/connection';
import { idParam } from '../lib/http';
import { createFact, factAction, factDetail, listFacts, type FactRow } from '../repositories/facts';
import { body, ctxOf, listQuery, respondList } from './util';

export function factsRouter(db: DB): Router {
  const r = Router();

  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listFacts(ctx, lq), {
      title: 'سجل الوقائع التعاقدية (للتوثيق والعرض؛ لا يحتسب غرامات ولا يصدر قرارات)',
      filename: 'contractual-facts',
      columns: [
        { header: 'مرجع الواقعة', value: (f: FactRow) => f.ref },
        { header: 'البند المرتبط', value: (f) => f.clause },
        { header: 'الوصف', value: (f) => f.description },
        { header: 'تاريخ البدء', value: (f) => f.start_date },
        { header: 'تاريخ الانتهاء', value: (f) => f.end_date ?? 'مستمرة' },
        { header: 'المدة (أيام)', value: (f) => f.duration_days },
        { header: 'الحالة', value: (f) => FACT_STATUS_LABELS[f.status] },
        { header: 'المواقع', value: (f) => f.site_names },
        { header: 'عدد الأدلة', value: (f) => f.evidence_count },
        { header: 'قرار المخول وملاحظته', value: (f) => f.decision_note },
        { header: 'آخر تحديث', value: (f) => f.updated_at },
      ],
    });
  });

  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(factDetail(ctx, idParam(req)));
  });

  r.post('/', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(createFact(ctx, body(req)));
  });

  r.post('/:id/actions/:action', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(factAction(ctx, idParam(req), String(req.params.action), body(req)));
  });

  return r;
}
