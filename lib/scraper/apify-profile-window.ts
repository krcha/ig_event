// Only the actor's final result can establish coverage. Earlier failed requests
// must be accounted for by a successful retry in the same single-profile run.
const retry = /^WARN\s+CheerioCrawler: Reclaiming failed request back to the list or queue\. (BLOCKED|Request got blocked\. Will retry with different session|Timeout awaiting 'request' for 30000ms)$/u;

export function confirmedEmptyProfileLog(log: string, handle: string, errors: unknown[] = []): boolean {
  if (!/^[a-z0-9_.]{1,30}$/.test(handle) || log.length > 65_536 || errors.length > 10) return false;
  const lines = log.split(/\r?\n/).map(line => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/, "").trim());
  const result = lines.findIndex(line => line.includes("NO RESULTS:"));
  const ownerIds = new Set<string>();
  const retries: string[] = [];
  let warnings = 0;
  let finished = -1;
  let total = 0;
  let statistics = -1;
  let done = -1;
  for (const [i, line] of lines.entries()) {
    if (/^WARN\s/.test(line)) {
      if (i >= result) return false;
      warnings++;
      const match = retry.exec(line);
      if (match) { retries.push(match[1]); continue; }
      // An already running queue item and unavailable pin metadata do not
      // hide posts. The actor explicitly defaults unknown pins to unpinned.
      if (/^WARN\s+RequestQueue\(\w+, no-name\): Queue head returned a request that is already in progress\?! \{"nextRequestId":"\w+","inProgress":true,"recentlyHandled":false\}$/u.test(line)) continue;
      if (/^WARN\s+profile-details: GridUI (?:did not answer, isPinned is false on this page|has no pin flag for a candidate, its isPinned is false) \{/.test(line) &&
          line.includes('"username":"' + handle + '"') && !/private|restricted|blocked|denied|unavailable/i.test(line)) continue;
      return false;
    }
    if (/\b(?:WARN|ERROR|FATAL)\s|\b(?:private|restricted|blocked|forbidden|unavailable)\b|not found|access denied|login required|rate limit|NO_DATA/i.test(line)) return false;
    if (line.includes("Resolved profile ID")) {
      const owner = line.match(/^INFO\s+Resolved profile ID from route definition \{"username":"([\w.]+)","profileId":"(\d+)"\}$/);
      if (i >= result || !owner || owner[1].toLowerCase() !== handle || (ownerIds.size && !retries.length)) return false;
      ownerIds.add(owner[2]);
    }
    if (line.includes("NO RESULTS:") && (i !== result || line.replace(/^INFO\s+/, "") !==
        `NO RESULTS: zero public posts for https://www.instagram.com/${handle}/ within the given requirements`)) return false;
    if (line.includes("Final request statistics:")) {
      if (statistics !== -1 || i <= result) return false;
      statistics = i;
    }
    if (line.includes("Finished! Total")) {
      const stats = line.match(/^INFO\s+[\w:.-]+\s+Finished! Total ([1-9]\d*) requests: (\d+) succeeded, 0 failed\. \{"terminal":true\}$/);
      if (finished !== -1 || !stats || stats[1] !== stats[2]) return false;
      total = Number(stats[1]);
      finished = i;
    }
    if (/^INFO\s+\[Status message\]: Scraper finished$/.test(line)) {
      if (done !== -1) return false;
      done = i;
    }
  }
  if (ownerIds.size !== 1 || result < 0 || finished <= result || done <= finished) return false;
  if (warnings && statistics < 0) return false;
  if (statistics >= 0) {
    if (statistics >= finished) return false;
    try {
      const stats = JSON.parse(lines[statistics].split("Final request statistics: ")[1]);
      if (stats.requestsFinished !== total || stats.requestsFailed !== 0 || stats.requestsTotal !== total ||
          !Array.isArray(stats.retryHistogram) || stats.retryHistogram.some((n: unknown) =>
            n !== null && (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)) ||
          stats.retryHistogram.reduce((n: number, count: number) => n + (count ?? 0), 0) !== total ||
          stats.retryHistogram.reduce((n: number, count: number, i: number) => n + i * (count ?? 0), 0) !== retries.length) return false;
    } catch { return false; }
  }
  for (const error of errors) {
    if (typeof error !== "string") return false;
    const first = error.split(/\r?\n/, 1)[0].replace(/^(?:Request)?Error: /, "");
    const index = retries.indexOf(first);
    if (index < 0) return false;
    retries.splice(index, 1);
  }
  return true;
}

export function restrictedProfileLog(log: string, handle: string): boolean {
  if (!/^[a-z0-9_.]{1,30}$/.test(handle) || log.length > 65_536) return false;
  const origin = '"origin":"https://www.instagram.com/' + handle + '/"';
  return log.split(/\r?\n/).some(line => line.includes("Profile is restricted, only its newest posts are reachable, finishing") &&
    line.includes(origin));
}
