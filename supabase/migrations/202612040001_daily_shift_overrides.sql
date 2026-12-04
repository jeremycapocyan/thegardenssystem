-- A date-specific shift replaces the recurring shift; existing overrides inherit it.
alter table public.garden_schedule_overrides
  add column start_time time without time zone,
  add column end_time time without time zone,
  add constraint garden_override_shift_hours check (
    (start_time is null and end_time is null) or
    (working and start_time is not null and end_time is not null
      and start_time < end_time and end_time < time '24:00'
      and extract(second from start_time)=0 and extract(second from end_time)=0)
  );

create or replace function public.garden_staff_shift(p_employee uuid,p_day date)
returns table(start_time time without time zone,end_time time without time zone)
language sql stable security definer set search_path='' as $$
  select coalesce(o.start_time,s.start_time,time '15:30'),
         coalesce(o.end_time,s.end_time,time '23:30')
  from (select 1) seed
  left join lateral (
    select t.start_time,t.end_time from public.garden_employee_schedules t
    where t.employee_id=p_employee and t.effective_from<=p_day
    order by t.effective_from desc limit 1
  ) s on true
  left join public.garden_schedule_overrides o
    on o.employee_id=p_employee and o.work_date=p_day and o.working;
$$;
revoke all on function public.garden_staff_shift(uuid,date) from public,anon,authenticated;

do $migration$
declare definition text;old_part text;new_part text;
begin
  definition=replace(pg_get_functiondef('public.garden_team_command(text,jsonb)'::regprocedure),chr(13),'');
  old_part=$old$    insert into public.garden_schedule_overrides(employee_id,work_date,working,reason) values(eid,day,(p_payload->>'working')::boolean,btrim(p_payload->>'reason'))
    on conflict(employee_id,work_date) do update set working=excluded.working,reason=excluded.reason;$old$;
  new_part=$new$    if day is null or p_payload->>'working' is null then raise exception 'Choose a work date and schedule.';end if;
    if length(btrim(coalesce(p_payload->>'reason','')))=0 then raise exception 'Enter a schedule change reason.';end if;
    working=(p_payload->>'working')::boolean;
    scheduled_from=null;scheduled_to=null;
    if working and (nullif(p_payload->>'start_time','') is not null or nullif(p_payload->>'end_time','') is not null) then
      if coalesce(p_payload->>'start_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:00)?$'
         or coalesce(p_payload->>'end_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:00)?$' then
        raise exception 'Choose valid start and finish times.';
      end if;
      scheduled_from=(p_payload->>'start_time')::time;scheduled_to=(p_payload->>'end_time')::time;
      if scheduled_to<=scheduled_from then raise exception 'Scheduled finish must be later than start on the same day.';end if;
    end if;
    insert into public.garden_schedule_overrides(employee_id,work_date,working,reason,start_time,end_time)
    values(eid,day,working,btrim(p_payload->>'reason'),scheduled_from,scheduled_to)
    on conflict(employee_id,work_date) do update set working=excluded.working,reason=excluded.reason,start_time=excluded.start_time,end_time=excluded.end_time;
    update public.garden_attendance set approved_ot_seconds=null,ot_reviewed=false
      where employee_id=eid and work_date=day and not voided;$new$;
  if position(old_part in definition)=0 then raise exception 'Workday override command definition not recognized.';end if;
  definition=replace(definition,old_part,new_part);
  -- Weekly edits must inherit the weekly version, never a one-day replacement.
  old_part=$old$    select s.start_time,s.end_time into scheduled_from,scheduled_to from public.garden_staff_shift(eid,start_day) s;$old$;
  new_part=$new$    select coalesce(s.start_time,time '15:30'),coalesce(s.end_time,time '23:30') into scheduled_from,scheduled_to
      from (select 1) seed left join lateral (select t.start_time,t.end_time from public.garden_employee_schedules t
        where t.employee_id=eid and t.effective_from<=start_day order by t.effective_from desc limit 1) s on true;$new$;
  if position(old_part in definition)=0 then raise exception 'Weekly schedule command definition not recognized.';end if;
  execute replace(definition,old_part,new_part);
end $migration$;
