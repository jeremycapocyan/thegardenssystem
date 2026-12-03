-- Customer requests are private. Only actual payments enter the finance ledger.
create table public.garden_refund_requests (
 id uuid primary key, code text not null unique, submitted_at timestamptz not null default now(),
 data jsonb not null, receipt_path text not null, receipt_sha text not null,
 state text not null default 'pending' check(state in ('pending','approved','rejected','completed')),
 booking_key text,category_id uuid references public.garden_categories,approved_cents bigint not null default 0 check(approved_cents between 0 and 999999999999),
 approved_at timestamptz,note text not null default '',version integer not null default 1,
 updated_by uuid references public.garden_profiles
);
create unique index garden_refund_receipt_duplicate on public.garden_refund_requests(receipt_sha,(data->>'email'),(data->>'starts_at'));
create unique index garden_refund_booking_claim on public.garden_refund_requests(booking_key) where state in ('approved','completed');
create table public.garden_refund_payments (
 id uuid primary key,request_id uuid not null references public.garden_refund_requests,
 paid_on date not null,amount_cents bigint not null check(amount_cents between 1 and 999999999999),
 account text not null check(account in ('cash','bank')),reference text not null,
 income_id uuid not null unique references public.garden_income deferrable initially deferred,created_income boolean not null,
 onda_identity text unique,created_at timestamptz not null default now(),created_by uuid not null references public.garden_profiles,
 voided_at timestamptz,reason text not null default ''
);
create table public.garden_customer_vouchers (
 id uuid primary key,request_id uuid not null unique references public.garden_refund_requests,
 code text not null unique,amount_cents bigint not null check(amount_cents between 1 and 999999999999),
 issued_at timestamptz not null default now(),voided_at timestamptz,reason text not null default '',created_by uuid not null references public.garden_profiles
);
create table public.garden_voucher_redemptions (
 id uuid primary key,voucher_id uuid not null references public.garden_customer_vouchers,
 used_on date not null,booking_reference text not null,amount_cents bigint not null check(amount_cents between 1 and 999999999999),
 created_by uuid not null references public.garden_profiles,created_at timestamptz not null default now(),voided_at timestamptz,reason text not null default ''
);
create unique index garden_voucher_booking_once on public.garden_voucher_redemptions(voucher_id,booking_reference) where voided_at is null;
create table public.garden_refund_attempts(id uuid primary key,ip_key text not null,email_key text not null,payload_hash text not null,created_at timestamptz not null default now());
create index garden_refund_attempt_ip on public.garden_refund_attempts(ip_key,created_at);
create index garden_refund_attempt_email on public.garden_refund_attempts(email_key,created_at);
create table public.garden_refund_commands(id uuid primary key,actor uuid not null,payload jsonb not null,result jsonb not null);
create table public.garden_booking_value_claims(booking_key text primary key,request_id uuid not null references public.garden_refund_requests);
create index garden_refund_request_queue on public.garden_refund_requests(state,submitted_at desc);
create index garden_refund_payment_request on public.garden_refund_payments(request_id,paid_on) where voided_at is null;
create index garden_voucher_use_balance on public.garden_voucher_redemptions(voucher_id,used_on) where voided_at is null;
create index garden_booking_claim_request on public.garden_booking_value_claims(request_id);
create index garden_onda_return_booking on public.garden_onda_refunds((data->>'reference'));
create table public.garden_account_reconciliations (
 id uuid primary key,account text not null check(account in ('cash','bank','booking')),as_of date not null,
 observed_cents bigint not null,ledger_cents bigint not null,fingerprint text not null,
 reference text not null,created_at timestamptz not null default now(),created_by uuid not null references public.garden_profiles
);
alter table public.garden_income add column refund_payment_id uuid unique references public.garden_refund_payments deferrable initially deferred;
alter table public.garden_cash_allocations add column refund_payment_id uuid references public.garden_refund_payments deferrable initially deferred;
drop index public.garden_manual_daily_income;
create unique index garden_manual_daily_income on public.garden_income(business_date,category_id) where onda_key is null and refund_payment_id is null;
alter table public.garden_cash_allocations drop constraint garden_cash_allocation_signed_onda;
alter table public.garden_cash_allocations add constraint garden_cash_allocation_signed_source check(
 amount_cents between 1 and 999999999999 or (income_id is not null and (onda_key is not null or refund_payment_id is not null) and amount_cents between -999999999999 and -1));

