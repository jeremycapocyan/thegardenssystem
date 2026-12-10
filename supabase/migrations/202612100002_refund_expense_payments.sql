-- Future tracker-issued refunds are expenses. Existing income-backed refunds stay unchanged.
alter table public.garden_refund_payments alter column income_id drop not null;
alter table public.garden_refund_payments add column expense_id uuid unique references public.garden_expenses on delete set null deferrable initially deferred,
 add column created_expense boolean not null default false;
alter table public.garden_expenses add column refund_payment_id uuid unique references public.garden_refund_payments deferrable initially deferred;
create trigger garden_refund_expense_guard before insert or update or delete on public.garden_expenses for each row execute function public.garden_refund_link_guard();

do $migration$ declare definition text;needle text;replacement text;begin
 definition=replace(pg_get_functiondef('public.garden_refund_command(uuid,uuid,text,jsonb)'::regprocedure),chr(13),'');
 needle='prior public.garden_refund_commands;';
 if position(needle in definition)=0 then raise exception 'Refund command declarations not recognized.';end if;
 definition=replace(definition,needle,'expense uuid;refund_category uuid; prior public.garden_refund_commands;');
 needle=$old$ elsif p_action in ('pay','edit_payment') then$old$;
 replacement=$new$ elsif (p_action='pay' and nullif(p->>'existing_income_id','') is null)
 or (p_action='edit_payment' and exists(select 1 from public.garden_refund_payments where id=nullif(p->>'payment_id','')::uuid and request_id=r.id and created_expense and voided_at is null)) then
  if r.state not in ('approved','completed') or r.data->>'resolution'<>'refund' then raise exception 'Approve this refund first.';end if;
  amount=(p->>'amount_cents')::bigint;d=(p->>'paid_on')::date;acc=p->>'account';
  if amount is null or amount not between 1 and 999999999999 or d is null or d>(now() at time zone 'Asia/Manila')::date or d<date '2000-01-01' or coalesce(acc,'') not in ('cash','bank') or ref='' then raise exception 'Enter the actual payment date, positive amount, Cash/Bank account and reference.';end if;
  if length(ref)>120 then raise exception 'Use a payment reference of up to 120 characters.';end if;
  select start_date into opening from public.garden_cash_settings;
  if opening is null then raise exception 'Set opening account balances first.';end if;
  if p_action='edit_payment' then
   select * into pay from public.garden_refund_payments where id=(p->>'payment_id')::uuid and request_id=r.id and created_expense and voided_at is null for update;
   if not found or why='' then raise exception 'Select an active payment and give a correction reason.';end if;
   if pay.onda_identity is not null and (amount<>pay.amount_cents or d<>pay.paid_on) then raise exception 'An existing linked refund retains its source amount and date. Reconcile that source first.';end if;
   paid=paid-pay.amount_cents;newid=pay.id;expense=pay.expense_id;
   if expense is null then raise exception 'Linked refund expense is missing. Reconcile this payment first.';end if;
  else
   if exists(select 1 from public.garden_onda_refunds o where o.data->>'reference'=r.booking_key and not exists(select 1 from public.garden_refund_payments q where q.onda_identity=o.identity and q.voided_at is null)) then raise exception 'Link the existing Onda return(s) first; do not pay them again.';end if;
   newid=p_id;expense=gen_random_uuid();
  end if;
  if paid+amount>r.approved_cents then raise exception 'Payments cannot exceed the verified full refund amount.';end if;
  select id into refund_category from public.garden_categories where kind='expense' and name='Customer refunds';
  if refund_category is null then insert into public.garden_categories(kind,name,active) values('expense','Customer refunds',true) returning id into refund_category;
  else update public.garden_categories set active=true where id=refund_category and not active;end if;
  if p_action='pay' then
   insert into public.garden_refund_payments(id,request_id,paid_on,amount_cents,account,reference,income_id,created_income,expense_id,created_expense,created_by)
   values(newid,r.id,d,amount,acc,ref,null,false,expense,true,p_actor);
   insert into public.garden_expenses(id,paid_on,category_id,payment_kind,amount_cents,reference,notes,refund_payment_id)
   values(expense,d,refund_category,'operating',amount,ref,'Customer refund · '||r.code,newid);
  end if;
  delete from public.garden_cash_allocations where expense_id=expense;
  update public.garden_expenses set paid_on=d,amount_cents=amount,reference=ref where id=expense;
  if d>=opening then
   insert into public.garden_cash_allocations(id,expense_id,account,amount_cents,posted_on,refund_payment_id,created_by,updated_by)
   values(gen_random_uuid(),expense,acc,amount,d,newid,p_actor,p_actor);
  end if;
  update public.garden_refund_payments set paid_on=d,amount_cents=amount,account=acc,reference=ref,reason=why where id=newid;
  if pay.onda_identity is not null then
   update public.garden_onda_entry_links set account=acc where key='refund:'||pay.onda_identity;
   update public.garden_income set payment_account=acc where id=pay.income_id;
  end if;
  update public.garden_refund_requests set state=case when paid+amount=approved_cents then 'completed' else 'approved' end where id=r.id;
 elsif p_action='void_payment' and exists(select 1 from public.garden_refund_payments where id=nullif(p->>'payment_id','')::uuid and request_id=r.id and created_expense and voided_at is null) then
  select * into pay from public.garden_refund_payments where id=(p->>'payment_id')::uuid and request_id=r.id and created_expense and voided_at is null for update;
  if why='' then raise exception 'Give the payment correction reason.';end if;
  if pay.onda_identity is not null then raise exception 'This refund is recorded by Onda. Reconcile the Onda source rather than deleting its payment.';end if;
  delete from public.garden_cash_allocations where expense_id=pay.expense_id;
  delete from public.garden_expenses where id=pay.expense_id;
  update public.garden_refund_payments set voided_at=now(),reason=why where id=pay.id;
  update public.garden_refund_requests set state='approved' where id=r.id;
 elsif p_action in ('pay','edit_payment') then$new$;
 if position(needle in definition)=0 then raise exception 'Refund payment hook not found.';end if;
 execute replace(definition,needle,replacement);
 -- Include only financial source identifiers in private import previews.
 definition=pg_get_functiondef('public.garden_onda_context(uuid)'::regprocedure);
 needle=$old$'income_id',p.income_id,'onda_identity',p.onda_identity$old$;
 if position(needle in definition)=0 then raise exception 'Refund import context hook not found.';end if;
 execute replace(definition,needle,$new$'income_id',p.income_id,'expense_id',p.expense_id,'onda_identity',p.onda_identity$new$);
