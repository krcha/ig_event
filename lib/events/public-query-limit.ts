import "server-only";

// Cancel the transport before releasing its slot, including when a caller
// already has its own cancellation signal.
export const fetchPublicQuery: typeof fetch = (input, init) => {
  const deadline = AbortSignal.timeout(12_000);
  const upstream = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = upstream ? AbortSignal.any([upstream, deadline]) : deadline;
  return fetch(input, { ...init, signal });
};

// Route chunks in the same Next process share the budget. Keep a slot and
// some waiting room for near-term calendar reads during distant-date crawls.
const MAX_ACTIVE = 4;
const MAX_PENDING = 32;
type Waiter = { priority: boolean; enter: () => void };
type Budget = { active: number; ordinary: number; waiting: Waiter[] };
const key = Symbol.for("eventzeka.public-query-budget.v1");
const shared = globalThis as typeof globalThis & { [key]?: Budget };
const budget: Budget = shared[key] ??= { active: 0, ordinary: 0, waiting: [] };

function available(priority: boolean) {
  return budget.active < MAX_ACTIVE && (priority || budget.ordinary < MAX_ACTIVE - 1);
}

function reserve(priority: boolean) {
  budget.active++;
  if (!priority) budget.ordinary++;
}

function waitForSlot(priority: boolean) {
  if (budget.waiting.length >= (priority ? MAX_PENDING : MAX_PENDING - 8)) {
    throw new Error("Public event queries are busy.");
  }
  return new Promise<void>((resolve, reject) => {
    const waiter = {
      priority,
      enter() {
        clearTimeout(timeout);
        reserve(priority);
        resolve();
      },
    };
    const timeout = setTimeout(() => {
      const index = budget.waiting.indexOf(waiter);
      if (index !== -1) budget.waiting.splice(index, 1);
      reject(new Error("Public event queries are busy."));
    }, 8_000);
    budget.waiting.push(waiter);
  });
}

// For idempotent public queries only. Keep the slot through short backoffs
// so a saturated backend does not get a fresh burst from queued callers.
export async function runPublicEventRead<T>(read: () => Promise<T>, priority = false): Promise<T> {
  if (available(priority)) reserve(priority);
  else await waitForSlot(priority);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await read();
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        // A deadline can expire during a cold database read even without a
        // saturation response. Give a foreground query one more attempt in
        // the same slot. Never replay an explicit cancellation.
        const retryable = error.name === "TimeoutError"
          ? priority && attempt === 0
          : error.name !== "AbortError" && attempt < 2 &&
            /\b(?:TooManyConcurrentRequests|ExpiredInQueue)\b/.test(error.message);
        if (!retryable) throw error;
        const base = attempt === 0 ? 120 : 360;
        await new Promise(resolve => setTimeout(resolve, base + Math.floor(Math.random() * base)));
      }
    }
  } finally {
    budget.active--;
    if (!priority) budget.ordinary--;
    const next = budget.waiting.findIndex(waiter => available(waiter.priority));
    if (next !== -1) budget.waiting.splice(next, 1)[0].enter();
  }
}
