// MAROOWELL realtime lifecycle, adapted for TO:NEST's three night rounds.
// Timestamps without an offset are KST database timestamps, never UTC.
export const expectedRounds = batch => String(batch?.wave || '').toUpperCase() === 'WAVE1' ? 3 : 2;
export function tsMs(value) {
  if (!value) return NaN;
  const s = String(value).replace(' ', 'T');
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}+09:00`);
}
export const kstIso = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, -1);
const n = value => Math.max(0, Number(value) || 0);
function roundFields(prev, round) {
  return {
    scan: prev?.[`round${round}_scan_started_at`] || (round === 1 ? prev?.scan_started_at : null) || null,
    delivery: prev?.[`round${round}_delivery_started_at`] || (round === 1 ? prev?.delivery_started_at : null) || null,
    completed: prev?.[`round${round}_completed_at`] || null,
    detected: prev?.[`round${round}_completion_detected_at`] || null,
    method: prev?.[`round${round}_completion_method`] || null
  };
}
export function advanceProgress(prev, d, ret, fb, batch, now) {
  const expRounds = expectedRounds(batch), night = expRounds === 3;
  const pairs = [
    [prev?.delivery_assigned, d.assigned], [prev?.delivery_scanned, d.scanned],
    [prev?.delivery_completed, d.completed], [prev?.delivery_impossible, d.impossible],
    [prev?.delivery_pdd_miss, d.pdd], [prev?.delivery_total, d.total],
    [prev?.freshbag_pending, fb.pending], [prev?.freshbag_collected, fb.collected],
    [prev?.freshbag_uncollected, fb.uncollected]
  ];
  if (!night) pairs.push([prev?.return_pending,ret?.pending], [prev?.return_collected,ret?.collected],
    [prev?.return_uncollected_raw,ret?.rawUn], [prev?.return_absent_raw,ret?.rawAbsent]);
  const changed = !prev || pairs.some(([a,b]) => n(a) !== n(b));
  // Assigned volume is a plan. Count scans as they enter the scanned pool,
  // including a net increase while deliveries leave it in the same sample.
  const completed = n(d.completed), priorDone = n(prev?.delivery_completed);
  const deliveryMoved = !!prev && completed > priorDone;
  const scanDelta = n(d.scanned) - n(prev?.delivery_scanned);
  const scanMoved = scanDelta > 0 ||
    (deliveryMoved && n(d.scanned) > 0 && scanDelta + completed - priorDone > 0);
  const rounds = {1:roundFields(prev,1),2:roundFields(prev,2),3:roundFields(prev,3)};
  let currentRound = Math.max(1, Math.min(expRounds, n(prev?.current_round) || 1));
  const lastProgressAt = changed ? now : (prev?.last_progress_at || now);
  const lastScanActivityAt = scanMoved ? now : (prev?.last_scan_activity_at || null);
  const nowMs = tsMs(now), minute = 60000;
  const elapsed = since => Math.max(0, (nowMs - tsMs(since)) / minute) || 0;
  const state = prev?.round_tracking ?? prev?.raw_payload?.round_tracking;
  const previousRound = rounds[currentRound];
  const tracking = state?.round === currentRound ? state : {};
  // Delivery silence is separate from total inactivity. Assignments, return
  // changes and a rescan must not move the last actual delivery forward.
  let lastDelivery = tracking.last_delivery_at ||
    (previousRound.delivery ? (prev.last_progress_at || previousRound.delivery) : null);
  let rescan = tracking.rescan_at || null;
  let advanced = false;
  // Joining a run already in progress does not reveal its first scan/delivery.
  if (!prev && completed > 0) lastDelivery = now;
  if (currentRound === 1 && !rounds[1].scan && scanMoved && priorDone === 0 && (!completed || prev)) {
    rounds[1].scan = now;
  }
  if (prev && lastDelivery && currentRound < expRounds) {
    if (scanMoved && !rescan) rescan = now;
    // Remember the start of a scan run that straddles the idle threshold.
    // If deliveries resume before 30 minutes, discard the tentative boundary.
    const idle = elapsed(lastDelivery) >= 30;
    // A jump in deliveries across a collection gap cannot prove silence.
    if (!previousRound.completed && idle && !deliveryMoved) {
      previousRound.completed = kstIso(tsMs(lastDelivery) + minute);
      previousRound.detected = now;
      previousRound.method = 'idle_30m';
    }
    if (previousRound.completed && rescan && (scanMoved || !deliveryMoved)) {
      currentRound++;
      advanced = true;
      rounds[currentRound].scan = rescan;
      lastDelivery = null;
      rescan = null;
    } else if (deliveryMoved) {
      // Continued deliveries without a new scan belong to the same run.
      previousRound.completed = previousRound.detected = previousRound.method = null;
      rescan = null;
    }
  }
  const round = rounds[currentRound];
  if (deliveryMoved) {
    if (!lastDelivery) round.delivery ||= now;
    lastDelivery = now;
    rescan = null;
  }
  const deliveryRemaining = n(d.scanned), returnRemaining = night ? 0 : n(ret?.pending);
  const freshbagRemaining = n(fb.pending), totalRemaining = deliveryRemaining+returnRemaining+freshbagRemaining;
  const deliveryDone = n(d.total) > 0 && deliveryRemaining === 0;
  const returnDone = returnRemaining === 0, freshbagDone = freshbagRemaining === 0;
  const finalRoundReady = currentRound === expRounds && !!round.delivery;
  const pendingIncreased = scanDelta > 0 || freshbagRemaining > n(prev?.freshbag_pending)
    || (!night && returnRemaining > n(prev?.return_pending));
  const reopened = !!prev?.work_completed_at &&
    (advanced || !finalRoundReady || scanMoved || pendingIncreased || (!night && changed));
  if (finalRoundReady && (reopened || pendingIncreased || scanMoved)) {
    round.completed = round.detected = round.method = null;
  }

  const candidate = deliveryDone && returnDone && freshbagDone && !!lastDelivery &&
    !advanced && !scanMoved && !pendingIncreased && !reopened;
  const priorCandidate = prev?.exact_complete_candidate_at;
  const validPrior = !!priorCandidate && tsMs(priorCandidate) >= tsMs(lastDelivery)
    && tsMs(priorCandidate) <= tsMs(prev.last_seen_at);
  const exactCandidate = candidate ? (validPrior ? priorCandidate : now) : null;
  const exactConfirmed = candidate && validPrior && nowMs > tsMs(prev.last_seen_at);
  if (currentRound < expRounds && exactConfirmed && !round.completed) {
    round.completed = priorCandidate;
    round.detected = now;
    round.method = 'round_exact_2poll';
  }

  const staleTailConfirmed = finalRoundReady && deliveryRemaining <= 2 && returnRemaining <= 2
    && freshbagRemaining <= 2 && elapsed(lastProgressAt) >= (night ? 30 : 60);
  let workCompletedAt = reopened ? null : (prev?.work_completed_at || null);
  let completionMethod = reopened ? null : (prev?.completion_method || null);
  let completionDetectedAt = reopened ? null : (prev?.completion_detected_at || null);
  if (!reopened && !workCompletedAt && finalRoundReady && (exactConfirmed || staleTailConfirmed)) {
    workCompletedAt = exactConfirmed ? priorCandidate : night ? kstIso(tsMs(lastProgressAt)+minute) : lastProgressAt;
    completionMethod = exactConfirmed ? 'exact_2poll' : night ? 'stale_tail_30m' : 'stale_tail_60m';
    completionDetectedAt = now;
  }
  if (workCompletedAt) {
    round.completed ||= workCompletedAt;
    round.detected ||= completionDetectedAt;
    round.method ||= completionMethod;
  }
  return {expRounds,currentRound,rounds,lastProgressAt,lastScanActivityAt,exactCandidate,
    roundTracking:{round:currentRound,last_delivery_at:lastDelivery,rescan_at:rescan},
    workCompletedAt,completionMethod,completionDetectedAt,deliveryDone,returnDone,freshbagDone,
    totalRemaining,reopenedByScan:reopened};
}
