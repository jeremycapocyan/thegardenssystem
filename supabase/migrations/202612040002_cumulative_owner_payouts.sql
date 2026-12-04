-- Payment headers are metadata. Only the existing payout rows affect cash and ROI.
create table public.garden_owner_payments (
 id uuid primary key, owner text not null check(owner in ('Genesis','Ken','Jeremy')),
 paid_on date not null,through_month date not null check(extract(day from through_month)=1),
 amount_cents bigint not null check(amount_cents between 1 and 999999999999),
 account text not null check(account in ('cash','bank')),reference text not null default '' check(length(reference)<=120),
 notes text not null default '' check(length(notes)<=1000),version integer not null default 1,
 voided_at timestamptz,created_at timestamptz not null default now(),created_by uuid references auth.users,
 updated_at timestamptz not null default now(),updated_by uuid references auth.users,reason text not null default ''
);
alter table public.garden_payouts add column owner_payment_id uuid references public.garden_owner_payments;
create index garden_payout_payment on public.garden_payouts(owner_payment_id);
create table public.garden_owner_payment_actions (
 id uuid primary key,actor uuid not null references auth.users,payload_hash text not null,result jsonb not null
);
alter table public.garden_owner_payments enable row level security;
alter table public.garden_owner_payment_actions enable row level security;
revoke all on public.garden_owner_payments,public.garden_owner_payment_actions from public,anon,authenticated;
grant select on public.garden_owner_payments to authenticated;
create policy finance_read on public.garden_owner_payments for select to authenticated using(public.garden_is_member());
create trigger log_change after insert or update or delete on public.garden_owner_payments for each row execute function public.garden_log_change();
create policy owner_payment_audit_read on public.garden_audit for select to authenticated using(table_name='garden_owner_payments' and public.garden_is_admin());
create policy owner_payment_audit_boundary on public.garden_audit as restrictive for select to authenticated using(table_name<>'garden_owner_payments' or public.garden_is_admin());

