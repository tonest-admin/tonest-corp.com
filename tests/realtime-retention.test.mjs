import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const w=readFileSync(new URL('../workers/meta-collector/entry.js',import.meta.url),'utf8');
const sql=readFileSync(new URL('../database/realtime-retention-v2.sql',import.meta.url),'utf8');
test('collector uses upsert not minute history insert and waits for verified rounds',()=>{assert.match(w,/sbUpsert\(env,'meta_realtime_current',rows,'batch_id,meta_worker_key'\)/);assert.match(w,/stable>=2 && metricsCloseReached/);assert.match(w,/activeRows\.every/);assert.doesNotMatch(w,/sb(?:Post|Upsert)\(env,\s*['"]meta_realtime_history/);});
test('maintenance isolates recovery archive and bounded prune',()=>{assert.match(w,/tn_finalize_ready_realtime_batches/);assert.match(w,/tn_archive_expired_realtime_batches',\{p_limit:1\}/);assert.match(w,/tn_prune_finalized_realtime_history',\{p_limit:5000\}/);assert.doesNotMatch(w,/rpc\/tn_compact_realtime_history/);});
test('SQL guards history deletion by final identity and date',()=>{assert.match(sql,/f.last_seen_at>=h.sampled_at/);assert.match(sql,/f.schedule_date=h.schedule_date AND f.wave=h.wave/);assert.match(sql,/m.id=p.final_id/);assert.match(sql,/stable_complete_poll_count,0\)<2/);});
