import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR } from '../../src/lib/calendar';
import type { JobOrder, JoLine } from '../../src/lib/jobOrders';
import type { MasterData, Process, Product, RouteStep } from '../../src/lib/masters';
import { buildLineSteps } from '../../src/lib/route';
import { planMethodDoc } from '../../src/lib/docs/methodDoc';

// How this plan is worked out (12 Dec 2026).
const na = { value: null, status: 'UNAVAILABLE' as const, source: '' };
const step = (processId: string, perDay: number): RouteStep => ({ processId, perDay, perDayUnit: 'pcs', fixedDays: null, status: 'USER_PROVIDED', source: '' });
const product = (name: string, route: RouteStep[]): Product => ({
  name, code: '', active: true, notes: '', baseUnit: 'pcs', supplyType: 'MANUFACTURED', specifications: '',
  size: { length: null, width: null, unit: 'cm', status: 'UNAVAILABLE' }, thicknessMm: na, gsm: na, weightPerPieceKg: na, customUnits: [], route,
});
const processes = new Map<string, Process>([
  ['tuft', { name: 'Tufting', active: true, notes: '' }],
  ['pack', { name: 'Packing', active: true, notes: '' }],
]);
const md: MasterData = { products: new Map([['a', product('A', [step('tuft', 100), step('pack', 400)])]]), rawMaterials: new Map(), boms: new Map() };
const line = (qty: number): JoLine => {
  const l: JoLine = { id: 'l1', productId: 'a', productName: 'A', qty, unit: 'pcs', supply: 'MAKE' };
  return { ...l, steps: buildLineSteps(l, md, processes) };
};
const jo = (lines: JoLine[], extra: Partial<JobOrder> = {}): JobOrder & { id: string } => ({
  id: 'j', joNumber: 'WO-1', customerId: 'c', customerName: 'C', poNumber: '', receivedDate: '2026-11-02', deliveryDate: '2026-12-30', deliveryDateType: 'FACTORY_DISPATCH',
  deadline: { orderPeriodDays: 50, bufferDays: 5, internalDeadline: '2026-12-23', ruleVersion: 'v2' }, status: 'CONFIRMED', lines, notes: '', bomSnapshot: {}, confirmedOn: '2026-11-02',
  itemOrderRule: 'PRIORITY', ...extra,
});
const ctx = { md, cal: DEFAULT_CALENDAR, planningDays: null };

describe('plan method PDF', () => {
  const doc = (w: JobOrder, today = '2026-11-02') => planMethodDoc({ jo: w, md, processes, ctx, today, company: 'Co', generatedAt: 'x' });
  it('states the rules, the key dates of this WO and one product example', () => {
    const m = doc(jo([line(300)]));
    expect(m.title).toBe('How this plan is worked out');
    expect(m.tables[0]!.rows.map((r) => r[0])).toContain('Internal deadline');
    const key = m.tables[1]!;
    expect(key.rows.find((r) => r[0] === 'Buffer')![1]).toBe('5 working days');
    expect(key.rows.find((r) => r[0] === 'Internal deadline')![1]).toContain('2026');
    const ex = m.tables[2]!;
    expect(ex.title).toBe('Example: 1. A');
    expect(ex.rows.map((r) => r[0])).toEqual(['Planning', 'Tufting', 'Packing']);
    expect(ex.rows[1]![1]).toMatch(/= 3 d$/);
    expect(ex.rows[2]![4]).toMatch(/Tufting/);
    expect(m.fileName).toBe('WO-1_plan-method_2026-11-02.pdf');
  });
  it('a draft is worked out from the product routes; item order follows the WO rule', () => {
    const l = line(300);
    const m = doc(jo([{ ...l, steps: undefined }], { status: 'DRAFT', confirmedOn: undefined, itemOrderRule: undefined }));
    expect(m.meta.find((x) => x[0] === 'Status')![1]).toMatch(/draft/);
    expect(m.tables[2]!.rows.length).toBe(3);
    expect(m.tables[0]!.rows.find((r) => r[0] === 'Materials')![1]).toMatch(/proposed plan/);
    expect(doc(jo([line(300)])).tables[0]!.rows.find((r) => r[0] === 'Materials')![1]).toMatch(/not tracked/);
    const listed = doc(jo([line(300)], { itemOrderRule: undefined }));
    expect(listed.tables[0]!.rows.find((r) => r[0] === 'Items sharing a unit')![1]).toMatch(/order of the list/);
  });
  it('a draft waits for the materials to buy: planning end + materials benchmark, approx. (12 Dec 2026)', () => {
    const mdx = { ...md, rawMaterials: new Map([['yarn', { name: 'Yarn', baseUnit: 'kg', active: true }]]), boms: new Map([['a', { productId: 'a', notes: '', lines: [{ componentType: 'RAW_MATERIAL', componentId: 'yarn', qty: 1, unit: 'kg', wastagePct: 0, status: 'USER_PROVIDED', source: '' }] }]]) } as unknown as MasterData;
    const l = line(300);
    const draft = jo([{ ...l, steps: undefined }], { status: 'DRAFT', confirmedOn: undefined, itemOrderRule: undefined });
    const m = planMethodDoc({ jo: draft, md: mdx, processes, ctx: { ...ctx, md: mdx, planningDays: 1, materialsDays: 5 }, today: '2026-11-02', company: 'Co', generatedAt: 'x' });
    const ex = m.tables[2]!;
    expect(ex.rows.map((r) => r[0])).toEqual(['Planning', 'Materials ready', 'Tufting', 'Packing']);
    // WO date Mon 2 Nov, planning 1 working day -> 3 Nov; + 5 working days -> 9 Nov; tufting from then.
    expect(ex.rows[1]![3]).toBe('09 Nov 2026');
    expect(ex.rows[1]![4]).toMatch(/benchmark/);
    expect(ex.rows[2]![2]).toBe('09 Nov 2026'); // the engine's day boundary: a step starts on the day the one before finishes
    // Nothing to buy: no wait at all.
    expect(doc(draft).tables[2]!.rows.map((r) => r[0])).toEqual(['Planning', 'Tufting', 'Packing']);
  });
  it('the Planning benchmark and missing lead benchmarks are said in words', () => {
    const m = doc(jo([line(300)]));
    expect(m.tables[0]!.rows.find((r) => r[0] === 'Planning time')![1]).toMatch(/no target/);
    const tracked = doc(jo([line(300)], { materialDates: {} }));
    expect(tracked.tables[0]!.rows.find((r) => r[0] === 'Materials')![1]).toMatch(/to be confirmed/);
  });
});
