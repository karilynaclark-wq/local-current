// Edge Function: delete-account
// Deletes all user data AND the Supabase Auth user record.
// Must be called with a valid user JWT — we extract the user id from it.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      },
    });
  }

  try {
    // Use the user's JWT to identify them
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } }
    );

    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
    }

    const userId = user.id;

    // Use service role for all deletions
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const must = (what: string, error: { message: string } | null) => {
      if (error) throw new Error(`${what}: ${error.message}`);
    };

    // Profile photos live in storage under <user id>/, not in the database.
    const { data: files, error: listErr } = await admin.storage.from('avatars').list(userId, { limit: 100 });
    must('photos', listErr);
    if (files?.length) {
      const { error } = await admin.storage.from('avatars').remove(files.map((f) => `${userId}/${f.name}`));
      must('photos', error);
    }

    // A business's events go first, while its name still exists: deleting an event
    // tells creators who have tickets (notify_event_cancelled).
    const { data: business } = await admin.from('businesses').select('id, business_name').eq('profile_id', userId).maybeSingle();
    const { data: profile } = await admin.from('profiles').select('full_name').eq('id', userId).maybeSingle();
    if (business) {
      const { error } = await admin.from('circuits').delete().eq('business_id', business.id);
      must('events', error);
    }

    // Deleting the login removes everything else: every table links back to it.
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    must('account', deleteError);

    // The admin activity feed keeps what happened, without the name. It only stores
    // names, so skip any that someone else on Local Current also uses.
    for (const [table, column, name] of [
      ['businesses', 'business_name', business?.business_name], ['profiles', 'full_name', profile?.full_name],
    ] as const) {
      if (!name) continue;
      const { count } = await admin.from(table).select('id', { count: 'exact', head: true }).eq(column, name);
      if (count) continue;
      const gone = { actor_name: 'Deleted account', meta: null };
      await admin.from('activity_log').update(gone).eq('actor_name', name);
      await admin.from('activity_log').update({ meta: null }).or(`meta->>creator.eq."${name.replace(/["\\]/g, '')}",meta->>business.eq."${name.replace(/["\\]/g, '')}"`);
    }

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  } catch (err: any) {
    console.error('delete-account:', err.message);
    return new Response(JSON.stringify({ error: err.message }), { status: 500 });
  }
});