do $$declare t text;begin
 foreach t in array array['garden_refund_requests','garden_refund_payments','garden_customer_vouchers','garden_voucher_redemptions','garden_refund_attempts','garden_refund_commands','garden_account_reconciliations','garden_booking_value_claims'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  if exists(select 1 from pg_roles where rolname='service_role') then execute format('grant select on public.%I to service_role',t);end if;
  if t not in ('garden_refund_attempts','garden_refund_commands','garden_booking_value_claims') then execute format('create trigger refund_audit after insert or update or delete on public.%I for each row execute function public.garden_log_change()',t);end if;
 end loop;
 if to_regclass('storage.buckets') is not null then
  insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('garden-refund-receipts','garden-refund-receipts',false,3000000,array['image/jpeg','image/png','image/webp']) on conflict(id) do update set public=false,file_size_limit=3000000,allowed_mime_types=array['image/jpeg','image/png','image/webp'];
  execute $p$create policy gardens_refund_receipts_private on storage.objects as restrictive for all to anon,authenticated using(bucket_id<>'garden-refund-receipts') with check(bucket_id<>'garden-refund-receipts')$p$;
 end if;
end;$$;
create policy garden_refunds_audit_read on public.garden_audit for select to authenticated using(table_name in ('garden_refund_requests','garden_refund_payments','garden_customer_vouchers','garden_voucher_redemptions','garden_account_reconciliations') and public.garden_is_admin());
create policy garden_refunds_audit_boundary on public.garden_audit as restrictive for select to authenticated using(table_name not in ('garden_refund_requests','garden_refund_payments','garden_customer_vouchers','garden_voucher_redemptions','garden_account_reconciliations') or public.garden_is_admin());

create function public.garden_refund_reserve(p_id uuid,p_ip text,p_email text,p_hash text) returns boolean
language plpgsql security definer set search_path='' as $$declare a public.garden_refund_attempts;begin
 if p_ip !~ '^[a-f0-9]{64}$' or p_email !~ '^[a-f0-9]{64}$' or p_hash !~ '^[a-f0-9]{64}$' then raise exception 'Invalid submission.';end if;
 perform pg_advisory_xact_lock(hashtext('gardens-refund-submissions'));
 delete from public.garden_refund_attempts where created_at<now()-interval '30 days';
 select * into a from public.garden_refund_attempts where id=p_id;
 if found then if a.payload_hash<>p_hash or a.email_key<>p_email then raise exception 'This submission changed. Start a new request.';end if;return true;end if;
 if (select count(*) from public.garden_refund_attempts where ip_key=p_ip and created_at>now()-interval '15 minutes')>=5 or
 (select count(*) from public.garden_refund_attempts where email_key=p_email and created_at>now()-interval '1 day')>=3 then raise exception 'Too many submissions. Please try again later.' using errcode='P0003';end if;
 insert into public.garden_refund_attempts values(p_id,p_ip,p_email,p_hash,now());return true;
end;$$;
create function public.garden_refund_submit(p_id uuid,p_data jsonb,p_path text,p_sha text,p_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$declare r public.garden_refund_requests;s timestamptz;e timestamptz;begin
 perform pg_advisory_xact_lock(hashtext('gardens-refund-submissions'));
 if not exists(select 1 from public.garden_refund_attempts where id=p_id and payload_hash=p_hash and created_at>now()-interval '1 day') then raise exception 'Submission expired. Start again.';end if;
 select * into r from public.garden_refund_requests where id=p_id;
 if found then return jsonb_build_object('code',r.code,'id',r.id);end if;
 s=(p_data->>'starts_at')::timestamptz;e=(p_data->>'ends_at')::timestamptz;
 if s is null or e is null or e<=s or e-s>interval '24 hours' or now()<s-interval '48 hours' then raise exception 'Requests open 48 hours before the session starts.';end if;
 if coalesce(p_data->>'resolution','') not in ('refund','reschedule','voucher') or coalesce(p_data->>'reason','') not in ('Rain','Emergency') or
 coalesce(p_data->>'email','')!~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(coalesce(p_data->>'name','')) not between 1 and 120 or
 coalesce((p_data->>'amount_cents')::bigint,0) not between 1 and 999999999999 or p_path<>p_id::text or p_sha!~ '^[a-f0-9]{64}$' then raise exception 'Check the request details.';end if;
 if p_data->>'resolution'='refund' and (coalesce(p_data->>'mode','') not in ('cash','bank') or (p_data->>'mode'='bank' and (coalesce(p_data->>'bank_name','')='' or coalesce(p_data->>'account_name','')='' or coalesce(p_data->>'account_number','')=''))) then raise exception 'Complete the refund payment details.';end if;
 select * into r from public.garden_refund_requests where receipt_sha=p_sha and data->>'email'=p_data->>'email' and data->>'starts_at'=p_data->>'starts_at';
 if found then return jsonb_build_object('code',r.code,'id',r.id);end if;
 insert into public.garden_refund_requests(id,code,data,receipt_path,receipt_sha) values(p_id,'GR-'||upper(replace(p_id::text,'-','')),p_data,p_path,p_sha) returning * into r;
 return jsonb_build_object('code',r.code,'id',r.id);
end;$$;

-- These helpers never expose customer information to finance viewers.
create function public.garden_refund_finance_payments() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(v order by v->>'paid_on',v->>'id'),'[]') from (
  select jsonb_build_object('id',p.id,'request_id',p.request_id,'paid_on',p.paid_on,'amount_cents',p.amount_cents,'account',p.account,'reference',p.reference,'voided_at',p.voided_at) v from public.garden_refund_payments p
  union all
  select jsonb_build_object('id','onda:'||o.identity,'request_id','','paid_on',o.data->>'date','amount_cents',(o.data->>'amount')::bigint,'account',coalesce(e.account,'unassigned'),'reference',(o.data->>'reference')||' · Onda','voided_at',null)
  from public.garden_onda_refunds o left join public.garden_onda_entry_links e on e.key='refund:'||o.identity
  where not exists(select 1 from public.garden_refund_payments p where p.onda_identity=o.identity and p.voided_at is null)
 ) q;
$$;
revoke all on function public.garden_refund_finance_payments() from public,anon,authenticated;
create function public.garden_refund_summary(p_start date,p_end date,p_asof date) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 if not public.garden_is_member() then raise exception 'Finance viewing permission required.' using errcode='42501';end if;
 return jsonb_build_object(
 'paid_cents',coalesce((select sum((p->>'amount_cents')::bigint) from jsonb_array_elements(public.garden_refund_finance_payments()) p where p->>'voided_at' is null and (p->>'paid_on')::date between p_start and p_end),0),
 'outstanding_refunds_cents',coalesce((select sum(greatest(0,r.approved_cents-coalesce((select sum(p.amount_cents) from public.garden_refund_payments p where p.request_id=r.id and p.voided_at is null and p.paid_on<=p_asof),0))) from public.garden_refund_requests r where r.state in ('approved','completed') and r.data->>'resolution'='refund' and (r.approved_at at time zone 'Asia/Manila')::date<=p_asof),0),
 'voucher_credit_cents',coalesce((select sum(v.amount_cents-coalesce((select sum(d.amount_cents) from public.garden_voucher_redemptions d where d.voucher_id=v.id and d.voided_at is null and d.used_on<=p_asof),0)) from public.garden_customer_vouchers v where v.voided_at is null and (v.issued_at at time zone 'Asia/Manila')::date<=p_asof),0),
 'pending_count',(select count(*) from public.garden_refund_requests where state='pending' and (submitted_at at time zone 'Asia/Manila')::date<=p_asof),
 'overdue_count',(select count(*) from public.garden_refund_requests r where r.state='approved' and r.data->>'resolution'='refund' and (r.approved_at at time zone 'Asia/Manila')::date+3<p_asof and r.approved_cents>coalesce((select sum(p.amount_cents) from public.garden_refund_payments p where p.request_id=r.id and p.voided_at is null and p.paid_on<=p_asof),0)));
end;$$;

create function public.garden_refund_workspace(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 perform public.garden_onda_actor(p_actor);
 perform set_config('request.jwt.claim.sub',p_actor::text,true);
 return jsonb_build_object(
 'requests',coalesce((select jsonb_agg(to_jsonb(r) order by submitted_at desc) from public.garden_refund_requests r),'[]'),
 'payments',coalesce((select jsonb_agg(to_jsonb(r) order by paid_on desc) from public.garden_refund_payments r),'[]'),
 'vouchers',coalesce((select jsonb_agg(to_jsonb(r) order by issued_at desc) from public.garden_customer_vouchers r),'[]'),
 'redemptions',coalesce((select jsonb_agg(to_jsonb(r) order by used_on desc) from public.garden_voucher_redemptions r),'[]'),
 'imported_returns',coalesce((select jsonb_agg(jsonb_build_object('identity',o.identity,'reference',o.data->>'reference','date',o.data->>'date','amount_cents',(o.data->>'amount')::bigint,'account',coalesce(e.account,'unassigned'),'request_id',p.request_id) order by o.data->>'date' desc) from public.garden_onda_refunds o left join public.garden_onda_entry_links e on e.key='refund:'||o.identity left join public.garden_refund_payments p on p.onda_identity=o.identity and p.voided_at is null),'[]'),
 'summary',public.garden_refund_summary('1900-01-01','2100-01-01',(now() at time zone 'Asia/Manila')::date));
end;$$;

create function public.garden_refund_link_guard() returns trigger
language plpgsql security definer set search_path='' as $$declare managed boolean;source_id uuid;begin
 if tg_table_name='garden_cash_allocations' and tg_op<>'DELETE' then
  select refund_payment_id into source_id from public.garden_income where id=new.income_id;
  if source_id is not null then new.refund_payment_id=source_id;end if;
 end if;
 managed=case when tg_op='INSERT' then new.refund_payment_id is not null when tg_op='DELETE' then old.refund_payment_id is not null else old.refund_payment_id is not null or new.refund_payment_id is not null end;
 if managed and not (current_user=(select pg_get_userbyid(proowner) from pg_proc where oid='public.garden_refund_command(uuid,uuid,text,jsonb)'::regprocedure) and (coalesce(current_setting('gardens.refunds_write',true),'')='on')) then raise exception 'Manage this linked refund in Refunds & Booking Requests.' using errcode='42501';end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;

create function public.garden_refund_command(p_actor uuid,p_id uuid,p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r public.garden_refund_requests;pay public.garden_refund_payments;v public.garden_customer_vouchers;
 prior public.garden_refund_commands;inc public.garden_income;aid uuid;iid uuid;amount bigint;paid bigint;gross bigint;opening date;d date;acc text;ref text;why text;answer jsonb;original jsonb;newid uuid;uses bigint;begin
 perform public.garden_onda_actor(p_actor);perform pg_advisory_xact_lock(hashtext('gardens-partner-finance'));
 perform 1 from public.garden_profiles where id=p_actor for share;perform public.garden_onda_actor(p_actor);
 select * into prior from public.garden_refund_commands where id=p_id;
 if found then if prior.actor<>p_actor or prior.payload<>jsonb_build_object('action',p_action,'data',p) then raise exception 'This action key was already used. Refresh.';end if;return prior.result;end if;
 perform set_config('request.jwt.claim.sub',p_actor::text,true);perform set_config('gardens.refunds_write','on',true);perform set_config('gardens.onda_write','on',true);
 select * into r from public.garden_refund_requests where id=(p->>'request_id')::uuid for update;
 if not found then raise exception 'Request not found.';end if;
 if r.version is distinct from (p->>'version')::integer then raise exception 'Request changed. Refresh before saving.' using errcode='40001';end if;
 why=trim(coalesce(p->>'reason',''));ref=trim(coalesce(p->>'reference',''));
 if length(why)>1500 or length(ref)>200 then raise exception 'Shorten the note or reference.';end if;
 select coalesce(sum(amount_cents),0) into paid from public.garden_refund_payments where request_id=r.id and voided_at is null;
 if p_action='approve' then
  if r.state<>'pending' then raise exception 'Only pending requests can be approved.';end if;
  ref=upper(trim(p->>'booking_key'));gross=(p->>'gross_cents')::bigint;
  if coalesce(ref,'')='' or length(ref)>120 or gross is null or gross not between 1 and 999999999999 or gross<>(r.data->>'amount_cents')::bigint then raise exception 'Verify the full customer payment. It must match the receipt amount requested; reject and request a corrected submission if incorrect.';end if;
  if not coalesce((p->>'verified')::boolean,false) then raise exception 'Verify the receipt, session times and original payment before approval.';end if;
  if exists(select 1 from public.garden_booking_value_claims where booking_key=ref) then raise exception 'This booking value is already reserved or used by another request. Review its refund, replacement booking or voucher history.';end if;
  if not exists(select 1 from public.garden_categories where id=(p->>'category_id')::uuid and kind='income' and active) then raise exception 'Choose the original income category.';end if;
  select data into original from public.garden_onda_transactions where reference=ref;
  if found and (original->>'gross')::bigint<>gross then raise exception 'Receipt amount does not match the Onda gross customer payment.';end if;
  if (select coalesce(sum((data->>'amount')::bigint),0) from public.garden_onda_refunds where data->>'reference'=ref)>gross then raise exception 'Existing returns exceed this payment. Reconcile them before approval.';end if;
  if r.data->>'resolution'<>'refund' and exists(select 1 from public.garden_onda_refunds where data->>'reference'=ref) then raise exception 'A cash refund already exists. Reconcile it before issuing credit or rescheduling.';end if;
  update public.garden_refund_requests set state='approved',booking_key=ref,category_id=(p->>'category_id')::uuid,approved_cents=gross,approved_at=now(),note=why where id=r.id;
  insert into public.garden_booking_value_claims values(ref,r.id);
  if r.data->>'resolution'='voucher' then
   insert into public.garden_customer_vouchers(id,request_id,code,amount_cents,created_by) values(p_id,r.id,'GV-'||upper(replace(p_id::text,'-','')),gross,p_actor);
   update public.garden_refund_requests set state='completed' where id=r.id;
  end if;
 elsif p_action='reject' then
  if r.state<>'pending' or why='' then raise exception 'Only pending requests can be rejected; give the reason.';end if;
  update public.garden_refund_requests set state='rejected',note=why where id=r.id;
 elsif p_action='reschedule' then
  if r.state not in ('approved','completed') or r.data->>'resolution'<>'reschedule' or why='' or ref='' then raise exception 'Confirm the approved replacement booking and enter its reference and details.';end if;
  if (p->>'starts_at')::timestamptz is null or (p->>'ends_at')::timestamptz<=(p->>'starts_at')::timestamptz or (p->>'starts_at')::timestamptz<now() then raise exception 'Choose a future confirmed replacement session.';end if;
  if exists(select 1 from public.garden_booking_value_claims where booking_key=upper(ref) and request_id<>r.id) then raise exception 'The replacement booking is already linked to another request.';end if;
  delete from public.garden_booking_value_claims where request_id=r.id and booking_key=r.data->>'replacement_reference' and booking_key<>r.booking_key and booking_key<>upper(ref);
  insert into public.garden_booking_value_claims values(upper(ref),r.id) on conflict(booking_key) do nothing;
  update public.garden_refund_requests set state='completed',note=why,data=data||jsonb_build_object('confirmed_start',p->>'starts_at','confirmed_end',p->>'ends_at','replacement_reference',ref) where id=r.id;
 elsif p_action in ('pay','edit_payment') then
  if r.state not in ('approved','completed') or r.data->>'resolution'<>'refund' then raise exception 'Approve this refund first.';end if;
  amount=(p->>'amount_cents')::bigint;d=(p->>'paid_on')::date;acc=p->>'account';
  if amount is null or amount not between 1 and 999999999999 or d is null or d>(now() at time zone 'Asia/Manila')::date or d<date '2000-01-01' or coalesce(acc,'') not in ('cash','bank') or ref='' then raise exception 'Enter the actual payment date, positive amount, Cash/Bank account and reference.';end if;
  select start_date into opening from public.garden_cash_settings;if opening is null then raise exception 'Set opening account balances first.';end if;
  if p_action='edit_payment' then
   select * into pay from public.garden_refund_payments where id=(p->>'payment_id')::uuid and request_id=r.id and voided_at is null for update;
   if not found or why='' then raise exception 'Select an active payment and give a correction reason.';end if;
   if (not pay.created_income or pay.onda_identity is not null) and (amount<>pay.amount_cents or d<>pay.paid_on) then raise exception 'An existing linked refund retains its source amount and date. Reconcile that source first.';end if;
   paid=paid-pay.amount_cents;newid=pay.id;iid=pay.income_id;
  else newid=p_id;iid=nullif(p->>'existing_income_id','')::uuid;end if;
  if paid+amount>r.approved_cents then raise exception 'Payments cannot exceed the verified full refund amount.';end if;
  if iid is null and exists(select 1 from public.garden_onda_refunds o where o.data->>'reference'=r.booking_key and not exists(select 1 from public.garden_refund_payments q where q.onda_identity=o.identity and q.voided_at is null)) then raise exception 'Link the existing Onda return(s) first; do not pay them again.';end if;
  if iid is not null then
   select * into inc from public.garden_income where id=iid for update;
   if not found then raise exception 'Linked income entry not found.';end if;
   if p_action='pay' and (inc.refund_payment_id is not null or inc.amount_cents<>-amount or inc.business_date<>d or inc.category_id<>r.category_id or (inc.onda_reference is not null and inc.onda_reference<>r.booking_key)) then raise exception 'Existing refund amount, date, category or booking does not match. Reconcile it first.';end if;
  else iid=gen_random_uuid();end if;
  if p_action='pay' then
   insert into public.garden_refund_payments(id,request_id,paid_on,amount_cents,account,reference,income_id,created_income,onda_identity,created_by)
   values(newid,r.id,d,amount,acc,ref,iid,nullif(p->>'existing_income_id','') is null,case when inc.onda_key like 'refund:%' then substring(inc.onda_key from 8) end,p_actor);
   if nullif(p->>'existing_income_id','') is null then
    insert into public.garden_income(id,business_date,category_id,amount_cents,notes,refund_payment_id,payment_account) values(iid,d,r.category_id,-amount,'Customer refund · '||r.code,newid,acc);
   end if;
  end if;
  update public.garden_income set business_date=d,amount_cents=-amount,refund_payment_id=newid,payment_account=acc where id=iid;
  delete from public.garden_cash_allocations where income_id=iid;
  if d>=opening then
   insert into public.garden_cash_allocations(id,income_id,account,amount_cents,posted_on,refund_payment_id,onda_key,created_by,updated_by) values(gen_random_uuid(),iid,acc,-amount,d,newid,inc.onda_key,p_actor,p_actor);
  end if;
  update public.garden_refund_payments set paid_on=d,amount_cents=amount,account=acc,reference=ref,reason=why where id=newid;
  if inc.onda_key is not null then
   update public.garden_onda_entry_links set account=acc,allocation_id=(select id from public.garden_cash_allocations where income_id=iid limit 1) where key=inc.onda_key;
  end if;
  update public.garden_refund_requests set state=case when paid+amount=approved_cents then 'completed' else 'approved' end where id=r.id;
 elsif p_action='void_payment' then
  select * into pay from public.garden_refund_payments where id=(p->>'payment_id')::uuid and request_id=r.id and voided_at is null for update;
  if not found or why='' then raise exception 'Select an active payment and give a reason.';end if;
  if pay.onda_identity is not null then raise exception 'This refund is recorded by Onda. Reconcile the Onda source rather than deleting its payment.';end if;
  if not pay.created_income then raise exception 'This payment links an existing return. Reconcile that source rather than removing the payment.';end if;
  if pay.created_income then
   delete from public.garden_cash_allocations where income_id=pay.income_id;
   -- Retain the source ID as a zero-valued, hidden correction record for audit.
   update public.garden_income set amount_cents=0,onda_hidden=true where id=pay.income_id;
  else update public.garden_income set refund_payment_id=null where id=pay.income_id;update public.garden_cash_allocations set refund_payment_id=null where income_id=pay.income_id;end if;
  update public.garden_refund_payments set voided_at=now(),reason=why where id=pay.id;
  update public.garden_refund_requests set state='approved' where id=r.id;
 elsif p_action in ('redeem','void_redemption','void_voucher') then
  select * into v from public.garden_customer_vouchers where request_id=r.id and voided_at is null for update;
  if not found then raise exception 'Active voucher not found.';end if;
  select coalesce(sum(amount_cents),0) into uses from public.garden_voucher_redemptions where voucher_id=v.id and voided_at is null;
  if p_action='redeem' then
   amount=(p->>'amount_cents')::bigint;d=(p->>'used_on')::date;
   if amount is null or amount<=0 or amount+uses>v.amount_cents or ref='' or d is null or d<(v.issued_at at time zone 'Asia/Manila')::date or d>(now() at time zone 'Asia/Manila')::date then raise exception 'Check the voucher balance, redemption date and booking reference.';end if;
   if exists(select 1 from public.garden_onda_transactions where reference=upper(ref) and (data->>'net')::bigint>0 and data->>'status'='Paid') then raise exception 'This booking already has recorded cash income. Separate any actual top-up and verify it before recording voucher use.';end if;
   if exists(select 1 from public.garden_booking_value_claims where booking_key=upper(ref) and request_id<>r.id) then raise exception 'This booking value is already linked to another request.';end if;
   insert into public.garden_booking_value_claims values(upper(ref),r.id) on conflict(booking_key) do nothing;
   insert into public.garden_voucher_redemptions(id,voucher_id,used_on,booking_reference,amount_cents,created_by) values(p_id,v.id,d,upper(ref),amount,p_actor);
  elsif p_action='void_voucher' then
   if uses>0 or why='' then raise exception 'Only an unused voucher can be voided; give the reason.';end if;
   update public.garden_customer_vouchers set voided_at=now(),reason=why where id=v.id;
   update public.garden_refund_requests set state='rejected',note=why where id=r.id;
   delete from public.garden_booking_value_claims where request_id=r.id;
  else
   if why='' then raise exception 'Give the redemption correction reason.';end if;
   select booking_reference into ref from public.garden_voucher_redemptions where id=(p->>'redemption_id')::uuid and voucher_id=v.id and voided_at is null;
   update public.garden_voucher_redemptions set voided_at=now(),reason=why where id=(p->>'redemption_id')::uuid and voucher_id=v.id and voided_at is null;
   if not found then raise exception 'Active redemption not found.';end if;
   delete from public.garden_booking_value_claims where request_id=r.id and booking_key=ref and booking_key<>r.booking_key and not exists(select 1 from public.garden_voucher_redemptions where booking_reference=ref and voided_at is null);
  end if;
 else raise exception 'Unknown request action.';end if;
 update public.garden_refund_requests set version=version+1,updated_by=p_actor where id=r.id;
 answer=jsonb_build_object('id',p_id,'request_id',r.id,'action',p_action);
 insert into public.garden_refund_commands values(p_id,p_actor,jsonb_build_object('action',p_action,'data',p),answer);
 return answer;
end;$$;
create trigger garden_refund_income_guard before insert or update or delete on public.garden_income for each row execute function public.garden_refund_link_guard();
create trigger garden_refund_allocation_guard before insert or update or delete on public.garden_cash_allocations for each row execute function public.garden_refund_link_guard();

do $$declare f text;begin
 foreach f in array array['garden_refund_reserve(uuid,text,text,text)','garden_refund_submit(uuid,jsonb,text,text,text)','garden_refund_workspace(uuid)','garden_refund_command(uuid,uuid,text,jsonb)'] loop
  execute 'revoke all on function public.'||f||' from public,anon,authenticated';
  if exists(select 1 from pg_roles where rolname='service_role') then execute 'grant execute on function public.'||f||' to service_role';end if;
 end loop;
end;$$;
revoke all on function public.garden_refund_summary(date,date,date) from public,anon;
grant execute on function public.garden_refund_summary(date,date,date) to authenticated;
revoke all on function public.garden_refund_link_guard() from public,anon,authenticated;
create function public.garden_refund_receipt(p_actor uuid,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 perform public.garden_onda_actor(p_actor);
 return (select jsonb_build_object('path',receipt_path,'sha256',receipt_sha) from public.garden_refund_requests where id=p_id);
end;$$;
revoke all on function public.garden_refund_receipt(uuid,uuid) from public,anon,authenticated;
do $$begin if exists(select 1 from pg_roles where rolname='service_role') then grant execute on function public.garden_refund_receipt(uuid,uuid) to service_role;end if;end;$$;
notify pgrst,'reload schema';

create function public.garden_account_position(p_account text,p_asof date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare opening public.garden_cash_settings;assigned jsonb;moves jsonb;total bigint;begin
 if not public.garden_is_member() then raise exception 'Finance viewing permission required.' using errcode='42501';end if;
 if coalesce(p_account,'') not in ('cash','bank','booking') or p_asof is null then raise exception 'Choose an account and closing date.';end if;
 select * into opening from public.garden_cash_settings;
 if opening.start_date is null or p_asof<opening.start_date then return jsonb_build_object('available',false);end if;
 select coalesce(jsonb_agg(jsonb_build_array(a.id,a.amount_cents,a.posted_on,a.income_id,a.expense_id,a.payout_id) order by a.id),'[]'),coalesce(sum(case when a.income_id is not null then a.amount_cents else -a.amount_cents end),0)
 into assigned,total from public.garden_cash_allocations a where a.account=p_account and a.posted_on between opening.start_date and p_asof;
 select coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]'),total+coalesce(sum(case when to_account=p_account then amount_cents else 0 end-case when from_account=p_account then amount_cents else 0 end),0)
 into moves,total from public.garden_cash_movements m where m.moved_on between opening.start_date and p_asof and (m.to_account=p_account or m.from_account=p_account);
 total=total+case p_account when 'cash' then opening.cash when 'bank' then opening.bank else opening.booking end;
 return jsonb_build_object('available',true,'ledger_cents',total,'fingerprint',md5(jsonb_build_array(p_account,p_asof,to_jsonb(opening),assigned,moves)::text));
end;$$;
create function public.garden_reconciliation_workspace(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 perform public.garden_onda_actor(p_actor);perform set_config('request.jwt.claim.sub',p_actor::text,true);
 return jsonb_build_object('checks',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('current',public.garden_account_position(r.account,r.as_of)) order by created_at desc) from public.garden_account_reconciliations r),'[]'),
 'latest_onda_end',(select max((parsed->>'end')::date) from public.garden_onda_imports where state='confirmed'),
 'missing_references',(select count(*) from public.garden_expenses where trim(reference)='')+(select count(*) from public.garden_payouts where trim(reference)=''));
end;$$;
create function public.garden_reconciliation_position(p_actor uuid,p_account text,p_asof date) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 perform public.garden_onda_actor(p_actor);perform set_config('request.jwt.claim.sub',p_actor::text,true);
 return public.garden_account_position(p_account,p_asof);
end;$$;
create function public.garden_reconciliation_save(p_actor uuid,p_id uuid,p_account text,p_asof date,p_observed bigint,p_reference text,p_fingerprint text) returns jsonb
language plpgsql security definer set search_path='' as $$declare pos jsonb;r public.garden_account_reconciliations;begin
 perform public.garden_onda_actor(p_actor);perform pg_advisory_xact_lock(hashtext('gardens-partner-finance'));perform set_config('request.jwt.claim.sub',p_actor::text,true);
 select * into r from public.garden_account_reconciliations where id=p_id;
 if found then
  if r.created_by<>p_actor or r.account<>p_account or r.as_of<>p_asof or r.observed_cents<>p_observed or r.reference<>trim(p_reference) then raise exception 'This check key was already used. Refresh.';end if;
  return to_jsonb(r);
 end if;
 if p_asof>(now() at time zone 'Asia/Manila')::date or p_observed is null or abs(p_observed)>999999999999 or coalesce(trim(p_reference),'')='' or length(p_reference)>300 then raise exception 'Enter an actual closing balance, date and statement/reference note.';end if;
 pos=public.garden_account_position(p_account,p_asof);
 if not (pos->>'available')::boolean then raise exception 'Balances are unavailable before the opening date.';end if;
 if pos->>'fingerprint' is distinct from p_fingerprint then raise exception 'Account records changed. Refresh the comparison.' using errcode='40001';end if;
 insert into public.garden_account_reconciliations values(p_id,p_account,p_asof,p_observed,(pos->>'ledger_cents')::bigint,p_fingerprint,trim(p_reference),now(),p_actor) returning * into r;
 return to_jsonb(r);
end;$$;
revoke all on function public.garden_account_position(text,date) from public,anon;
grant execute on function public.garden_account_position(text,date) to authenticated;
revoke all on function public.garden_reconciliation_workspace(uuid),public.garden_reconciliation_save(uuid,uuid,text,date,bigint,text,text) from public,anon,authenticated;
revoke all on function public.garden_reconciliation_position(uuid,text,date) from public,anon,authenticated;
do $$begin if exists(select 1 from pg_roles where rolname='service_role') then grant execute on function public.garden_reconciliation_workspace(uuid),public.garden_reconciliation_save(uuid,uuid,text,date,bigint,text,text),public.garden_reconciliation_position(uuid,text,date) to service_role;end if;end;$$;

-- Preview provenance contains no customer contact or bank information.
alter function public.garden_onda_context(uuid) rename to garden_onda_context_before_refunds;
create function public.garden_onda_context(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$declare b jsonb;q jsonb;begin
 perform public.garden_onda_actor(p_actor);b=public.garden_onda_context_before_refunds(p_actor);
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'reference',r.booking_key,'date',p.paid_on,'amount',p.amount_cents,'account',p.account,'income_id',p.income_id,'onda_identity',p.onda_identity) order by p.id),'[]') into q from public.garden_refund_payments p join public.garden_refund_requests r on r.id=p.request_id where p.voided_at is null;
 return b||jsonb_build_object('refund_payments',q,'voucher_bookings',coalesce((select jsonb_agg(booking_reference) from public.garden_voucher_redemptions where voided_at is null),'[]'),'fingerprint',md5((b->>'fingerprint')||q::text||coalesce((select jsonb_agg(to_jsonb(x) order by x.id)::text from public.garden_voucher_redemptions x),'[]')));
