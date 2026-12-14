-- Holiday benefits are activated separately after preservation checks during rollout.
create table public.garden_holiday_policies(
 id uuid primary key default gen_random_uuid(),effective_from date not null unique,
 location text not null check(location='Quezon City, Metro Manila'),
 rule_version text not null check(rule_version='ph-holiday-2026-v1'),source_url text not null,
 created_at timestamptz not null default now(),created_by uuid references auth.users
);
create table public.garden_holidays(
 id uuid primary key default gen_random_uuid(),date date not null unique check(date between date '2000-01-01' and date '2100-12-31'),
 name text not null check(length(btrim(name)) between 1 and 160),
 kind text not null check(kind in ('regular','special_nonworking','special_working','double_regular','double_special')),
 scope text not null check(scope in ('national','ncr','quezon_city')),
 source_url text not null check(source_url like 'https://%' and length(source_url)<=1000),
 source_reference text not null check(length(btrim(source_reference)) between 1 and 250),
 active boolean not null default true,version integer not null default 1,
 reason text not null check(length(btrim(reason)) between 1 and 1000)
);
create table public.garden_holiday_years(
 id uuid primary key default gen_random_uuid(),year integer not null unique check(year between 2000 and 2100),
 source_url text not null check(source_url like 'https://%' and length(source_url)<=1000),
 source_reference text not null check(length(btrim(source_reference)) between 1 and 250),version integer not null default 1
);
create table public.garden_holiday_reviews(
 id uuid primary key default gen_random_uuid(),period_start date not null unique,fingerprint text not null,
 reviewed_at timestamptz not null default now(),reviewed_by uuid not null references auth.users
);
create table public.garden_holiday_eligibility(
 id uuid primary key default gen_random_uuid(),employee_id uuid not null references public.garden_employees,
 holiday_date date not null,eligible boolean not null,reason text not null check(length(btrim(reason)) between 1 and 1000),
 reviewed_by uuid not null references auth.users,reviewed_at timestamptz not null default now(),unique(employee_id,holiday_date)
);
create table public.garden_holiday_commands(id uuid primary key,actor uuid not null references auth.users,payload jsonb not null,result jsonb not null);
alter table public.garden_schedule_overrides add column rest_day_for_premium boolean;
do $$declare t text;begin
 foreach t in array array['garden_holiday_policies','garden_holidays','garden_holiday_years','garden_holiday_reviews','garden_holiday_eligibility','garden_holiday_commands'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant select on public.%I to authenticated',t);
  execute format('create policy holiday_hr_read on public.%I for select to authenticated using(public.garden_is_team_admin())',t);
  if t<>'garden_holiday_commands' then execute format('create trigger holiday_audit after insert or update or delete on public.%I for each row execute function public.garden_log_staff_change()',t);end if;
 end loop;
end $$;

create function public.garden_holiday_multiplier(p_kind text,p_rest boolean) returns numeric
language sql immutable set search_path='' as $$select case p_kind
 when 'regular' then case when p_rest then 2.6 else 2 end
 when 'special_nonworking' then case when p_rest then 1.5 else 1.3 end
 when 'double_regular' then case when p_rest then 3.9 else 3 end
 when 'double_special' then case when p_rest then 1.95 else 1.5 end else 1 end$$;

create function public.garden_holiday_rest(p_employee uuid,p_day date) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select o.rest_day_for_premium from public.garden_schedule_overrides o where employee_id=p_employee and work_date=p_day),
 not coalesce((select extract(dow from p_day)::integer=any(s.weekdays) from public.garden_employee_schedules s where s.employee_id=p_employee and s.effective_from<=p_day order by s.effective_from desc limit 1),false))
$$;

