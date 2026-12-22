-- Attendance regularization: tables, access rules, validation, approval.
-- Needs the attendance time columns to be timestamptz (20261218_attendance_time_columns.sql).
-- Settings (change the numbers inside the trigger below): 7 days back, 3 requests a month.
begin;

-- ---------------------------------------------------------------- helpers
create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select r.name from public.users u join public.roles r on r.id = u.role_id
   where (u.auth_id = auth.uid() or u.id = auth.uid()) and lower(u.status) = 'active'
   limit 1
$$;

create or replace function public.my_emp_id() returns uuid
language sql stable security definer set search_path = public as $$
  select case when exists (
      select 1 from public.users
       where (auth_id = auth.uid() or id = auth.uid()) and lower(status) <> 'active')
    then null
    else coalesce(
      (select employee_id from public.users where auth_id = auth.uid() or id = auth.uid() limit 1),
      (select id from public.employees where user_id = auth.uid() limit 1))
  end
$$;

create or replace function public.is_exec() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('Admin','CEO'), false)
      or exists (select 1 from public.employees e
                 join public.designations d on d.id = e.designation_id
                 where e.id = public.my_emp_id() and d.name ilike '%ceo%')
$$;

create or replace function public.applicant_is_hr(p_emp uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.users u
    join public.roles r on r.id = u.role_id
    where r.name = 'HR'
      and (u.employee_id = p_emp
           or u.auth_id = (select user_id from public.employees where id = p_emp)
           or u.id      = (select user_id from public.employees where id = p_emp)))
$$;

create or replace function public.is_my_report(p_emp text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.employees
                  where id::text = p_emp and manager_id = public.my_emp_id())
$$;

-- ---------------------------------------------------------------- table
alter table public.attendance
  add column if not exists regularized boolean not null default false,
  add column if not exists regularization_id uuid;

