// DOORS private engine - single edge function behind the studio.
// Invoked by the frontend via supabase.functions.invoke('doors-engine', { body: { action, payload } }).
// Auth model: the caller's JWT identifies the user; team membership (doors_team)
// gates every action except whoami. Data access uses a secret key, so
// this function is the ONLY writer to the studio-managed tables.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;

// Supabase hands a function its new-style keys as one JSON list, by name. This function has its own
// secret key, 'doors_engine', so it can be replaced without touching anything else. Until that key
// exists the project's 'default' key is used, and failing that the single-key setting used before.
const SECRET_KEY_NAME = 'doors_engine';
const pickKey = (list: string, single: string, ...names: string[]): string => {
  let keys: Record<string, unknown> = {};
  try {
    keys = JSON.parse(Deno.env.get(list) ?? '{}') ?? {};
  } catch {
    console.error(`doors-engine: ${list} is not readable`); // the reason could quote a key, so it is not logged
  }
  for (const name of names) if (typeof keys[name] === 'string' && keys[name]) return keys[name] as string;
  return Deno.env.get(single)!;
};
const PUBLIC_KEY = pickKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY', 'default');
const SERVICE_KEY = pickKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY', SECRET_KEY_NAME, 'default');

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// The caller gets a plain sentence. The database's own words name tables, columns and sometimes
// a person's details, so they are never sent out, and only the error code reaches the log.
const NOT_SAVED = 'That change was not saved. Please try again.';
const TEAM_ROLES = ['admin', 'agent'];
const DUPLICATE = '23505'; // Postgres: a unique value is already in use

const noteFailure = (what: string, error: { code?: string }) =>
  console.error(`doors-engine ${what} failed: ${error.code || 'no code'}`);

const refused = (action: string, error: { code?: string }, text = NOT_SAVED, status = 400) => {
  noteFailure(action, error);
  return json({ error: text }, status);
};

