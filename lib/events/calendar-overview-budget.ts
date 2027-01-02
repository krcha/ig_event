import "server-only";

const MAX_WAITERS = 64;
type Lane = { busy: boolean; waiters: Array<() => void> };
const budgetKey = Symbol.for("eventzeka.calendar-overview-budget.v2");
const lanes = (globalThis as typeof globalThis & {
  [budgetKey]?: { shared: Lane; week: Lane };
})[budgetKey] ??= { shared: { busy: false, waiters: [] }, week: { busy: false, waiters: [] } };

// Months keep one serial stream. A week can load a second independent day
// even during a month scan. All requests in the process share both slots.
export async function runCalendarOverviewRead<T>(read: () => Promise<T>, lane: keyof typeof lanes = "shared"): Promise<T> {
  const slot = lanes[lane];
  if (slot.busy) {
    if (lanes.shared.waiters.length + lanes.week.waiters.length >= MAX_WAITERS) throw new Error("Calendar counts are busy.");
    await new Promise<void>(resolve => slot.waiters.push(resolve));
  } else {
    slot.busy = true;
  }
  try {
    return await read();
  } finally {
    const next = slot.waiters.shift();
    if (next) next();
    else slot.busy = false;
  }
}