end $migration$;

-- A matched expense keeps its only cash outflow. A hidden zero-value import marker
-- retains Onda identities for overlap/retry protection without reducing income.
create or replace function public.garden_refund_import_link(p_plan jsonb,p_accounts jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare entry jsonb;match jsonb;p public.garden_refund_payments;r public.garden_refund_requests;i public.garden_income;x public.garden_expenses;k text;alloc uuid;acc text;source_amount bigint;
begin
 perform set_config('gardens.refunds_write','on',true);
 for entry in select * from jsonb_array_elements(p_plan->'entries') loop
  k=entry->>'key';acc=coalesce(p_accounts->>k,entry->>'account');
  select * into p from public.garden_refund_payments where onda_identity=substring(k from 8) and k like 'refund:%' and voided_at is null;
  source_amount=case when p.created_expense then (entry->>'refund_expense_cents')::bigint else -(entry->>'amount_cents')::bigint end;
  if found and (source_amount is null or p.amount_cents<>source_amount or p.paid_on<>(entry->>'date')::date or p.account<>acc or (p.created_expense and (entry->>'amount_cents')::bigint<>0)) then raise exception 'A linked paid refund changed in Onda. Reconcile it in Refunds before importing.';end if;
 end loop;
 for match in select * from jsonb_array_elements(coalesce(p_plan->'refund_matches','[]')) loop
  select * into p from public.garden_refund_payments where id=(match->>'payment_id')::uuid and voided_at is null for update;
  select * into r from public.garden_refund_requests where id=p.request_id;
  k='refund:'||(match->>'identity');
  select value into entry from jsonb_array_elements(p_plan->'entries') where value->>'key'=k;
  acc=coalesce(p_accounts->>k,entry->>'account');
  source_amount=case when p.created_expense then (entry->>'refund_expense_cents')::bigint else -(entry->>'amount_cents')::bigint end;
  if p.id is null or entry is null or p.onda_identity is not null or source_amount is null or p.amount_cents<>source_amount or p.paid_on<>(entry->>'date')::date or p.account<>acc or r.booking_key<>entry->>'reference' then raise exception 'Refund match changed. Refresh and review again.' using errcode='40001';end if;
  if p.created_expense then
   select * into x from public.garden_expenses where id=p.expense_id for update;
   if x.id is null or x.refund_payment_id is distinct from p.id or x.amount_cents<>p.amount_cents or x.paid_on<>p.paid_on or (entry->>'amount_cents')::bigint<>0 then raise exception 'Refund expense changed. Refresh the preview.';end if;
   if (select coalesce(sum(amount_cents),0) from public.garden_cash_allocations where expense_id=x.id and account=p.account)<>(case when p.paid_on>=(select start_date from public.garden_cash_settings) then p.amount_cents else 0 end) then raise exception 'Refund expense account assignment changed. Reconcile it first.';end if;
   insert into public.garden_income(id,business_date,category_id,amount_cents,notes,refund_payment_id,onda_key,onda_reference,payment_method,payment_account,onda_hidden)
   values(gen_random_uuid(),p.paid_on,r.category_id,0,entry->>'notes',p.id,k,r.booking_key,'Cash',p.account,true) returning * into i;
   alloc=null;
   update public.garden_refund_payments set income_id=i.id where id=p.id;
  else
   select * into i from public.garden_income where id=p.income_id for update;
   if i.refund_payment_id<>p.id or i.amount_cents<>-p.amount_cents or i.business_date<>p.paid_on or i.onda_key is not null then raise exception 'Refund source changed. Refresh the preview.';end if;
   select id into alloc from public.garden_cash_allocations where income_id=i.id limit 1;
  end if;
  insert into public.garden_onda_entry_links(key,income_id,allocation_id,account,method,last_amount,last_notes) values(k,i.id,alloc,p.account,'Cash',i.amount_cents,i.notes);
  update public.garden_income set onda_key=k,onda_reference=r.booking_key,payment_method='Cash' where id=i.id;
  update public.garden_refund_payments set onda_identity=match->>'identity' where id=p.id;
  update public.garden_refund_requests set version=version+1 where id=r.id;
 end loop;
end;$$;
revoke all on function public.garden_refund_import_link(jsonb,jsonb) from public,anon,authenticated;
notify pgrst,'reload schema';
