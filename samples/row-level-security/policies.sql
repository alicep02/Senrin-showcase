-- From migrations 0001 and 0008: the 5-goal limit, and the policies on goals, habits and check-ins.

-- Locking the quarter row makes parallel inserts take turns, so each count sees the others' rows.
create or replace function public.enforce_goal_limit() returns trigger
language plpgsql as $$
begin
  perform 1 from public.quarters where id = new.quarter_id for no key update;
  if (select count(*) from public.goals where quarter_id = new.quarter_id and id <> new.id) >= 5 then
    raise exception 'A quarter can have at most 5 goals' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger goals_limit before insert or update of quarter_id on public.goals
  for each row execute function public.enforce_goal_limit();

alter table public.goals enable row level security;
alter table public.habits enable row level security;
alter table public.check_ins enable row level security;

create policy "own goals" on public.goals
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (select 1 from public.quarters q where q.id = quarter_id and q.user_id = auth.uid()));

create policy "own habits" on public.habits
  for all using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.goals g where g.id = goal_id and g.user_id = auth.uid())
    and (action_id is null or exists (select 1 from public.actions a where a.id = action_id and a.user_id = auth.uid()))
    and (routine_id is null or exists (select 1 from public.routines r where r.id = routine_id and r.user_id = auth.uid()))
  );

create policy "own check-ins" on public.check_ins
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (select 1 from public.habits h where h.id = habit_id and h.user_id = auth.uid()));

