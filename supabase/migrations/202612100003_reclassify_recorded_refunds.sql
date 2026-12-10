-- Explicit, audited reclassification of earlier tracker-issued refunds.
-- Keep the original payment/source/allocation IDs and the actual cash movement.
do $migration$ declare definition text;needle text;replacement text;begin
 definition=replace(pg_get_functiondef('public.garden_refund_command(uuid,uuid,text,jsonb)'::regprocedure),chr(13),'');
 needle=$old$ elsif (p_action='pay' and nullif(p->>'existing_income_id','') is null)$old$;
 replacement=$new$ elsif p_action='reclassify_expense' then
  select * into pay from public.garden_refund_payments where id=(p->>'payment_id')::uuid and request_id=r.id and voided_at is null for update;
  if not found or why='' then raise exception 'Select an active refund payment and give a reclassification reason.';end if;
  if pay.created_expense or pay.expense_id is not null then raise exception 'This refund is already recorded in Expenses.';end if;
  if not pay.created_income or pay.onda_identity is not null then raise exception 'Only tracker-issued refunds can be moved here. Reconcile imported Onda returns separately.';end if;
  if exists(select 1 from public.garden_owner_settlements where reversed_at is null and month>=date_trunc('month',pay.paid_on)::date) then raise exception 'A confirmed owner settlement includes this refund. Review and reverse the affected settlement before reclassification.';end if;
  select * into inc from public.garden_income where id=pay.income_id for update;
  if not found or inc.refund_payment_id is distinct from pay.id or inc.amount_cents<>-pay.amount_cents or inc.business_date<>pay.paid_on or inc.onda_key is not null then raise exception 'Refund source is inconsistent. Reconcile its amount, date and source link first.';end if;
  perform 1 from public.garden_cash_allocations where income_id=inc.id for update;
  select coalesce(sum(amount_cents),0) into amount from public.garden_cash_allocations where income_id=inc.id;
  if (amount<>0 and amount<>-pay.amount_cents) or exists(select 1 from public.garden_cash_allocations where income_id=inc.id and (amount_cents>=0 or account<>pay.account or refund_payment_id is distinct from pay.id)) then raise exception 'Refund account assignments are inconsistent. Reconcile them before reclassification.';end if;
  select id into refund_category from public.garden_categories where kind='expense' and name='Customer refunds';
  if refund_category is null then insert into public.garden_categories(kind,name,active) values('expense','Customer refunds',true) returning id into refund_category;
  else update public.garden_categories set active=true where id=refund_category and not active;end if;
  expense=gen_random_uuid();
  insert into public.garden_expenses(id,paid_on,category_id,payment_kind,amount_cents,reference,notes,refund_payment_id)
  values(expense,pay.paid_on,refund_category,'operating',pay.amount_cents,left(pay.reference,120),'Customer refund · '||r.code,pay.id);
  update public.garden_cash_allocations set income_id=null,expense_id=expense,amount_cents=-amount_cents,onda_key=null,updated_at=now(),updated_by=p_actor where income_id=inc.id;
  update public.garden_income set amount_cents=0,onda_hidden=true where id=inc.id;
  update public.garden_refund_payments set expense_id=expense,created_expense=true,created_income=false,reason=why where id=pay.id;
 elsif (p_action='pay' and nullif(p->>'existing_income_id','') is null)$new$;
 if position(needle in definition)=0 then raise exception 'Refund expense command hook not found.';end if;
 definition=replace(definition,needle,replacement);
 needle=$old$  if pay.onda_identity is not null then
   update public.garden_onda_entry_links set account=acc where key='refund:'||pay.onda_identity;
   update public.garden_income set payment_account=acc where id=pay.income_id;
  end if;$old$;
 replacement=$new$  if pay.income_id is not null then
   update public.garden_income set business_date=d,payment_account=acc where id=pay.income_id;
  end if;
  if pay.onda_identity is not null then
   update public.garden_onda_entry_links set account=acc where key='refund:'||pay.onda_identity;
  end if;$new$;
 if position(needle in definition)=0 then raise exception 'Refund expense correction hook not found.';end if;
 execute replace(definition,needle,replacement);

 -- An explicitly reclassified payment already has a zero-value source marker.
 -- Reuse it when an Onda report later matches the refund, retaining source IDs.
 definition=replace(pg_get_functiondef('public.garden_refund_import_link(jsonb,jsonb)'::regprocedure),chr(13),'');
 needle=$old$   insert into public.garden_income(id,business_date,category_id,amount_cents,notes,refund_payment_id,onda_key,onda_reference,payment_method,payment_account,onda_hidden)
   values(gen_random_uuid(),p.paid_on,r.category_id,0,entry->>'notes',p.id,k,r.booking_key,'Cash',p.account,true) returning * into i;$old$;
 replacement=$new$   if p.income_id is not null then
    select * into i from public.garden_income where id=p.income_id for update;
    if not found or i.refund_payment_id is distinct from p.id or i.amount_cents<>0 or i.business_date<>p.paid_on or i.onda_key is not null or not i.onda_hidden or exists(select 1 from public.garden_cash_allocations where income_id=i.id) then raise exception 'Earlier refund marker changed. Reconcile it before importing.';end if;
    update public.garden_income set notes=entry->>'notes',onda_key=k,onda_reference=r.booking_key,payment_method='Cash',payment_account=p.account where id=i.id returning * into i;
   else
    insert into public.garden_income(id,business_date,category_id,amount_cents,notes,refund_payment_id,onda_key,onda_reference,payment_method,payment_account,onda_hidden)
    values(gen_random_uuid(),p.paid_on,r.category_id,0,entry->>'notes',p.id,k,r.booking_key,'Cash',p.account,true) returning * into i;
   end if;$new$;
 if position(needle in definition)=0 then raise exception 'Refund import marker hook not found.';end if;
 execute replace(definition,needle,replacement);
end $migration$;
notify pgrst,'reload schema';