create table if not exists public.attendance_regularizations (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  date date not null,
  type text not null check (type in
    ('missed_checkin','missed_checkout','wrong_times','mark_present','work_from_home','wrongly_absent')),
  requested_check_in timestamptz,
  requested_check_out timestamptz,
  reason text not null check (char_length(trim(reason)) >= 10),
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','cancelled')),
  reviewed_by uuid references public.employees(id) on delete set null,
  reviewer_comment text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_regularization_open
  on public.attendance_regularizations (employee_id, date) where status = 'pending';
create index if not exists idx_regularization_emp on public.attendance_regularizations (employee_id, date desc);

-- ---------------------------------------------------------------- validation + notification
create or replace function public.regularization_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  max_days_back constant int := 7;
  max_per_month constant int := 3;
  v_count int;
begin
  if new.date > current_date then
    raise exception 'You cannot request a correction for a future date';
  end if;
  if new.date < current_date - max_days_back then
    raise exception 'Requests are allowed only for the last % days', max_days_back;
  end if;

  if new.type in ('missed_checkin','wrong_times') and new.requested_check_in is null then
    raise exception 'Check-in time is required for this type of request';
  end if;
  if new.type in ('missed_checkout','wrong_times') and new.requested_check_out is null then
    raise exception 'Check-out time is required for this type of request';
  end if;
  if new.requested_check_in is not null and new.requested_check_out is not null
     and new.requested_check_out <= new.requested_check_in then
    raise exception 'Check-out must be after check-in';
  end if;

  if exists (select 1 from public.leave_requests l
              where l.employee_id = new.employee_id and lower(l.status) = 'approved'
                and new.date between l.start_date and l.end_date) then
    raise exception 'You have approved leave on this date';
  end if;

  select count(*) into v_count from public.attendance_regularizations
   where employee_id = new.employee_id and status <> 'cancelled'
     and date_trunc('month', date) = date_trunc('month', new.date);
  if v_count >= max_per_month then
    raise exception 'Monthly limit of % regularization requests reached', max_per_month;
  end if;

  new.status := 'pending';
  new.reviewed_by := null; new.reviewed_at := null; new.reviewer_comment := null;
  return new;
end $$;

drop trigger if exists trg_regularization_before_insert on public.attendance_regularizations;
create trigger trg_regularization_before_insert
  before insert on public.attendance_regularizations
  for each row execute function public.regularization_before_insert();

create or replace function public.regularization_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_hr boolean := public.applicant_is_hr(new.employee_id);
begin
  select first_name || ' ' || last_name into v_name from public.employees where id = new.employee_id;

  begin  -- a notification problem must never block the request
    insert into public.notifications (user_id, type, title, message, link, is_read)
    select distinct u.id, 'info', 'Attendance correction request',
           v_name || ' requested a correction for ' || to_char(new.date, 'DD Mon YYYY') || '.',
           '/attendance-regularization', false
      from public.users u
      left join public.roles r on r.id = u.role_id
     where u.employee_id = (select manager_id from public.employees where id = new.employee_id)
        or r.name in ('Admin','CEO')
        or (not v_hr and r.name = 'HR');
  exception when others then
    null;
  end;
  return new;
end $$;

drop trigger if exists trg_regularization_after_insert on public.attendance_regularizations;
create trigger trg_regularization_after_insert
  after insert on public.attendance_regularizations
  for each row execute function public.regularization_after_insert();

-- ---------------------------------------------------------------- access rules
alter table public.attendance_regularizations enable row level security;
do $$ declare p record; begin
  for p in select policyname from pg_policies
           where schemaname = 'public' and tablename = 'attendance_regularizations' loop
    execute format('drop policy %I on public.attendance_regularizations', p.policyname);
  end loop;
end $$;

create policy exec_read on public.attendance_regularizations for select to authenticated
  using (public.is_exec());
create policy hr_read on public.attendance_regularizations for select to authenticated
  using (public.my_role() = 'HR' and employee_id <> public.my_emp_id()
         and not public.applicant_is_hr(employee_id));
create policy team_read on public.attendance_regularizations for select to authenticated
  using (public.is_my_report(employee_id::text));
create policy own_read on public.attendance_regularizations for select to authenticated
  using (employee_id = public.my_emp_id());
create policy own_insert on public.attendance_regularizations for insert to authenticated
  with check (employee_id = public.my_emp_id());
create policy own_cancel on public.attendance_regularizations for update to authenticated
  using (employee_id = public.my_emp_id() and status = 'pending')
  with check (employee_id = public.my_emp_id() and status = 'cancelled');

-- ---------------------------------------------------------------- approve / reject
create or replace function public.decide_attendance_regularization(
  p_id uuid, p_approve boolean, p_comment text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.attendance_regularizations%rowtype;
  a public.attendance%rowtype;
  v_me uuid := public.my_emp_id();
  v_ci timestamptz; v_co timestamptz; v_hours numeric := 0; v_status text;
begin
  select * into r from public.attendance_regularizations where id = p_id for update;
  if not found then raise exception 'Request not found'; end if;
  if r.status <> 'pending' then raise exception 'This request is already %', r.status; end if;
  if v_me is not null and r.employee_id = v_me then
    raise exception 'You cannot decide your own request';
  end if;

  if not ( public.is_exec()
        or (public.my_role() = 'HR' and not public.applicant_is_hr(r.employee_id))
        or public.is_my_report(r.employee_id::text) ) then
    raise exception 'You are not allowed to decide this request';
  end if;

  if not p_approve and length(trim(coalesce(p_comment, ''))) = 0 then
    raise exception 'A comment is required when rejecting';
  end if;

  if p_approve then
    select * into a from public.attendance where employee_id = r.employee_id and date = r.date;
    v_ci := coalesce(r.requested_check_in, a.check_in);
    v_co := coalesce(r.requested_check_out, a.check_out);
    if v_ci is not null and v_co is not null then
      if v_co <= v_ci then raise exception 'Check-out must be after check-in'; end if;
      v_hours := round((extract(epoch from (v_co - v_ci)) / 3600.0)::numeric, 2);
      if a.break_in is not null and a.break_out is not null and a.break_out > a.break_in then
        v_hours := greatest(0, v_hours - round((extract(epoch from (a.break_out - a.break_in)) / 3600.0)::numeric, 2));
      end if;
    end if;
    v_status := case
      when v_ci is not null and extract(hour from (v_ci at time zone 'Asia/Kolkata')) >= 10 then 'late'
      else 'present' end;

    insert into public.attendance (employee_id, date, check_in, check_out, working_hours,
                                   overtime_hours, status, notes, regularized, regularization_id)
    values (r.employee_id, r.date, v_ci, v_co, v_hours, greatest(0, v_hours - 9), v_status,
            'Regularized: ' || r.reason, true, r.id)
    on conflict (employee_id, date) do update set
      check_in = excluded.check_in, check_out = excluded.check_out,
      working_hours = excluded.working_hours, overtime_hours = excluded.overtime_hours,
      status = excluded.status, notes = excluded.notes,
      regularized = true, regularization_id = r.id, updated_at = now();
  end if;

  update public.attendance_regularizations
     set status = case when p_approve then 'approved' else 'rejected' end,
         reviewed_by = v_me, reviewer_comment = nullif(trim(coalesce(p_comment, '')), ''),
         reviewed_at = now(), updated_at = now()
   where id = p_id;

  begin
    insert into public.notifications (user_id, type, title, message, link, is_read)
    select u.id, case when p_approve then 'success' else 'warning' end,
           'Attendance correction ' || case when p_approve then 'approved' else 'rejected' end,
           'Your request for ' || to_char(r.date, 'DD Mon YYYY') || ' was ' ||
             case when p_approve then 'approved.' else 'rejected.' end,
           '/attendance-regularization', false
      from public.users u where u.employee_id = r.employee_id;
  exception when others then
    null;
  end;

  begin  -- the audit entry must never undo the decision
    insert into public.audit_logs (user_id, action, entity_type, entity_id, details)
    select u.id, case when p_approve then 'approve' else 'reject' end,
           'attendance_regularization', r.id::text, jsonb_build_object('comment', p_comment)
      from public.users u where u.employee_id = v_me
    limit 1;
  exception when others then
    null;
  end;

  return jsonb_build_object('success', true);
end $$;

revoke all on function public.decide_attendance_regularization(uuid, boolean, text) from public, anon;
grant execute on function public.decide_attendance_regularization(uuid, boolean, text) to authenticated;

notify pgrst, 'reload schema';
commit;