end;$$;
revoke all on function public.garden_onda_context_before_refunds(uuid),public.garden_onda_context(uuid) from public,anon,authenticated;
do $$begin if exists(select 1 from pg_roles where rolname='service_role') then grant execute on function public.garden_onda_context(uuid) to service_role;end if;end;$$;

create function public.garden_refund_import_link(p_plan jsonb,p_accounts jsonb) returns void
language plpgsql security definer set search_path='' as $$declare entry jsonb;match jsonb;p public.garden_refund_payments;r public.garden_refund_requests;i public.garden_income;k text;alloc uuid;acc text;begin
 perform set_config('gardens.refunds_write','on',true);
 for entry in select * from jsonb_array_elements(p_plan->'entries') loop
  k=entry->>'key';acc=coalesce(p_accounts->>k,entry->>'account');
  select * into p from public.garden_refund_payments where onda_identity=substring(k from 8) and k like 'refund:%' and voided_at is null;
  if found and (p.amount_cents<>-(entry->>'amount_cents')::bigint or p.paid_on<>(entry->>'date')::date or p.account<>acc) then raise exception 'A linked paid refund changed in Onda. Reconcile it in Refunds before importing.';end if;
 end loop;
 for match in select * from jsonb_array_elements(coalesce(p_plan->'refund_matches','[]')) loop
  select * into p from public.garden_refund_payments where id=(match->>'payment_id')::uuid and voided_at is null for update;
  select * into r from public.garden_refund_requests where id=p.request_id;
  k='refund:'||(match->>'identity');
  select value into entry from jsonb_array_elements(p_plan->'entries') where value->>'key'=k;
  acc=coalesce(p_accounts->>k,entry->>'account');
  if p.id is null or entry is null or p.onda_identity is not null or p.amount_cents<>-(entry->>'amount_cents')::bigint or p.paid_on<>(entry->>'date')::date or p.account<>acc or r.booking_key<>entry->>'reference' then raise exception 'Refund match changed. Refresh and review again.' using errcode='40001';end if;
  select * into i from public.garden_income where id=p.income_id for update;
  if i.refund_payment_id<>p.id or i.amount_cents<>-p.amount_cents or i.business_date<>p.paid_on or i.onda_key is not null then raise exception 'Refund source changed. Refresh the preview.';end if;
  select id into alloc from public.garden_cash_allocations where income_id=i.id limit 1;
  insert into public.garden_onda_entry_links(key,income_id,allocation_id,account,method,last_amount,last_notes) values(k,i.id,alloc,p.account,'Cash',i.amount_cents,i.notes);
  update public.garden_income set onda_key=k,onda_reference=r.booking_key,payment_method='Cash' where id=i.id;
  update public.garden_refund_payments set onda_identity=match->>'identity' where id=p.id;
  update public.garden_refund_requests set version=version+1 where id=r.id;
 end loop;
