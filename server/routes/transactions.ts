import { Router } from 'express';
import { NEXT_PARTY_LABELS, PRIORITY_LABELS, TX_STATUS_LABELS, TX_TYPE_LABELS } from '../../shared/domain';
import type { DB } from '../db/connection';
import { idParam } from '../lib/http';
import {
  addDecision,
  convertDecision,
  createTransaction,
  listTransactions,
  transactionAction,
  transactionDetail,
  updateTransaction,
  type TransactionRow,
  type TxInput,
} from '../repositories/transactions';
import { body, ctxOf, listQuery, respondList } from './util';

export function transactionsRouter(db: DB): Router {
  const r = Router();

  r.get('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const lq = listQuery(ctx, req);
    respondList(res, ctx, lq, listTransactions(ctx, lq), {
      title: 'المعاملات والمهام',
      filename: 'transactions',
      columns: [
        { header: 'الرقم المرجعي', value: (t: TransactionRow) => t.ref },
        { header: 'الموضوع', value: (t) => t.subject },
        { header: 'النوع', value: (t) => TX_TYPE_LABELS[t.type] },
        { header: 'الموقع', value: (t) => t.site_name },
        { header: 'الإدارة', value: (t) => t.department_name },
        { header: 'الحالة', value: (t) => TX_STATUS_LABELS[t.status] },
        { header: 'متأخر (أيام)', value: (t) => (t.is_overdue ? t.overdue_days : '') },
        { header: 'المسؤول الحالي', value: (t) => t.owner_name },
        { header: 'الموعد المستهدف', value: (t) => t.due_date },
        { header: 'الخطوة التالية', value: (t) => t.next_step },
        { header: 'الجهة المطلوب منها الإجراء', value: (t) => t.next_party_name || NEXT_PARTY_LABELS[t.next_party] },
        { header: 'الأولوية', value: (t) => PRIORITY_LABELS[t.priority] },
        { header: 'تاريخ الاستلام', value: (t) => t.received_date },
        { header: 'تاريخ الإغلاق', value: (t) => t.closed_date },
        { header: 'نتيجة المعالجة', value: (t) => t.outcome },
      ],
    });
  });

  r.get('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(transactionDetail(ctx, idParam(req)));
  });

  r.post('/', (req, res) => {
    const ctx = ctxOf(db, req);
    const b = body(req);
    const input: TxInput = {
      subject: String(b.subject ?? ''),
      type: String(b.type ?? '') as TxInput['type'],
      site_id: String(b.site_id ?? ''),
      department_id: b.department_id ? Number(b.department_id) : null,
      related_party: (b.related_party as string) || null,
      received_date: (b.received_date as string) || null,
      due_date: (b.due_date as string) || null,
      priority: ((b.priority as string) || 'medium') as TxInput['priority'],
      owner_id: b.owner_id ? Number(b.owner_id) : null,
      next_party: ((b.next_party as string) || 'first_party') as TxInput['next_party'],
      next_party_name: (b.next_party_name as string) || null,
      next_step: (b.next_step as string) || null,
      notes: (b.notes as string) || null,
      meeting_id: b.meeting_id ? Number(b.meeting_id) : null,
      org_unit_id: b.org_unit_id ? Number(b.org_unit_id) : null,
    };
    res.status(201).json(createTransaction(ctx, input));
  });

  r.patch('/:id', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(updateTransaction(ctx, idParam(req), body(req)));
  });

  r.post('/:id/actions/:action', (req, res) => {
    const ctx = ctxOf(db, req);
    res.json(transactionAction(ctx, idParam(req), String(req.params.action), body(req)));
  });

  r.post('/:id/decisions', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(addDecision(ctx, idParam(req), String(body(req).text ?? '')));
  });

  r.post('/:id/decisions/:decisionId/convert', (req, res) => {
    const ctx = ctxOf(db, req);
    res.status(201).json(convertDecision(ctx, idParam(req), Number(req.params.decisionId), body(req)));
  });

  return r;
}