create function public.garden_holiday_eligible(p_employee uuid,p_day date,p_ignore_override boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare d date;a public.garden_attendance;r public.garden_staff_requests;h public.garden_holidays;e public.garden_employees;decision public.garden_holiday_eligibility;begin
 if not p_ignore_override then
  select * into decision from public.garden_holiday_eligibility where employee_id=p_employee and holiday_date=p_day;
  if found then return jsonb_build_object('eligible',decision.eligible,'reason',decision.reason);end if;
 end if;
 select * into e from public.garden_employees where id=p_employee;d=p_day-1;
 while d>=e.started_on loop
  select * into a from public.garden_attendance where employee_id=p_employee and work_date=d and not voided;
  select * into r from public.garden_staff_requests where employee_id=p_employee and kind in ('leave','sick') and status='approved' and d between start_date and end_date order by created_at limit 1;
  if a.id is not null then
   if a.clock_out is null then return jsonb_build_object('eligible',null,'reason',d||': preceding attendance is open');end if;
   if a.clock_out>a.clock_in then return jsonb_build_object('eligible',true,'reason','Worked '||d);end if;
  end if;
  if r.paid_leave then return jsonb_build_object('eligible',true,'reason','Paid leave '||d);end if;
  select * into h from public.garden_holidays where date=d and active;
  if not public.garden_staff_working(p_employee,d) or (h.id is not null and h.kind<>'special_working') then d=d-1;continue;end if;
  if exists(select 1 from public.garden_staff_requests where employee_id=p_employee and kind in ('leave','sick') and status='pending' and d between start_date and end_date) then return jsonb_build_object('eligible',null,'reason',d||': preceding leave needs a decision');end if;
  return jsonb_build_object('eligible',false,'reason','No work or paid leave on '||d);
 end loop;
 return jsonb_build_object('eligible',null,'reason','No preceding workday in employment records; verify holiday eligibility');
end;$$;

create function public.garden_holiday_calendar_fingerprint(p_start date) returns text
language sql stable security definer set search_path='' as $$
 select md5(jsonb_build_object('start',p_start,'end',public.garden_payroll_bounds(p_start)->>'end',
 'policy',(select to_jsonb(t) from public.garden_holiday_policies t where effective_from<=p_start order by effective_from desc limit 1),
 'dates',(select coalesce(jsonb_agg(to_jsonb(t) order by date),'[]') from public.garden_holidays t where date<=(public.garden_payroll_bounds(p_start)->>'end')::date+1),
 'years',(select coalesce(jsonb_agg(to_jsonb(t) order by year),'[]') from public.garden_holiday_years t))::text)
$$;

create function public.garden_holiday_review_preview(p_start date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare finish date;fp text;begin
 if not public.garden_is_team_admin() then raise exception 'HR management permission required.' using errcode='42501';end if;
 if p_start is distinct from (public.garden_payroll_bounds(p_start)->>'start')::date then raise exception 'Choose a cutoff start date.';end if;
 finish=(public.garden_payroll_bounds(p_start)->>'end')::date;fp=public.garden_holiday_calendar_fingerprint(p_start);
 return jsonb_build_object('start',p_start,'end',finish,'active',exists(select 1 from public.garden_holiday_policies where effective_from<=p_start),
 'fingerprint',fp,'reviewed',exists(select 1 from public.garden_holiday_reviews where period_start=p_start and fingerprint=fp),
 'holidays',(select coalesce(jsonb_agg(to_jsonb(h) order by date),'[]') from public.garden_holidays h where active and date between p_start and finish),
 'missing_years',(select coalesce(jsonb_agg(y),'[]') from generate_series(extract(year from p_start)::int,extract(year from finish+1)::int) y where not exists(select 1 from public.garden_holiday_years where year=y)));
end;$$;

create function public.garden_holiday_history() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not public.garden_is_team_admin() then raise exception 'HR management permission required.' using errcode='42501';end if;
 return (select coalesce(jsonb_agg(to_jsonb(t) order by id desc),'[]') from (
  select id,table_name,action,before_record,after_record,occurred_at from public.garden_audit
  where table_name in ('garden_holidays','garden_holiday_years','garden_holiday_reviews','garden_holiday_eligibility','garden_holiday_policies') order by id desc limit 100
 ) t);
end;$$;
revoke all on function public.garden_holiday_history() from public,anon;
grant execute on function public.garden_holiday_history() to authenticated;

create function public.garden_holiday_command(p_action text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid=auth.uid();key uuid=(p_payload->>'command_id')::uuid;prior public.garden_holiday_commands;target_id uuid;h public.garden_holidays;y public.garden_holiday_years;d date;start_day date;fp text;answer jsonb;why text=trim(coalesce(p_payload->>'reason',''));eligibility jsonb;eid uuid;begin
 if not public.garden_is_team_admin() then raise exception 'HR management permission required.' using errcode='42501';end if;
 perform pg_advisory_xact_lock_shared(hashtext('gardens_payroll_cutoffs'));
 perform pg_advisory_xact_lock(hashtext('gardens_holiday_calendar'));
 perform 1 from public.garden_profiles where id=actor for share;
 if not public.garden_is_team_admin() then raise exception 'HR management permission required.' using errcode='42501';end if;
 if key is null then raise exception 'Missing action key. Refresh and retry.';end if;
 select * into prior from public.garden_holiday_commands where garden_holiday_commands.id=key;
 if found then if prior.actor<>actor or prior.payload<>jsonb_build_object('action',p_action,'data',p_payload) then raise exception 'Action key already used for another change.';end if;return prior.result;end if;
 if p_action='holiday_save' then
  d=(p_payload->>'date')::date;target_id=nullif(p_payload->>'id','')::uuid;
  if why='' then raise exception 'Enter the official source and a change reason.';end if;
  if target_id is not null then
   select * into h from public.garden_holidays where garden_holidays.id=target_id for update;
   if not found or h.version is distinct from (p_payload->>'version')::integer then raise exception 'Holiday changed. Refresh before saving.' using errcode='40001';end if;
   update public.garden_holidays set date=d,name=btrim(p_payload->>'name'),kind=p_payload->>'kind',scope=p_payload->>'scope',source_url=btrim(p_payload->>'source_url'),source_reference=btrim(p_payload->>'source_reference'),active=(p_payload->>'active')::boolean,reason=why,version=version+1 where garden_holidays.id=target_id;
  else
   insert into public.garden_holidays(date,name,kind,scope,source_url,source_reference,active,reason) values(d,btrim(p_payload->>'name'),p_payload->>'kind',p_payload->>'scope',btrim(p_payload->>'source_url'),btrim(p_payload->>'source_reference'),coalesce((p_payload->>'active')::boolean,true),why) returning garden_holidays.id into target_id;
  end if;
 elsif p_action='holiday_year' then
  select * into y from public.garden_holiday_years where year=(p_payload->>'year')::integer for update;
  if found and y.version is distinct from (p_payload->>'version')::integer then raise exception 'Year coverage changed. Refresh.' using errcode='40001';end if;
  if why='' then raise exception 'Explain the calendar source review.';end if;
  insert into public.garden_holiday_years(year,source_url,source_reference) values((p_payload->>'year')::integer,btrim(p_payload->>'source_url'),btrim(p_payload->>'source_reference'))
  on conflict(year) do update set source_url=excluded.source_url,source_reference=excluded.source_reference,version=garden_holiday_years.version+1 returning garden_holiday_years.id into target_id;
 elsif p_action='holiday_review' then
  start_day=(p_payload->>'period_start')::date;
  if start_day is distinct from (public.garden_payroll_bounds(start_day)->>'start')::date then raise exception 'Choose a cutoff start.';end if;
  fp=public.garden_holiday_calendar_fingerprint(start_day);
  if p_payload->>'fingerprint' is distinct from fp then raise exception 'Calendar changed. Refresh and review again.' using errcode='40001';end if;
  if not coalesce((p_payload->>'confirmed')::boolean,false) then raise exception 'Confirm that official national, NCR and Quezon City declarations were checked.';end if;
  if jsonb_array_length(public.garden_holiday_review_preview(start_day)->'missing_years')>0 then raise exception 'Add the missing year calendar coverage first.';end if;
  insert into public.garden_holiday_reviews(period_start,fingerprint,reviewed_by) values(start_day,fp,actor) on conflict(period_start) do update set fingerprint=excluded.fingerprint,reviewed_by=actor,reviewed_at=now() returning garden_holiday_reviews.id into target_id;
 elsif p_action='holiday_eligibility' then
  eid=(p_payload->>'employee_id')::uuid;d=(p_payload->>'date')::date;
  perform pg_advisory_xact_lock(hashtext(eid::text));
  if not exists(select 1 from public.garden_employees where id=eid and started_on<=d and (ended_on is null or ended_on>=d)) then raise exception 'Choose a holiday within the employee employment dates.';end if;
  if exists(select 1 from public.garden_payroll where employee_id=eid and d between period_start and period_end) then raise exception 'Finalized payroll is locked.';end if;
  if why='' or p_payload->>'eligible' is null or not exists(select 1 from public.garden_holidays where date=d and active and kind in ('regular','double_regular')) then raise exception 'Select a regular holiday, eligibility and verification reason.';end if;
  eligibility=public.garden_holiday_eligible(eid,d,true);
  if (eligibility->>'eligible')::boolean and not (p_payload->>'eligible')::boolean then raise exception 'Verified eligible holiday pay cannot be removed.';end if;
  insert into public.garden_holiday_eligibility(employee_id,holiday_date,eligible,reason,reviewed_by) values(eid,d,(p_payload->>'eligible')::boolean,why,actor)
  on conflict(employee_id,holiday_date) do update set eligible=excluded.eligible,reason=excluded.reason,reviewed_by=actor,reviewed_at=now() returning garden_holiday_eligibility.id into target_id;
 else raise exception 'Unknown holiday action.';end if;
 answer=jsonb_build_object('id',target_id,'action',p_action);
 insert into public.garden_holiday_commands values(key,actor,jsonb_build_object('action',p_action,'data',p_payload),answer);return answer;
end;$$;

-- Stable internal calculators are not exposed as direct employee APIs.
do $$declare f text;begin
 foreach f in array array['garden_holiday_multiplier(text,boolean)','garden_holiday_rest(uuid,date)','garden_holiday_eligible(uuid,date,boolean)','garden_holiday_calendar_fingerprint(date)'] loop
 execute 'revoke all on function public.'||f||' from public,anon,authenticated';end loop;
end $$;
revoke all on function public.garden_holiday_command(text,jsonb),public.garden_holiday_review_preview(date) from public,anon;
grant execute on function public.garden_holiday_command(text,jsonb),public.garden_holiday_review_preview(date) to authenticated;

alter function public.garden_payroll_preview(uuid,date) rename to garden_payroll_preview_before_holidays;
revoke all on function public.garden_payroll_preview_before_holidays(uuid,date) from public,anon,authenticated;

create function public.garden_payroll_preview(p_employee uuid,p_start date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;policy public.garden_holiday_policies;review jsonb;day jsonb;days jsonb='[]';blockers jsonb;
 e public.garden_employees;h public.garden_holidays;hh public.garden_holidays;a public.garden_attendance;
 d date;sd date;ss time;se time;base bigint;eligible jsonb;
 regular bigint;ot bigint;leave_pay bigint;deduction bigint;premium numeric;unworked bigint;extra_pay bigint;additional numeric;
 from_time timestamptz;finish_time timestamptz;in_time timestamptz;out_time timestamptz;cursor_time timestamptz;stop_time timestamptz;interval_end timestamptz;
 which integer;worked numeric;seconds numeric;mult numeric;ot_raw numeric;removed numeric;ot_seconds numeric;is_ot boolean;rest boolean;touched boolean;segments jsonb;names text;
 gross bigint;regular_total bigint;ot_total bigint;leave_total bigint;deduction_total bigint;holiday_total bigint;extra_total bigint;recovery bigint;fp text;
begin
 result=public.garden_payroll_preview_before_holidays(p_employee,p_start);
 select * into policy from public.garden_holiday_policies where effective_from<=p_start order by effective_from desc limit 1;
 if not found then return result;end if;
 select * into e from public.garden_employees where id=p_employee;
 blockers=result->'blockers';
 -- Own-employee payroll reads do not grant calendar-management access.
 fp=public.garden_holiday_calendar_fingerprint(p_start);
 if not exists(select 1 from public.garden_holiday_reviews where period_start=p_start and fingerprint=fp) then blockers=blockers||jsonb_build_array('Review the holiday calendar for this cutoff before finalizing.');end if;
 if exists(select 1 from generate_series(extract(year from p_start)::int,extract(year from (result->>'period_end')::date+1)::int) y where not exists(select 1 from public.garden_holiday_years where year=y)) then blockers=blockers||jsonb_build_array('Holiday calendar coverage missing. Add the missing year in Payroll settings.');end if;
 for day in select * from jsonb_array_elements(result->'days') loop
  d=(day->>'date')::date;
  if d<e.started_on or (e.ended_on is not null and d>e.ended_on) then days=days||jsonb_build_array(day);continue;end if;
  regular=(day->>'regular_cents')::bigint;ot=(day->>'ot_cents')::bigint;leave_pay=(day->>'leave_cents')::bigint;deduction=(day->>'deduction_cents')::bigint;
  day=day||jsonb_build_object('holiday_cents',0,'holiday_premium_cents',0,'holiday_unworked_cents',0,'additional_regular_seconds',0,'additional_regular_cents',0);
  select * into h from public.garden_holidays where date=d and active;
  if h.id is not null then day=day||jsonb_build_object('holiday_name',h.name,'holiday_kind',h.kind);end if;
  select * into a from public.garden_attendance where id=nullif(day->>'attendance_id','')::uuid;
  if a.id is null and h.id is not null and h.kind<>'special_working' then
   if now()<((d+1)::timestamp at time zone 'Asia/Manila') then
    day=day||jsonb_build_object('status','Upcoming holiday','deduction_cents',0,'regular_cents',0,'leave_cents',0,'total_cents',0);
    blockers=blockers||jsonb_build_array(d||': holiday has not finished.');days=days||jsonb_build_array(day);continue;
   end if;
   if h.kind in ('regular','double_regular') then
    select s.start_time,s.end_time into ss,se from public.garden_staff_shift(p_employee,d) s;
    base=round(8125::numeric*extract(epoch from se-ss)/3600);
    eligible=public.garden_holiday_eligible(p_employee,d);
    if eligible->>'eligible' is null then blockers=blockers||jsonb_build_array(d||': '||(eligible->>'reason')||'.');end if;
    unworked=case when (eligible->>'eligible')::boolean then base*case when h.kind='double_regular' then 2 else 1 end else 0 end;
    day=day||jsonb_build_object('holiday_cents',unworked,'holiday_unworked_cents',unworked,'holiday_eligibility',eligible->>'reason','regular_cents',0,'leave_cents',0,'deduction_cents',0,
     'status',case when (eligible->>'eligible')::boolean then 'Holiday · paid (not worked)' else 'Holiday · eligibility review / unpaid' end,'total_cents',ot+unworked);
   else day=day||jsonb_build_object('status',case when leave_pay>0 then 'Special holiday · paid leave' else 'Special holiday · not worked' end,'deduction_cents',0,'total_cents',regular+ot+leave_pay);end if;
   days=days||jsonb_build_array(day);continue;
  end if;
  if a.clock_out is null or not (day->>'scheduled')::boolean or day->>'status'='Leave conflict' then days=days||jsonb_build_array(day);continue;end if;
  from_time=(d+(day->>'scheduled_start')::time) at time zone 'Asia/Manila';finish_time=(d+(day->>'scheduled_end')::time) at time zone 'Asia/Manila';
  in_time=a.clock_in;out_time=a.clock_out;
  worked=0;premium=0;ot_raw=0;additional=0;removed=0;ot_seconds=0;touched=false;segments='[]';
  for which in 1..2 loop
   cursor_time=case when which=1 then greatest(in_time,from_time) else greatest(in_time,finish_time) end;
   interval_end=case when which=1 then least(out_time,finish_time) else least(out_time,greatest(in_time,finish_time)+coalesce((day->>'approved_ot_seconds')::numeric,0)*interval '1 second') end;
   while cursor_time<interval_end loop
    sd=(cursor_time at time zone 'Asia/Manila')::date;
    select * into hh from public.garden_holidays where date=sd and active;
    rest=public.garden_holiday_rest(p_employee,sd);mult=public.garden_holiday_multiplier(hh.kind,rest);is_ot=worked>=28800;
    stop_time=least(interval_end,((sd+1)::timestamp at time zone 'Asia/Manila'));
    if not is_ot then stop_time=least(stop_time,cursor_time+(28800-worked)*interval '1 second');end if;
    seconds=extract(epoch from stop_time-cursor_time);
    if is_ot then
     ot_raw=ot_raw+8125::numeric*seconds/3600*mult*case when mult>1 then 1.3 else 1 end;ot_seconds=ot_seconds+seconds;
     if which=1 then removed=removed+seconds;end if;
    else
     premium=premium+8125::numeric*seconds/3600*(mult-1);if which=2 then additional=additional+seconds;end if;
    end if;
    if hh.id is not null and hh.kind<>'special_working' then touched=true;end if;
    segments=segments||jsonb_build_array(jsonb_build_object('date',sd,'name',coalesce(hh.name,'Ordinary day'),'kind',coalesce(hh.kind,'ordinary'),'multiplier',mult*case when is_ot and mult>1 then 1.3 else 1 end,'seconds',seconds,'overtime',is_ot,'rest_day',rest));
    cursor_time=stop_time;worked=worked+seconds;
   end loop;
  end loop;
  if touched then
   select string_agg(name,' / ' order by name) into names from(select distinct value->>'name' name from jsonb_array_elements(segments) where value->>'kind'<>'ordinary') t;
   regular=greatest(0,regular-round(8125::numeric*removed/3600));extra_pay=round(8125::numeric*additional/3600);ot=round(ot_raw);
   day=day||jsonb_build_object('holiday_segments',segments,'holiday_name',names,'additional_regular_seconds',additional,'additional_regular_cents',extra_pay,'regular_cents',regular,
    'ot_cents',ot,'holiday_overtime_seconds',ot_seconds,'holiday_premium_cents',round(premium),'holiday_cents',round(premium),'total_cents',regular+extra_pay+ot+leave_pay+round(premium));
  end if;
  days=days||jsonb_build_array(day);
 end loop;
 select coalesce(sum((v->>'total_cents')::bigint),0),coalesce(sum((v->>'regular_cents')::bigint),0),coalesce(sum((v->>'ot_cents')::bigint),0),coalesce(sum((v->>'leave_cents')::bigint),0),coalesce(sum((v->>'deduction_cents')::bigint),0),coalesce(sum((v->>'holiday_cents')::bigint),0),coalesce(sum((v->>'additional_regular_cents')::bigint),0)
 into gross,regular_total,ot_total,leave_total,deduction_total,holiday_total,extra_total from jsonb_array_elements(days) v;
 recovery=least(gross,(result->>'advance_balance_cents')::bigint);
 return result||jsonb_build_object('days',days,'blockers',blockers,'regular_cents',regular_total,'ot_cents',ot_total,'leave_cents',leave_total,'deduction_cents',deduction_total,
 'holiday_cents',holiday_total,'additional_regular_cents',extra_total,'gross_cents',gross,'recovery_cents',recovery,'payable_cents',gross-recovery,
 'holiday_policy',to_jsonb(policy),'holiday_calendar',(select coalesce(jsonb_agg(to_jsonb(calendar_row) order by calendar_row.date),'[]') from public.garden_holidays calendar_row where calendar_row.date<=(result->>'period_end')::date+1),
 'holiday_years',(select coalesce(jsonb_agg(to_jsonb(y) order by year),'[]') from public.garden_holiday_years y),
 'holiday_review_fingerprint',fp,'holiday_calendar_reviewed',exists(select 1 from public.garden_holiday_reviews where period_start=p_start and fingerprint=fp),
 'holiday_fingerprint',md5(jsonb_build_object('calendar',fp,'review',(select to_jsonb(r) from public.garden_holiday_reviews r where period_start=p_start),
 'employee',to_jsonb(e),'schedules',(select jsonb_agg(to_jsonb(t) order by id) from public.garden_employee_schedules t where employee_id=p_employee),
 'overrides',(select jsonb_agg(to_jsonb(t) order by id) from public.garden_schedule_overrides t where employee_id=p_employee),
 'attendance',(select jsonb_agg(to_jsonb(t) order by id) from public.garden_attendance t where employee_id=p_employee),
 'requests',(select jsonb_agg(to_jsonb(t) order by id) from public.garden_staff_requests t where employee_id=p_employee),
 'eligibility',(select jsonb_agg(to_jsonb(t) order by id) from public.garden_holiday_eligibility t where employee_id=p_employee),
 'advance_balance',result->'advance_balance_cents')::text));
end;$$;
revoke all on function public.garden_payroll_preview(uuid,date) from public,anon;
grant execute on function public.garden_payroll_preview(uuid,date) to authenticated;

-- Extend existing entry points, retaining their role checks and employee locks.
do $migration$ declare definition text;needle text;begin
 definition=replace(pg_get_functiondef('public.garden_team_command(text,jsonb)'::regprocedure),chr(13),'');
 needle=$n$if p_action='finalize' then perform pg_advisory_xact_lock_shared(hashtext('gardens_payroll_cutoffs'));end if;$n$;
 if position(needle in definition)=0 then raise exception 'Payroll cutoff lock hook not found.';end if;
 definition=replace(definition,needle,$n$if p_action='finalize' then perform pg_advisory_xact_lock_shared(hashtext('gardens_payroll_cutoffs'));perform pg_advisory_xact_lock_shared(hashtext('gardens_holiday_calendar'));end if;$n$);
 needle='    preview=public.garden_payroll_preview(eid,start_day);';
 if position(needle in definition)=0 then raise exception 'Payroll finalization preview hook not found.';end if;
 definition=replace(definition,needle,needle||$n$
    if preview ? 'holiday_fingerprint' and p_payload->>'expected_holiday_fingerprint' is distinct from preview->>'holiday_fingerprint' then raise exception 'Payroll or holiday rules changed. Refresh and review before finalizing.' using errcode='40001';end if;$n$);
 needle='on conflict(employee_id,work_date) do update set working=excluded.working,reason=excluded.reason,start_time=excluded.start_time,end_time=excluded.end_time;';
 if position(needle in definition)=0 then raise exception 'Daily schedule rest-day hook not found.';end if;
 definition=replace(definition,needle,needle||$n$
    if p_payload ? 'rest_day_for_premium' then
     if jsonb_typeof(p_payload->'rest_day_for_premium') not in ('boolean','null') then raise exception 'Choose the designated rest-day status.';end if;
     update public.garden_schedule_overrides set rest_day_for_premium=(p_payload->>'rest_day_for_premium')::boolean where employee_id=eid and work_date=day;
    end if;$n$);
 execute definition;
 definition=pg_get_functiondef('public.garden_team_snapshot()'::regprocedure);
 needle=$n$'employees',coalesce($n$;
 if position(needle in definition)=0 then raise exception 'HR holiday snapshot hook not found.';end if;
 execute replace(definition,needle,$n$'holiday_policy',case when public.garden_is_team_admin() then (select to_jsonb(t) from public.garden_holiday_policies t order by effective_from desc limit 1) else null end,
 'holidays',case when public.garden_is_team_admin() then coalesce((select jsonb_agg(to_jsonb(t) order by date) from public.garden_holidays t),'[]') else '[]'::jsonb end,
 'holiday_years',case when public.garden_is_team_admin() then coalesce((select jsonb_agg(to_jsonb(t) order by year) from public.garden_holiday_years t),'[]') else '[]'::jsonb end,
 'holiday_reviews',case when public.garden_is_team_admin() then coalesce((select jsonb_agg(to_jsonb(t) order by period_start) from public.garden_holiday_reviews t),'[]') else '[]'::jsonb end,
 'holiday_eligibility',case when public.garden_is_team_admin() then coalesce((select jsonb_agg(to_jsonb(t) order by holiday_date) from public.garden_holiday_eligibility t),'[]') else '[]'::jsonb end,
 'employees',coalesce($n$);
end $migration$;
notify pgrst,'reload schema';

-- Official calendar seeds; no payroll policy is activated by this migration.
insert into public.garden_holidays(date,name,kind,scope,source_url,source_reference,active,version,reason) select date,name,kind,scope,source_url,source_reference,active,version,reason from jsonb_to_recordset('[{"date":"2026-01-01","name":"New Year''s Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-01-06","name":"Tandang Sora Day","kind":"special_working","scope":"quezon_city","source_url":"https://lawphil.net/statutes/repacts/ra2025/ra_12218_2025.html","source_reference":"Republic Act 12218 · working unless superseded by proclamation","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-02-17","name":"Chinese New Year","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-02-25","name":"EDSA People Power Revolution Anniversary","kind":"special_working","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-03-20","name":"Eid''l Fitr","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1189_2026.html","source_reference":"Proclamation 1189 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-04-02","name":"Maundy Thursday","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-04-03","name":"Good Friday","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-04-04","name":"Black Saturday","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-04-09","name":"Araw ng Kagitingan","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-05-01","name":"Labor Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-05-27","name":"Eid''l Adha","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1264_2026.html","source_reference":"Proclamation 1264 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-06-12","name":"Independence Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-08-19","name":"Quezon Day","kind":"special_nonworking","scope":"quezon_city","source_url":"https://lawphil.net/statutes/repacts/ra1989/ra_6741_1989.html","source_reference":"Republic Act 6741","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-08-21","name":"Ninoy Aquino Day","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-08-31","name":"National Heroes Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-11-01","name":"All Saints'' Day","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-11-02","name":"All Souls'' Day","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-11-16","name":"APEC · NCR special non-working day","kind":"special_nonworking","scope":"ncr","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1449_2026.html","source_reference":"Proclamation 1449 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-11-17","name":"APEC · NCR special non-working day","kind":"special_nonworking","scope":"ncr","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1449_2026.html","source_reference":"Proclamation 1449 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-11-18","name":"APEC · NCR special non-working day","kind":"special_nonworking","scope":"ncr","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1449_2026.html","source_reference":"Proclamation 1449 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-11-30","name":"Bonifacio Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-12-08","name":"Feast of the Immaculate Conception of Mary","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-12-24","name":"Christmas Eve","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-12-25","name":"Christmas Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-12-30","name":"Rizal Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2026-12-31","name":"Last Day of the Year","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Proclamation 1006 s.2025","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-01-01","name":"New Year''s Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-01-06","name":"Tandang Sora Day","kind":"special_working","scope":"quezon_city","source_url":"https://lawphil.net/statutes/repacts/ra2025/ra_12218_2025.html","source_reference":"Republic Act 12218 · working unless superseded by proclamation","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-02-06","name":"Chinese New Year","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-02-25","name":"EDSA People Power Revolution Anniversary","kind":"special_working","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-03-25","name":"Maundy Thursday","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-03-26","name":"Good Friday","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-03-27","name":"Black Saturday","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-04-09","name":"Araw ng Kagitingan","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-05-01","name":"Labor Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-06-12","name":"Independence Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-08-19","name":"Quezon Day","kind":"special_nonworking","scope":"quezon_city","source_url":"https://lawphil.net/statutes/repacts/ra1989/ra_6741_1989.html","source_reference":"Republic Act 6741","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-08-21","name":"Ninoy Aquino Day","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-08-30","name":"National Heroes Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-11-01","name":"All Saints'' Day","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-11-02","name":"All Souls'' Day","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-11-30","name":"Bonifacio Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-12-08","name":"Feast of the Immaculate Conception of Mary","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-12-24","name":"Christmas Eve","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-12-25","name":"Christmas Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-12-30","name":"Rizal Day","kind":"regular","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"},{"date":"2027-12-31","name":"Last Day of the Year","kind":"special_nonworking","scope":"national","source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Proclamation 1427 s.2026","active":true,"version":1,"reason":"Verified initial calendar"}]'::jsonb) as t(date date,name text,kind text,scope text,source_url text,source_reference text,active boolean,version int,reason text);
insert into public.garden_holiday_years(year,source_url,source_reference,version) select year,source_url,source_reference,version from jsonb_to_recordset('[{"year":2026,"source_url":"https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html","source_reference":"Annual proclamation · 2026; later declarations require cutoff review","version":1},{"year":2027,"source_url":"https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html","source_reference":"Annual proclamation · 2027; later declarations require cutoff review","version":1}]'::jsonb) as t(year int,source_url text,source_reference text,version int);

-- Extend existing report totals; finalized source JSON is always preferred.
do $reports$ declare definition text;needle text;begin
 definition=pg_get_functiondef('public.garden_timesheet_report(date,date,uuid)'::regprocedure);
 needle=$old$'leave_cents',coalesce(sum((value->>'leave_cents')::bigint),0),$old$;
 if position(needle in definition)=0 then raise exception 'Timesheet holiday total hook missing.';end if;
 execute replace(definition,needle,needle||$new$'holiday_cents',coalesce(sum((value->>'holiday_cents')::bigint),0),'additional_regular_cents',coalesce(sum((value->>'additional_regular_cents')::bigint),0),$new$);
 definition=pg_get_functiondef('public.garden_payroll_cutoff_summary(date)'::regprocedure);
 needle=$old$'gross_cents',gross,'recovery_cents',recovery$old$;
 if position(needle in definition)=0 then raise exception 'Cutoff holiday row hook missing.';end if;
 definition=replace(definition,needle,$new$'holiday_cents',coalesce((preview->>'holiday_cents')::bigint,0),'additional_regular_cents',coalesce((preview->>'additional_regular_cents')::bigint,0),'gross_cents',gross,'recovery_cents',recovery$new$);
 needle=$old$'gross_cents',coalesce(sum((value->>'gross_cents')::bigint),0),$old$;
 if position(needle in definition)=0 then raise exception 'Cutoff holiday sum hook missing.';end if;
 execute replace(definition,needle,needle||$new$'holiday_cents',coalesce(sum((value->>'holiday_cents')::bigint),0),'additional_regular_cents',coalesce(sum((value->>'additional_regular_cents')::bigint),0),$new$);
end $reports$;
notify pgrst,'reload schema';
