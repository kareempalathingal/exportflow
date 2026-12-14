/**
 * "How this plan is worked out" (confirmed 12 Dec 2026): a short, plain-language PDF next to the
 * plan PDFs on the WO page. Part 1 states the planning rules with the figures in use (calendar,
 * Settings benchmarks); part 2 walks through this WO: its key dates and one product's steps, each
 * with the reason for its dates. Built from the same plan as the plan PDFs, so it never drifts
 * from them. For superiors: simple wording, no formulas beyond "quantity ÷ output per day".
 */
import { workingDaysBetween } from '../calendar';
import { formatDay, type JobOrder } from '../jobOrders';
import { buildLineSteps, DEFAULT_PLANNING_DAYS, isBuiltIn, lineSchedule, MATERIALS_KEY, orderPlan, PLANNING_KEY, type PlanContext, type ScheduledStep } from '../route';
import { itemOrderRuleOf } from '../schedule';
import type { MasterData, Process } from '../masters';
import { safeFileName, woRef, type DocModel, type DocTable } from './model';

export interface MethodDocInput {
  jo: JobOrder;
  md: MasterData;
  processes: Map<string, Process>;
  ctx: PlanContext;
  today: string;
  company: string;
  generatedAt: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const days = (n: number) => `${n} working day${n === 1 ? '' : 's'}`;

/** Why a step has the dates it has, in one short phrase. */
function reason(s: ScheduledStep, prev: ScheduledStep | null, planningDays: number | null): string {
  const v = s.view;
  const st = v.step;
  if (st.key === PLANNING_KEY) return v.state === 'DONE' ? 'Plan confirmed on the date shown' : planningDays === null ? 'From the WO date until the plan is confirmed' : `From the WO date: ${days(planningDays)} allowed to confirm the plan`;
  if (v.state === 'DONE') return 'Done: actual dates';
  if (st.key === MATERIALS_KEY) return st.leadNote ? 'No arrival date entered yet: the materials benchmark is used (approx.)' : st.readyBy ? 'The last expected arrival date of the materials' : 'Arrival dates still to be entered';
  if (v.state === 'NOW') return v.queued ? 'Waiting: the unit is busy with another item of this order' : 'Running: started on the date shown';
  if (v.queued) return 'Waits for the unit: busy with another item of this order';
  if (st.plannedDays === null) return 'Time not known yet: this and later dates are to be confirmed';
  if (st.readyBy) return st.estimated ? "Supplier's date not entered: the purchase benchmark is used (approx.)" : "Until the supplier's / vendor's promised date";
  if (st.passThrough) return 'Goes together with the step before (no time of its own)';
  const p = prev?.view.step;
  if (!p || p.key === PLANNING_KEY) return 'Starts when the plan is confirmed';
  if (p.key === MATERIALS_KEY) return 'Starts when the materials are ready';
  if (st.outside) return "Outside work: the vendor's time at the known rate (no promised date yet)";
  if (st.outsideOf) return `Lands back after the work at the vendor`;
  if (st.waitAll) return `Starts after ${p.label} has finished the whole quantity`;
  if (s.start && prev?.finish && s.start < prev.finish) return `Starts once ${p.label} has made one day's work (overlap)`;
  return `Starts after ${p.label}`;
}

export function planMethodDoc(input: MethodDocInput): DocModel {
  const { jo, md, ctx, today } = input;
  const cal = ctx.cal;
  const draft = jo.status === 'DRAFT';
  const order: JobOrder = draft ? { ...jo, lines: jo.lines.map((l) => (l.steps?.length ? l : { ...l, steps: buildLineSteps(l, md, input.processes) })) } : jo;
  const plan = orderPlan(order, today, ctx);
  const rule = itemOrderRuleOf(order);
  const holidays = Object.keys(cal.holidays ?? {}).filter((d) => d >= jo.receivedDate && d <= jo.deliveryDate).length;
  const off = (cal.weeklyOff ?? []).map((d) => WEEKDAYS[d]).filter(Boolean).join(' and ') || 'none';
  const planning = ctx.planningDays === undefined ? DEFAULT_PLANNING_DAYS : ctx.planningDays;

  // Part 1: the rules, with the figures in use.
  const rules: [string, string][] = [
    ['Working days', `Only working days are counted. Weekly off: ${off}. Company holidays entered in the calendar are skipped too${holidays ? ` (${holidays} fall within this order)` : ''}.`],
    ['Internal deadline', 'The time from the WO date to the cargo ready date is the order period. 10% of it (rounded up, at least 1 working day) is kept as a buffer. Production must finish by the internal deadline, so a delay can still be absorbed before cargo ready.'],
    ['Planning time', planning === null ? 'The time from the WO date to the confirmed plan is counted; no target is set.' : `The plan is expected to be confirmed within ${days(planning)} of the WO date.`],
    ['Materials', !draft && !jo.materialDates
      ? 'Material arrivals are not tracked on this order (confirmed before tracking began), so its plan assumes the materials were there at confirmation.'
      : `Production starts when the raw materials have landed. When no arrival date is entered yet, ${ctx.materialsDays ? `${days(ctx.materialsDays)} after the plan is confirmed is assumed and marked "approx."` : 'the dates stay "to be confirmed"'}${draft ? ' (for this proposed plan: counted from the day the plan is expected to be confirmed)' : ''}. Products made only from stock do not wait.`],
    ['Steps of each product', 'The steps come from the product\'s route, made parts first (for example the base mat before the mat). Only the quantity still to be made is planned: stock set aside for the order is left out.'],
    ['Time of a step', 'Quantity ÷ output per working day (plus any fixed days, such as drying). The output figures are the company figures known so far; figures still to be confirmed are marked.'],
    ['Steps overlap', "A step can start once the step before has made one day's work of it, as in the company plans, and it ends no earlier than one day after the step before. Steps that need the whole quantity first (for example outside work) wait for it."],
    ['Items sharing a unit', rule === 'PRIORITY' ? 'Items of this order that need the same unit at the same time go in this order: items marked Rush first, then the item with more work still to follow, then the order of the list. A unit never waits idle for a more urgent item.' : 'Items of this order that need the same unit go in the order of the list.'],
    ['Outside work and purchases', `Outside work lasts until the vendor's promised date; bought items until the supplier's date${ctx.purchaseDays ? `, or ${days(ctx.purchaseDays)} after ordering when no date is given (marked "approx.")` : ''}.`],
    ['What is already done', 'Finished steps keep their real dates. A step not started yet is never planned before today, so the plan moves on by itself when work is late.'],
    ['Limits', 'Each order is planned as if it were the only one in the factory: other orders sharing the same machines are not counted yet. Breakdowns, power cuts and absence are not planned in. The plan is worked out again every time it is opened, with the latest data.'],
  ];
  const ruleTable: DocTable = { title: 'Part 1 · How every plan is worked out', columns: [{ label: 'Topic' }, { label: 'Rule' }], rows: rules.map(([a, b]) => [a, b]), empty: '', noHead: true };

  // Part 2: this order.
  const ready = plan.itemOrder.ready ?? null;
  const spare = ready ? workingDaysBetween(ready, jo.deadline.internalDeadline, cal) : null;
  const keyRows: string[][] = [
    ['WO date', formatDay(jo.receivedDate), 'The order clock starts here'],
    ['Cargo ready', formatDay(jo.deliveryDate), 'From the WO'],
    ['Order period', days(jo.deadline.orderPeriodDays), 'Working days from the WO date to cargo ready'],
    ['Buffer', days(jo.deadline.bufferDays), '10% of the order period, rounded up'],
    ['Internal deadline', formatDay(jo.deadline.internalDeadline), 'Cargo ready minus the buffer'],
    ['Production ready', ready ? formatDay(ready) : 'to be confirmed', ready ? 'The last product\'s last step in this plan' : 'A step without a time or date is still open'],
    ['Spare before the internal deadline', spare === null ? 'to be confirmed' : spare >= 0 ? days(spare) : `${days(-spare)} late`, 'Ready date compared with the internal deadline'],
  ];
  const keyTable: DocTable = { title: `Part 2 · This order: ${woRef(jo.joNumber)}`, columns: [{ label: 'Date' }, { label: 'Value' }, { label: 'How' }], rows: keyRows, empty: '' };

  // The example: the product with the most steps (the first one on a tie).
  const lines = plan.lines.filter(({ lp }) => lp.steps.length > 0);
  const pick = lines.reduce<(typeof lines)[number] | null>((best, x) => (!best || x.lp.steps.length > best.lp.steps.length ? x : best), null);
  const tables: DocTable[] = [ruleTable, keyTable];
  if (pick) {
    const n = jo.lines.findIndex((l) => l.id === pick.line.id) + 1;
    const name = md.products.get(pick.line.productId)?.name ?? 'Product';
    const sched = lineSchedule(pick.lp, today, cal);
    let prev: ScheduledStep | null = null;
    const rows = sched.map((s) => {
      const st = s.view.step;
      const time = isBuiltIn(st) || st.passThrough ? '—' : st.basis ? `${st.basis} = ${st.plannedDays ?? '?'} d` : st.plannedDays !== null ? `${st.plannedDays} d` : 'to be confirmed';
      const row = [st.label, time, s.start ? formatDay(s.start) : '—', s.finish ? formatDay(s.finish) : '—', reason(s, prev, planning)];
      prev = s;
      return row;
    });
    tables.push({ title: `Example: ${n}. ${name}`, columns: [{ label: 'Step' }, { label: 'Time' }, { label: 'Start' }, { label: 'Finish' }, { label: 'Why these dates' }], rows, empty: 'No steps yet.' });
  }

  return {
    title: 'How this plan is worked out',
    reference: woRef(jo.joNumber),
    referenceStrong: true,
    company: input.company,
    meta: [
      ['Customer', jo.customerName || '—'],
      ['Status', draft ? 'Proposed plan (draft)' : 'Plan as of today'],
      ['Date', formatDay(today)],
    ],
    tables,
    notes: [
      'Every date in the plan comes from the rules above and the figures recorded for this order; nothing is filled in by guess. Dates marked "approx." use a planning benchmark until the real date is known.',
      'The other products of the order follow the same rules; their steps are in the plan PDF.',
    ],
    provisional: false,
    provisionalReasons: [],
    generatedAt: input.generatedAt,
    fileName: `${safeFileName(jo.joNumber)}_plan-method_${today}.pdf`,
  };
}
