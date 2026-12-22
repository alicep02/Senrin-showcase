-- From migration 0005: count and record each AI call in one locked step.

-- Records a call before the model is asked, if the user has one left.
-- Returns the new row's id, or null when the limit is reached. The lock makes
-- a user's parallel requests take turns, so each sees the others' rows.
create function public.reserve_ai_call(p_user uuid, p_kind text, p_phase text, p_limit integer, p_since timestamptz)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  if ai_calls_used(p_user, p_phase, p_since) >= p_limit then
    return null;
  end if;
  insert into ai_calls (user_id, kind, phase, model) values (p_user, p_kind, p_phase, 'pending')
  returning id into new_id;
  return new_id;
end
$$;

-- Only the server can call it.
revoke execute on function public.reserve_ai_call(uuid, text, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.reserve_ai_call(uuid, text, text, integer, timestamptz) to service_role;
