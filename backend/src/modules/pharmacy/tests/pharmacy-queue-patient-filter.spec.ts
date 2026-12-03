import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { QueryPrescriptionQueueDto } from '../dto/pharmacy-prescription-queue.dto';
import { queueStatusPage } from '../pharmacy-prescription-queue-query';

describe('prescription queue patient filter', () => {
  const parse = (query: Record<string, string>) => plainToInstance(QueryPrescriptionQueueDto, query);
  const now = new Date();

  it('keeps patientId from the query string instead of whitelisting it away', () => {
    const query = parse({ patientId: 'patient-1' });
    expect(validateSync(query, { whitelist: true })).toHaveLength(0);
    expect(query.patientId).toBe('patient-1');
  });

  it('keeps billable from the query string as a boolean instead of whitelisting it away', () => {
    const query = parse({ billable: 'true' });
    expect(validateSync(query, { whitelist: true })).toHaveLength(0);
    expect(query).toHaveProperty('billable', true);
  });

  it('binds the patient into the page query without narrowing the status counts', () => {
    const one = queueStatusPage('branch-1', undefined, 1, 20, now, undefined, 'patient-1');
    const all = queueStatusPage('branch-1', undefined, 1, 20, now);
    expect(one.values).toContain('patient-1');
    expect(all.values).not.toContain('patient-1');
    expect(one.sql).toMatch(/filtered AS MATERIALIZED \([\s\S]*= patient_id\)[\s\S]*\), page_ids/);
  });

  it('applies the billable rule before the page is cut, not to the status counts', () => {
    const billable = queueStatusPage('branch-1', undefined, 1, 20, now, undefined, 'patient-1', true);
    expect(billable.values).toContain(true);
    expect(billable.sql).toMatch(/filtered AS MATERIALIZED \([\s\S]*NOT clinically_expired\)\)\s*\), page_ids/);
    expect(billable.sql).toMatch(/counted\), '\{\}'::jsonb\) AS counts/);
  });
});
