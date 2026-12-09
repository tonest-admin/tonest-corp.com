import worker from './payout-worker.js';
Deno.serve((request:Request)=>worker.fetch(request,{SUPABASE_URL:Deno.env.get('SUPABASE_URL'),SUPABASE_ANON_KEY:Deno.env.get('SUPABASE_ANON_KEY'),SUPABASE_SERVICE_ROLE_KEY:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),TN_PAYOUT_SEAL_BASE64:Deno.env.get('TN_PAYOUT_SEAL_BASE64')}));
