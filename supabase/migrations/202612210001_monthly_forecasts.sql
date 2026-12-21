-- Planning assumptions only. Never create or rewrite financial transactions.
create table public.garden_forecast_budgets (
 id uuid not null unique default gen_random_uuid(),
 month date primary key check(month=date_trunc('month',month)::date and month between date '2000-01-01' and date '2100-12-01'),
 payroll_cents bigint not null check(payroll_cents between 0 and 999999999999),
 other_costs_cents bigint not null check(other_costs_cents between 0 and 999999999999),
 variable_bps integer not null check(variable_bps between 0 and 9500),
 partner_repayments_cents bigint check(partner_repayments_cents between 0 and 999999999999),
 extra_cash_cents bigint not null check(extra_cash_cents between 0 and 999999999999),
 open_weekdays integer[] not null check(cardinality(open_weekdays) between 1 and 7 and open_weekdays <@ array[0,1,2,3,4,5,6]),
 notes text not null default '' check(length(notes)<=1000),
 version integer not null default 1 check(version>0),updated_at timestamptz not null default now(),updated_by uuid not null references auth.users
);
create table public.garden_forecast_commands (
 id uuid primary key,actor uuid not null references auth.users,payload jsonb not null,result jsonb not null,created_at timestamptz not null default now()
);
alter table public.garden_forecast_budgets enable row level security;
alter table public.garden_forecast_commands enable row level security;
revoke all on public.garden_forecast_budgets,public.garden_forecast_commands from public,anon,authenticated;
grant select on public.garden_forecast_budgets to authenticated;
create policy forecast_finance_read on public.garden_forecast_budgets for select to authenticated using(public.garden_is_member());
create trigger forecast_audit after insert or update or delete on public.garden_forecast_budgets for each row execute function public.garden_log_change();

create function public.garden_forecast_load(p_month date) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 if not public.garden_is_member() then raise exception 'Finance access required.' using errcode='42501';end if;
 if p_month is null or p_month<>date_trunc('month',p_month)::date or p_month not between date '2000-01-01' and date '2100-12-01' then raise exception 'Choose a valid calendar month.';end if;
 return (select to_jsonb(t) from public.garden_forecast_budgets t where month=p_month);
end;$$;
revoke all on function public.garden_forecast_load(date) from public,anon;
grant execute on function public.garden_forecast_load(date) to authenticated;

create function public.garden_forecast_save(p_month date,p_payload jsonb,p_version integer,p_request uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid=auth.uid();prior public.garden_forecast_commands;existing public.garden_forecast_budgets;answer jsonb;days integer[];k text;encoded jsonb;
begin
 if not public.garden_is_admin() then raise exception 'Finance management permission required.' using errcode='42501';end if;
 perform 1 from public.garden_profiles where id=actor for share;
 if not public.garden_is_admin() then raise exception 'Finance management permission required.' using errcode='42501';end if;
 if p_month is null or p_month<>date_trunc('month',p_month)::date or p_month not between date '2000-01-01' and date '2100-12-01' then raise exception 'Choose a valid calendar month.';end if;
 if p_request is null or p_version is null or p_version<0 or jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'Refresh the planning budget before saving.';end if;
 perform pg_advisory_xact_lock(hashtext('gardens_forecast_'||p_month::text));
 encoded=jsonb_build_object('month',p_month,'version',p_version,'data',p_payload);
 select * into prior from public.garden_forecast_commands where id=p_request;
 if found then
  if prior.actor<>actor or prior.payload<>encoded then raise exception 'This save key belongs to a different budget. Refresh and review.';end if;
  return prior.result;
 end if;
 select * into existing from public.garden_forecast_budgets where month=p_month for update;
 if coalesce(existing.version,0)<>p_version then raise exception 'Budget changed. Reload the saved budget before editing.' using errcode='40001';end if;
 foreach k in array array['payroll_cents','other_costs_cents','extra_cash_cents','variable_bps'] loop
  if coalesce(p_payload->>k,'') !~ '^[0-9]+$' then raise exception 'Enter all monthly budgets and a variable-cost percentage, including zero when none is planned.';end if;
 end loop;
 if p_payload->'partner_repayments_cents' is distinct from 'null'::jsonb and p_payload ? 'partner_repayments_cents' and coalesce(p_payload->>'partner_repayments_cents','') !~ '^[0-9]+$' then raise exception 'Enter a valid partner repayment budget.';end if;
 if jsonb_typeof(p_payload->'open_weekdays') is distinct from 'array' then raise exception 'Choose operating weekdays.';end if;
 select array_agg(value::integer order by value::integer) into days from jsonb_array_elements_text(p_payload->'open_weekdays');
 if days is null or cardinality(days)<> (select count(distinct x) from unnest(days) x) then raise exception 'Choose at least one distinct operating weekday.';end if;
 insert into public.garden_forecast_budgets(month,payroll_cents,other_costs_cents,variable_bps,partner_repayments_cents,extra_cash_cents,open_weekdays,notes,updated_by)
 values(p_month,(p_payload->>'payroll_cents')::bigint,(p_payload->>'other_costs_cents')::bigint,(p_payload->>'variable_bps')::integer,(p_payload->>'partner_repayments_cents')::bigint,(p_payload->>'extra_cash_cents')::bigint,days,coalesce(trim(p_payload->>'notes'),''),actor)
 on conflict(month) do update set payroll_cents=excluded.payroll_cents,other_costs_cents=excluded.other_costs_cents,variable_bps=excluded.variable_bps,partner_repayments_cents=excluded.partner_repayments_cents,extra_cash_cents=excluded.extra_cash_cents,open_weekdays=excluded.open_weekdays,notes=excluded.notes,version=garden_forecast_budgets.version+1,updated_at=now(),updated_by=actor
 returning to_jsonb(garden_forecast_budgets.*) into answer;
 insert into public.garden_forecast_commands(id,actor,payload,result) values(p_request,actor,encoded,answer);
 return answer;
end;$$;
revoke all on function public.garden_forecast_save(date,jsonb,integer,uuid) from public,anon;
grant execute on function public.garden_forecast_save(date,jsonb,integer,uuid) to authenticated;
notify pgrst,'reload schema';
