import {
  MemoryExamCatalogRepository,
  MemoryHealthUnitRepository,
  MemoryOrderRepository,
  MemoryWorklistRepository,
} from '../db/memory';
import { ExamRoutingService } from '../services/exam-routing.service';
import { makeInstrument } from './fixtures';
import type { InstrumentConfig } from '../domain/types';

async function setup() {
  const catalog = new MemoryExamCatalogRepository();
  const units = new MemoryHealthUnitRepository(catalog);
  const orders = new MemoryOrderRepository();
  const worklist = new MemoryWorklistRepository(units, orders, catalog);
  const routing = new ExamRoutingService(units, catalog, worklist, orders);

  await catalog.upsert({
    examCode: 'GLU',
    examName: 'Γλυκόζη',
    loincCode: '2345-7',
    analyzerCode: 'GLU',
    unit: 'mg/dL',
    refLow: 70,
    refHigh: 110,
  });
  await catalog.upsert({
    examCode: 'K',
    examName: 'Κάλιο',
    loincCode: '2823-3',
    analyzerCode: 'K',
    unit: 'mmol/L',
  });
  await catalog.upsert({
    examCode: 'TSH',
    examName: 'TSH',
    loincCode: '3016-3',
    analyzerCode: 'TSH',
    unit: 'uIU/mL',
  });

  const unit = await units.create({ code: 'IATREIO-1', name: 'Ιατρείο 1' });
  const glu = (await catalog.findByLoinc('2345-7'))[0];
  const k = (await catalog.findByLoinc('2823-3'))[0];
  await units.addExam(unit.id, glu.id);
  await units.addExam(unit.id, k.id);

  return { catalog, units, orders, routing, unit, glu, k };
}

function instrumentFor(unitId: string): InstrumentConfig {
  return makeInstrument({ code: 'ALINITY-U', protocol: 'HL7', healthUnitId: unitId });
}

describe('ExamRoutingService', () => {
  it('resolves results to unit exams using the LOINC code', async () => {
    const { routing, unit } = await setup();

    const resolved = await routing.resolveResults(instrumentFor(unit.id), [
      { testCode: 'GLU', value: '95', numericValue: 95 },
      { testCode: 'XX', loincCode: '2823-3', value: '4.2', numericValue: 4.2 },
    ]);

    expect(resolved[0]).toMatchObject({ unitId: unit.id, examCode: 'GLU', loincCode: '2345-7' });
    expect(resolved[0].parameterName).toBe('Γλυκόζη');
    expect(resolved[1]).toMatchObject({ examCode: 'K', loincCode: '2823-3' });
  });

  it('falls back to the analyzer code and flags unmapped exams', async () => {
    const { routing, unit } = await setup();

    const resolved = await routing.resolveResults(instrumentFor(unit.id), [
      { testCode: 'K', value: '4.9', numericValue: 4.9 },
      { testCode: 'UNKNOWN', value: '1' },
    ]);

    expect(resolved[0].examCode).toBe('K');
    expect(resolved[1].examCode).toBeNull();
    expect(resolved[1].unitId).toBe(unit.id);
  });

  it('ignores exams that are not enabled for the unit', async () => {
    const { routing, unit } = await setup();

    const resolved = await routing.resolveResults(instrumentFor(unit.id), [
      { testCode: 'TSH', loincCode: '3016-3', value: '2.1', numericValue: 2.1 },
    ]);

    // Το TSH υπάρχει στο master mapping αλλά όχι στα unit_exams της μονάδας.
    expect(resolved[0].unitId).toBe(unit.id);
    expect(resolved[0].examCode).toBeNull();
  });

  it('builds the worklist from pending orders of the unit', async () => {
    const { routing, orders, unit } = await setup();
    const instrument = instrumentFor(unit.id);

    await orders.create({
      instrumentId: instrument.id,
      orderCode: 'ORD-1',
      sampleId: 'S-1',
      tests: [{ code: 'GLU' }],
    });

    const items = await routing.worklist(instrument);
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]).toMatchObject({ unitId: unit.id, examCode: 'GLU', loincCode: '2345-7' });
  });

  it('returns unit exam catalogue when there are no pending orders', async () => {
    const { routing, unit } = await setup();
    const items = await routing.worklist(instrumentFor(unit.id));
    expect(items.map((item) => item.examCode).sort()).toEqual(['GLU', 'K']);
  });

  it('does nothing when the analyzer has no unit', async () => {
    const { routing } = await setup();
    const instrument = makeInstrument({ healthUnitId: null });
    const resolved = await routing.resolveResults(instrument, [{ testCode: 'GLU', value: '90' }]);
    expect(resolved[0].examCode).toBeNull();
    expect(await routing.worklist(instrument)).toEqual([]);
  });
});