end;$$;
revoke all on function public.garden_refund_import_link(jsonb,jsonb) from public,anon,authenticated;
do $m$declare def text;needle text;begin
 def=replace(pg_get_functiondef('public.garden_onda_confirm_transactions(uuid,uuid,jsonb,jsonb,boolean)'::regprocedure),chr(13),'');
 needle='perform set_config(''gardens.onda_write'',''on'',true);';
 if position(needle in def)=0 then raise exception 'Onda confirmation hook not found.';end if;
 def=replace(def,needle,needle||' perform public.garden_refund_import_link(r.plan,p_accounts);');
 execute def;
end;$m$;

-- Add only financial aggregates to the general report snapshot.
alter function public.garden_finance_report_snapshot() rename to garden_finance_report_before_refunds;
create function public.garden_finance_report_snapshot() returns jsonb
language plpgsql stable security definer set search_path='' as $$declare b jsonb;begin
 if not public.garden_is_member() then raise exception 'Finance viewing permission required.' using errcode='42501';end if;
 b=public.garden_finance_report_before_refunds();
 return b||jsonb_build_object('refund_summary',public.garden_refund_summary('1900-01-01','2100-01-01',(now() at time zone 'Asia/Manila')::date),
 'reconciliation_checks',coalesce((select jsonb_agg(jsonb_build_object('account',c.account,'as_of',c.as_of,'ledger_cents',c.ledger_cents,'observed_cents',c.observed_cents,'stale',c.fingerprint is distinct from public.garden_account_position(c.account,c.as_of)->>'fingerprint')) from public.garden_account_reconciliations c),'[]'),
 'refund_finance',jsonb_build_object('payments',public.garden_refund_finance_payments(),
 'credits',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'amount_cents',v.amount_cents,'issued_at',v.issued_at,'voided_at',v.voided_at)) from public.garden_customer_vouchers v),'[]'),
 'redemptions',coalesce((select jsonb_agg(jsonb_build_object('voucher_id',d.voucher_id,'amount_cents',d.amount_cents,'used_on',d.used_on,'voided_at',d.voided_at)) from public.garden_voucher_redemptions d),'[]'),
 'obligations',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'approved_at',r.approved_at,'amount_cents',r.approved_cents,'state',r.state)) from public.garden_refund_requests r where data->>'resolution'='refund' and state in ('approved','completed')),'[]')));
end;$$;
revoke all on function public.garden_finance_report_before_refunds(),public.garden_finance_report_snapshot() from public,anon;
grant execute on function public.garden_finance_report_snapshot() to authenticated;
notify pgrst,'reload schema';