const serverError = () =>
  json({ error: 'server_error', message: 'Something went wrong. Please try again.' }, 500);

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  let doing = 'request';
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    // Identify the caller from their JWT.
    const userClient = createClient(SUPABASE_URL, PUBLIC_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData } = await userClient.auth.getUser();
    const user = userData?.user ?? null;

    const { action, payload = {} } = await req.json().catch(() => ({ action: null }));
    if (!action) return json({ error: 'no_action' }, 400);

    if (!user) return json({ error: 'not_authenticated' }, 401);
    // For the log. The caller chooses this text, so only a plain action name is kept.
    if (/^[a-z_]{1,40}$/.test(action)) doing = action;

    // Resolve team membership on the signed-in account ONLY. Matching on email let anyone who
    // signed up with a listed address claim that row, and sign-up does not prove the address
    // (Kamb launch gate INC-01, 10/12/2026). A row is linked to an account when it is added.
    const { data: teamRow, error: teamErr } = await admin
      .from('doors_team')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle();

    if (teamErr) {
      noteFailure('team lookup', teamErr);
      return serverError();
    }

    const isTeam = !!teamRow;
    const isAdmin = teamRow?.role === 'admin';

    if (action === 'whoami') return json({ is_team: isTeam });

    if (!isTeam) return json({ error: 'not_team' }, 403);

    const requireAdmin = () => {
      if (!isAdmin) throw new Error('not_admin');
    };

    switch (action) {
      case 'overview': {
        const [properties, settings, team, requests, outreach, buyers, introductions, enquiries] = await Promise.all([
          admin.from('doors_properties').select('*').order('created_at', { ascending: false }),
          admin.from('doors_settings').select('*').eq('id', 1).maybeSingle(),
          admin.from('doors_team').select('*').order('created_at', { ascending: true }),
          admin.from('doors_viewing_requests').select('*').order('created_at', { ascending: false }),
          admin.from('doors_outreach').select('*').order('created_at', { ascending: false }),
          admin.from('profiles').select('*').order('created_at', { ascending: false }),
          admin.from('doors_private_introductions').select('*'),
          admin.from('doors_enquiries').select('*').order('created_at', { ascending: false }),
        ]);
        // An empty list must mean there is nothing there, never that the read failed.
        const reads = { properties, settings, team, requests, outreach, buyers, introductions, enquiries };
        const failed = Object.entries(reads).filter(([, read]) => read.error);
        for (const [name, read] of failed) noteFailure(`overview, reading ${name},`, read.error!);
        if (failed.length) return serverError();
        return json({
          me: { id: teamRow.id, full_name: teamRow.full_name, email: teamRow.email, role: teamRow.role },
          isAdmin,
          properties: properties.data ?? [],
          settings: settings.data ?? { id: 1, mandate_marketing_unlocked: false },
          team: team.data ?? [],
          requests: requests.data ?? [],
          outreach: outreach.data ?? [],
          buyers: buyers.data ?? [],
          introductions: introductions.data ?? [],
          enquiries: enquiries.data ?? [],
        });
      }

      case 'update_enquiry': {
        const STATUSES = ['new', 'contacted', 'in_progress', 'closed', 'staff'];
        const row: Record<string, unknown> = {};
        if (payload.status !== undefined) {
          if (!STATUSES.includes(payload.status)) return json({ error: 'bad_status' }, 400);
          row.status = payload.status;
          row.handled_at = payload.status === 'new' ? null : new Date().toISOString();
        }
        if (payload.owner_id !== undefined) row.owner_id = payload.owner_id || null;
        if (payload.team_note !== undefined) row.team_note = payload.team_note || null;
        if (!Object.keys(row).length) return json({ error: 'nothing_to_update' }, 400);
        const { error } = await admin.from('doors_enquiries').update(row).eq('id', payload.id);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'save_property': {
        const p = payload.property ?? {};
        const row: Record<string, unknown> = {
          ref: p.ref, title: p.title, area: p.area, price_band: p.price_band,
          exact_price: p.exact_price ?? null, address: p.address ?? null,
          size_sqm: p.size_sqm ?? null, erf_sqm: p.erf_sqm ?? null,
          bedrooms: p.bedrooms ?? null, bathrooms: p.bathrooms ?? null,
          summary: p.summary ?? null, image_url: p.image_url ?? null, video_url: p.video_url ?? null,
          character: p.character ?? null, gallery: p.gallery ?? null, specifics: p.specifics ?? null,
          discretion_level: p.discretion_level ?? 'public-curated',
          pipeline_stage: p.pipeline_stage ?? 'mandate_won',
          status: p.status ?? 'active',
          is_published: p.is_published ?? false,
          is_demo: p.is_demo ?? false,
          owner_id: p.owner_id ?? null,
        };
        if (p.id) {
          const { error } = await admin.from('doors_properties').update(row).eq('id', p.id);
          if (error) return refused(action, error, error.code === DUPLICATE ? 'Another home already uses that reference.' : NOT_SAVED);
        } else {
          const { error } = await admin.from('doors_properties').insert(row);
          if (error) return refused(action, error, error.code === DUPLICATE ? 'Another home already uses that reference.' : NOT_SAVED);
        }
        return json({ ok: true });
      }

      case 'delete_property': {
        const { error } = await admin.from('doors_properties').delete().eq('id', payload.id);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'update_pipeline': {
        const { error } = await admin.from('doors_properties').update({ pipeline_stage: payload.stage }).eq('id', payload.id);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'make_introduction': {
        const { error } = await admin.from('doors_private_introductions')
          .upsert({ user_id: payload.user_id, property_ref: payload.property_ref }, { onConflict: 'user_id,property_ref' });
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'remove_introduction': {
        const { error } = await admin.from('doors_private_introductions').delete()
          .eq('user_id', payload.user_id).eq('property_ref', payload.property_ref);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'update_request': {
        const { error } = await admin.from('doors_viewing_requests').update({ status: payload.status }).eq('id', payload.id);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'create_outreach': {
        const { error } = await admin.from('doors_outreach').insert({
          property_ref: payload.property_ref ?? null,
          kind: payload.kind ?? 'editorial',
          title: payload.title ?? null,
          audience_note: payload.audience_note ?? null,
          status: 'draft',
        });
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'update_outreach_status': {
        const { error } = await admin.from('doors_outreach').update({ status: payload.status }).eq('id', payload.id);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'toggle_marketing': {
        requireAdmin();
        const { error } = await admin.from('doors_settings')
          .update({ mandate_marketing_unlocked: !!payload.unlocked, ffc_reference: payload.ffc_reference ?? null, updated_at: new Date().toISOString() })
          .eq('id', 1);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      case 'add_team': {
        requireAdmin();
        // The person creates their account first (Create Account on the site); the admin then
        // adds them, and the row is linked to that account here, never claimed later by email.
        const role = payload.role ?? 'agent';
        if (!TEAM_ROLES.includes(role)) return json({ error: 'bad_role' }, 400);
        const wanted = String(payload.email ?? '').trim().toLowerCase();
        if (!wanted) return json({ error: 'email_required' }, 400);
        let account: { id: string } | null = null;
        for (let page = 1; page <= 20 && !account; page++) {
          const { data: list, error: listErr } = await admin.auth.admin.listUsers({ page, perPage: 200 });
          if (listErr) return refused(action, listErr, NOT_SAVED, 500);
          account = list.users.find((u) => (u.email ?? '').toLowerCase() === wanted) ?? null;
          if (list.users.length < 200) break;
        }
        if (!account) return json({ error: 'No account uses that email yet. Ask them to create an account on the site first, then add them.' }, 400);
        const { error } = await admin.from('doors_team').insert({
          email: wanted, user_id: account.id, full_name: payload.full_name ?? null, role,
        });
        if (error) return refused(action, error, error.code === DUPLICATE ? 'That person is already on the team.' : NOT_SAVED);
        return json({ ok: true });
      }

      case 'remove_team': {
        requireAdmin();
        if (payload.id === teamRow.id) return json({ error: 'cannot_remove_self' }, 400);
        const { error } = await admin.from('doors_team').delete().eq('id', payload.id);
        if (error) return refused(action, error);
        return json({ ok: true });
      }

      default:
        return json({ error: 'unknown_action' }, 400);
    }
  } catch (e) {
    if (e instanceof Error && e.message === 'not_admin') return json({ error: 'not_admin' }, 403);
    console.error(`doors-engine ${doing} crashed: ${e instanceof Error ? e.name : 'unknown'}`);
    return serverError();
  }
});