-- Shared, read-only cumulative balances. As-of controls payment visibility, never source snapshots.
create function public.garden_owner_balances(p_month date,p_asof date,p_owner text default null,p_exclude uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare first_day date; m date; person text;s public.garden_owner_settlements;b jsonb;dist jsonb;gross bigint;forty bigint;withheld bigint;paid bigint;balance bigint;
 rows jsonb;owners jsonb='[]';previous bigint;selected bigint;confirmed bigint;estimated bigint;overpaid bigint;review boolean;
begin
 if not public.garden_is_member() then raise exception 'Finance access required.' using errcode='42501';end if;
 if p_month is null or p_month<>date_trunc('month',p_month)::date or p_month<date '2000-01-01' or p_month>date '2100-12-01'
   or p_asof is null or p_asof<date '2000-01-01' or p_asof>date '2100-12-31'
   or (p_owner is not null and p_owner not in ('Genesis','Ken','Jeremy')) then raise exception 'Choose valid owner reporting dates.';end if;
 select date_trunc('month',min(d))::date into first_day from (
  select business_date d from public.garden_income union all select paid_on from public.garden_expenses
  union all select settlement_month from public.garden_payouts union all select month from public.garden_owner_settlements
 ) dates;
 foreach person in array array['Genesis','Ken','Jeremy'] loop
  if p_owner is not null and person<>p_owner then continue;end if;
  rows='[]';previous=0;selected=0;confirmed=0;estimated=0;overpaid=0;m=first_day;
  while m<=p_month loop
   select * into s from public.garden_owner_settlements where month=m and reversed_at is null;
   if s.id is not null then
    select v into b from jsonb_array_elements(s.snapshot->'owners')v where v->>'owner'=person;
    gross=(b->>'entitlement')::bigint;withheld=case when (m+interval '1 month - 1 day')::date<=p_asof then coalesce((b->>'withheld')::bigint,0) else 0 end;
    review=s.profit_hash<>md5(public.garden_partner_profit(m)::text);
   else
    dist=public.garden_distribution_basis(m,(m+interval '1 month - 1 day')::date);
    gross=greatest(0,(dist->>'payout_basis_cents')::bigint);forty=floor((gross::numeric*40+50)/100);
    gross=case when person='Jeremy' then gross-forty*2 else forty end;withheld=0;review=false;
   end if;
   select coalesce(sum(amount_cents),0) into paid from public.garden_payouts where owner=person and settlement_month=m and paid_on<=p_asof
     and (p_exclude is null or owner_payment_id is distinct from p_exclude);
   balance=gross-withheld-paid;
   rows=rows||jsonb_build_array(jsonb_build_object('month',m,'entitlement',gross,'withheld',withheld,'paid',paid,'balance',balance,'confirmed',s.id is not null,'needs_review',review));
   if m<p_month then previous=previous+greatest(0,balance);else selected=greatest(0,balance);end if;
   if s.id is not null then confirmed=confirmed+greatest(0,balance);else estimated=estimated+greatest(0,balance);end if;
   overpaid=overpaid+greatest(0,-balance);m=(m+interval '1 month')::date;
  end loop;
  owners=owners||jsonb_build_array(jsonb_build_object('owner',person,'months',rows,'previous_unpaid',previous,'selected_unpaid',selected,'confirmed_unpaid',confirmed,'estimated_unpaid',estimated,'total_unpaid',previous+selected,'overpaid',overpaid));
 end loop;
 return owners;
end;$$;

create function public.garden_owner_payment_preview(p_action text,p_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior public.garden_owner_payments;person text;through_day date;pay_day date;amount bigint;today date=(now() at time zone 'Asia/Manila')::date;
 b jsonb;r jsonb;available bigint=0;remaining bigint;take bigint;allocations jsonb='[]';blockers jsonb='[]';fingerprint text;opening date;
begin
 if not public.garden_is_admin() then raise exception 'Finance management permission required.' using errcode='42501';end if;
 if p_id is null or p_action is null or p_action not in ('create','edit','void') then raise exception 'Choose a payment action.';end if;
 select * into prior from public.garden_owner_payments where id=p_id;
 if (p_action='create' and prior.id is not null) or (p_action<>'create' and (prior.id is null or prior.voided_at is not null)) then raise exception 'Payment changed or is no longer available. Refresh history.';end if;
 person=case when p_action='create' then p_payload->>'owner' else prior.owner end;
 through_day=case when p_action='void' then prior.through_month else (p_payload->>'through_month')::date end;
 pay_day=case when p_action='void' then prior.paid_on else (p_payload->>'paid_on')::date end;
 amount=case when p_action='void' then prior.amount_cents else (p_payload->>'amount_cents')::bigint end;
 if person is null or person not in ('Genesis','Ken','Jeremy') or through_day is null or through_day<>date_trunc('month',through_day)::date
   or through_day>date_trunc('month',today)::date or pay_day is null or pay_day>today then raise exception 'Choose a valid owner, month and actual payment date.';end if;
 if p_action<>'create' and length(btrim(coalesce(p_payload->>'reason','')))<3 then raise exception 'Enter a correction reason.';end if;
 if p_action<>'void' then
  select start_date into opening from public.garden_cash_settings;
  if opening is null or pay_day<opening then raise exception 'Set opening balances and use a payment date on or after that date.';end if;
  if p_payload->>'account' is null or p_payload->>'account' not in ('cash','bank') then raise exception 'Choose Cash on hand or Bank.';end if;
  if amount is null or amount<=0 or amount>999999999999 then raise exception 'Enter a valid positive payment amount.';end if;
 end if;
 b=public.garden_owner_balances(through_day,today,person,case when p_action='create' then null else p_id end)->0;
 if p_action<>'void' then
  if (b->>'overpaid')::bigint>0 then blockers=blockers||jsonb_build_array('Resolve earlier overpayments before making another combined payment.');end if;
  remaining=amount;
  for r in select v from jsonb_array_elements(b->'months')v loop
   if (r->>'needs_review')::boolean then blockers=blockers||jsonb_build_array('Review changed confirmed settlement: '||(r->>'month'));end if;
   if (r->>'balance')::bigint>0 and ((r->>'month')::date+interval '1 month - 1 day')::date<=pay_day then
    if not (r->>'confirmed')::boolean then blockers=blockers||jsonb_build_array('Confirm unpaid calendar month: '||(r->>'month'));
    elsif not (r->>'needs_review')::boolean and (r->>'month')::date<date_trunc('month',today)::date then
     available=available+(r->>'balance')::bigint;take=least(greatest(0,remaining),(r->>'balance')::bigint);
     if take>0 then allocations=allocations||jsonb_build_array(jsonb_build_object('month',r->>'month','amount_cents',take));remaining=remaining-take;end if;
    end if;
   end if;
  end loop;
  if amount>available then blockers=blockers||jsonb_build_array('Payment exceeds the confirmed unpaid balance.');end if;
 end if;
 fingerprint=md5(jsonb_build_object('action',p_action,'id',p_id,'payload',p_payload,'balance',b,'prior',to_jsonb(prior),
  'settlements',(select coalesce(jsonb_agg(to_jsonb(t) order by id),'[]') from public.garden_owner_settlements t),
  'payouts',(select coalesce(jsonb_agg(to_jsonb(t) order by id),'[]') from public.garden_payouts t),
  'assignments',(select coalesce(jsonb_agg(to_jsonb(t) order by id),'[]') from public.garden_cash_allocations t where payout_id in (select id from public.garden_payouts where owner_payment_id=p_id)),
  'opening',(select to_jsonb(t) from public.garden_cash_settings t))::text);
 return jsonb_build_object('fingerprint',fingerprint,'allocations',allocations,'blockers',blockers,'available_cents',available);
end;$$;

create function public.garden_owner_payment_command(p_action text,p_id uuid,p_retry uuid,p_payload jsonb,p_expected text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior public.garden_owner_payment_actions;signature text;preview jsonb;r jsonb;pid uuid;result jsonb;person text;
begin
 if not public.garden_is_admin() then raise exception 'Finance management permission required.' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtext('gardens-partner-finance'));
 perform 1 from public.garden_profiles where id=auth.uid() for share;
 if not public.garden_is_admin() then raise exception 'Finance management permission required.' using errcode='42501';end if;
 if p_retry is null then raise exception 'A retry key is required.';end if;
 signature=md5(jsonb_build_array(p_action,p_id,p_payload,p_expected)::text);
 select * into prior from public.garden_owner_payment_actions where id=p_retry;
 if prior.id is not null then
  if prior.actor<>auth.uid() or prior.payload_hash<>signature then raise exception 'Retry key was already used for different details.';end if;
  return prior.result;
 end if;
 preview=public.garden_owner_payment_preview(p_action,p_id,p_payload);
 if preview->>'fingerprint' is distinct from p_expected then raise exception 'Records changed after preview. Refresh and review again.' using errcode='40001';end if;
 if jsonb_array_length(preview->'blockers')>0 then raise exception '%',preview->'blockers';end if;
 perform set_config('gardens.owner_payment_write','on',true);
 if p_action<>'create' then
  -- Remove assignments first; parent guards must never observe stranded funds.
  delete from public.garden_cash_allocations where payout_id in (select id from public.garden_payouts where owner_payment_id=p_id);
  delete from public.garden_payouts where owner_payment_id=p_id;
 end if;
 if p_action='void' then
  update public.garden_owner_payments set voided_at=now(),version=version+1,reason=btrim(p_payload->>'reason'),updated_at=now(),updated_by=auth.uid() where id=p_id;
 else
  select owner into person from public.garden_owner_payments where id=p_id;
  person=coalesce(person,p_payload->>'owner');
  insert into public.garden_owner_payments(id,owner,paid_on,through_month,amount_cents,account,reference,notes,created_by,updated_by)
  values(p_id,person,(p_payload->>'paid_on')::date,(p_payload->>'through_month')::date,(p_payload->>'amount_cents')::bigint,p_payload->>'account',coalesce(p_payload->>'reference',''),coalesce(p_payload->>'notes',''),auth.uid(),auth.uid())
  on conflict(id) do update set paid_on=excluded.paid_on,through_month=excluded.through_month,amount_cents=excluded.amount_cents,account=excluded.account,reference=excluded.reference,notes=excluded.notes,version=garden_owner_payments.version+1,reason=btrim(p_payload->>'reason'),updated_at=now(),updated_by=auth.uid();
  for r in select v from jsonb_array_elements(preview->'allocations')v loop
   pid=gen_random_uuid();
   insert into public.garden_payouts(id,owner,paid_on,settlement_month,amount_cents,reference,notes,owner_payment_id)
   values(pid,person,(p_payload->>'paid_on')::date,(r->>'month')::date,(r->>'amount_cents')::bigint,coalesce(p_payload->>'reference',''),coalesce(p_payload->>'notes',''),p_id);
   insert into public.garden_cash_allocations(id,account,posted_on,payout_id,amount_cents,created_by,updated_by)
   values(gen_random_uuid(),p_payload->>'account',(p_payload->>'paid_on')::date,pid,(r->>'amount_cents')::bigint,auth.uid(),auth.uid());
  end loop;
 end if;
 perform set_config('gardens.owner_payment_write','off',true);
 result=jsonb_build_object('payment_id',p_id,'allocations',preview->'allocations');
 insert into public.garden_owner_payment_actions values(p_retry,auth.uid(),signature,result);return result;
end;$$;

-- No independent edit, delete, or account reassignment of a combined payment's pieces.
create function public.garden_owner_payment_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare linked boolean=false;rec uuid;
begin
 if tg_table_name='garden_payouts' then
  if tg_op<>'DELETE' then linked=new.owner_payment_id is not null;end if;
  if tg_op<>'INSERT' then linked=linked or old.owner_payment_id is not null;end if;
 else
  if tg_op<>'DELETE' then rec=new.payout_id;linked=exists(select 1 from public.garden_payouts where id=rec and owner_payment_id is not null);end if;
  if tg_op<>'INSERT' then rec=old.payout_id;linked=linked or exists(select 1 from public.garden_payouts where id=rec and owner_payment_id is not null);end if;
 end if;
 if linked and coalesce(current_setting('gardens.owner_payment_write',true),'')<>'on' then raise exception 'Use Owner payouts payment history to correct the entire combined payment.' using errcode='42501';end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;
create trigger owner_payment_guard before insert or update or delete on public.garden_payouts for each row execute function public.garden_owner_payment_guard();
create trigger owner_payment_guard before insert or update or delete on public.garden_cash_allocations for each row execute function public.garden_owner_payment_guard();

do $$declare definition text;begin
 definition=pg_get_functiondef('public.garden_snapshot()'::regprocedure);
 if position('''audit'',coalesce' in definition)=0 then raise exception 'Finance snapshot definition not recognized.';end if;
 execute replace(definition,'''audit'',coalesce','''owner_payments'',coalesce((select jsonb_agg(to_jsonb(t) order by paid_on,id) from public.garden_owner_payments t),''[]''), ''audit'',coalesce');
 definition=pg_get_functiondef('public.garden_partner_preview(date)'::regprocedure);
 if position(' inputs=jsonb_build_object' in definition)=0 then raise exception 'Settlement preview definition not recognized.';end if;
 execute replace(definition,' inputs=jsonb_build_object',$patch$ if exists(select 1 from public.garden_owner_settlements where month>p_month and reversed_at is null)
 and exists(select 1 from public.garden_partner_debts d join public.garden_partner_fundings f on f.id=d.funding_id where f.state='funded' and f.start_month<=p_month and f.funded_on<(p_month+interval '1 month')::date)
 then blockers=blockers||jsonb_build_array('Reverse later confirmed settlements before confirming this earlier capital-recovery month. Reconfirm affected months in order.');end if;
 inputs=jsonb_build_object$patch$);
end;$$;
revoke all on function public.garden_owner_balances(date,date,text,uuid),public.garden_owner_payment_preview(text,uuid,jsonb),public.garden_owner_payment_command(text,uuid,uuid,jsonb,text),public.garden_owner_payment_guard() from public,anon;
grant execute on function public.garden_owner_balances(date,date,text,uuid),public.garden_owner_payment_preview(text,uuid,jsonb),public.garden_owner_payment_command(text,uuid,uuid,jsonb,text) to authenticated;
notify pgrst,'reload schema';
