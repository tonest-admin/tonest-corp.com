import {tsMs} from './rounds.mjs';

function track(row, camp, routes) {
  const codes = new Set(routes.map(v => String(v).toUpperCase().replace(/[^0-9A-Z가-힣]/g, '')).filter(Boolean));
  return {row, camp, codes, key:JSON.stringify([camp, [...codes].sort()])};
}

function indexTracks(tracks) {
  const sets = new Map(), owners = new Map();
  for (const item of tracks) {
    // null means contested. Include identified workers in the ambiguity check.
    sets.set(item.key, sets.has(item.key) ? null : item);
    if (!owners.has(item.camp)) owners.set(item.camp, new Map());
    const byCode = owners.get(item.camp);
    for (const code of item.codes) byCode.set(code, byCode.has(code) ? null : item);
  }
  return {sets, owners};
}

// The incoming row objects, never their arrival order, identify the result.
// A failed request isn't a snapshot. Only look back to the last committed one.
export function matchAnonymousTracks(previous, incoming, batch, now) {
  const matches = new Map(), reserved = new Set();
  const snapshot = tsMs(batch.last_successful_snapshot_at || batch.last_polled_at);
  const at = tsMs(now);
  if (!Number.isFinite(snapshot) || !(at > snapshot)) return matches;
  const old = previous.filter(p => p.batch_id === batch.id && p.wave === batch.wave
    && p.schedule_date === batch.schedule_date && p.meta_work_date === batch.meta_work_date
    && Math.abs(tsMs(p.last_seen_at) - snapshot) <= 15000 && tsMs(p.last_seen_at) < at)
    .map(p => track(p, p.camp_code, p.actual_routes || []));
  const fresh = incoming.map(q => track(q, q.camp, q.routes));
  const before = indexTracks(old), after = indexTracks(fresh);
  function pair(a, b) {
    const p = a.row, q = b.row;
    if (!q.anonymous || !a.camp || a.camp === 'META_UNMAPPED' || a.camp !== b.camp ||
        p.driver_pk != null || p.coupang_id || p.driver_name ||
        !/(^|\|)(anon|fallback):/.test(p.meta_worker_key || '') ||
        reserved.has(p.meta_worker_key) || !(Number(p.delivery_completed || 0) <= q.completed)) return;
    matches.set(q, p);
    reserved.add(p.meta_worker_key);
  }
  // Two distinct drivers can share a subroute. Prefer unique full sets, even
  // after an outage, if there has been no intervening successful snapshot.
  for (const b of fresh) {
    const a = before.sets.get(b.key);
    if (a && b.codes.size && after.sets.get(b.key) === b) pair(a, b);
  }
  if (at - snapshot > 600000) return matches;

  // For changing sets require a route exclusive to both sides. Never choose
  // between a split and a merge by count, response order or name similarity.
  const successors = new Map(), predecessors = new Map();
  for (const b of fresh) {
    const owners = before.owners.get(b.camp);
    if (!owners || matches.has(b.row)) continue;
    for (const code of b.codes) {
      const a = owners.get(code);
      if (!a || reserved.has(a.row.meta_worker_key) || after.owners.get(b.camp).get(code) !== b) continue;
      if (!successors.has(a)) successors.set(a, new Set());
      if (!predecessors.has(b)) predecessors.set(b, new Set());
      successors.get(a).add(b);
      predecessors.get(b).add(a);
    }
  }
  for (const [b, sources] of predecessors) {
    if (sources.size !== 1) continue;
    const [a] = sources;
    if (successors.get(a).size !== 1) continue;
    const overlap = [...a.codes].filter(code => b.codes.has(code)).length;
    if (overlap * 2 > Math.min(a.codes.size, b.codes.size)) pair(a, b);
  }
  return matches;
}
