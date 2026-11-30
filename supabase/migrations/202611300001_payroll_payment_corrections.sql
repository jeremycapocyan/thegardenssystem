-- Audited corrections to actual payments, not to frozen payroll earnings.
alter table public.garden_staff_cash add column voided_at timestamptz,add column void_reason text;

create function public.garden_staff_payment_correct(p_payment uuid,p_action text default 'preview',p_payload jsonb default '{}',p_expected text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
<<correction>>
declare c public.garden_staff_cash;e public.garden_expenses;eid uuid;opening date;posted date;assigned bigint;allocations jsonb;detail jsonb;fingerprint text;recovered bigint;maximum bigint;qty bigint;day date;account text;reference text;reason text;correct boolean;begin
 if not public.garden_is_team_admin() then raise exception 'Employee and payroll management permission required.' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtext('gardens-partner-finance'));
 perform 1 from public.garden_profiles where id=auth.uid() for share;
 if not public.garden_is_team_admin() then raise exception 'Employee and payroll management permission required.' using errcode='42501';end if;
 select employee_id into eid from public.garden_staff_cash where id=p_payment;
 if eid is null then raise exception 'Payment not found.';end if;
 perform pg_advisory_xact_lock(hashtext(eid::text));
 select * into c from public.garden_staff_cash where id=p_payment for update;
 if c.voided_at is not null then
  if p_action='void' then return jsonb_build_object('saved',true,'voided',true);end if;
  raise exception 'This payment has been removed. Refresh the payment history.';
 end if;
 select * into e from public.garden_expenses where staff_payment_id=p_payment for update;
 if e.id is null or e.amount_cents<>c.amount_cents or e.paid_on<>c.paid_on then raise exception 'The linked Wages expense does not match this payment. Ask a Finance admin to reconcile it first.';end if;
 perform 1 from public.garden_cash_settings for share;
 select start_date into opening from public.garden_cash_settings;
 perform 1 from public.garden_cash_allocations where expense_id=e.id for update;
 select coalesce(sum(amount_cents),0),coalesce(min(posted_on),c.paid_on),coalesce(jsonb_agg(to_jsonb(a) order by posted_on,id),'[]') into assigned,posted,allocations from public.garden_cash_allocations a where expense_id=e.id;
 if assigned>c.amount_cents or exists(select 1 from public.garden_cash_allocations where expense_id=e.id and (posted_on<>posted or onda_key is not null)) then raise exception 'This payment has conflicting account assignments or posting dates. Ask a Finance admin to reconcile them first.';end if;
 select coalesce(sum(amount_cents),0) into recovered from public.garden_advance_recoveries where cash_id=c.id;
 if c.kind='advance' then
  select amount_cents into maximum from public.garden_staff_requests where id=c.request_id;
  maximum=maximum-(select coalesce(sum(amount_cents),0) from public.garden_staff_cash where request_id=c.request_id and id<>c.id and voided_at is null);
 else
  select payable_cents into maximum from public.garden_payroll where id=c.payroll_id;
  maximum=maximum-(select coalesce(sum(amount_cents),0) from public.garden_staff_cash where payroll_id=c.payroll_id and id<>c.id and voided_at is null);
 end if;
 fingerprint=md5(jsonb_build_object('payment',to_jsonb(c),'expense',to_jsonb(e),'opening',opening,'allocations',allocations,'recovered',recovered,'maximum',maximum)::text);
 detail=jsonb_build_object('payment_id',c.id,'kind',c.kind,'paid_on',c.paid_on,'amount_cents',c.amount_cents,'reference',c.reference,'current_account',c.funding_account,'assignments',(select coalesce(jsonb_agg(jsonb_build_object('account',a->'account','amount_cents',a->'amount_cents','posted_on',a->'posted_on')),'[]') from jsonb_array_elements(allocations) a),'unassigned_cents',c.amount_cents-assigned,'posting_date',posted,'post_to_balances',opening is not null and c.paid_on>=opening,'opening_date',opening,'recovered_cents',recovered,'maximum_cents',maximum,'fingerprint',fingerprint);
 if p_action='preview' then return detail;end if;
 if p_action not in ('edit','void') or p_action is null then raise exception 'Choose Edit or Remove payment.';end if;
 reason=btrim(coalesce(p_payload->>'reason',''));
 if length(reason)<3 or length(reason)>1000 then raise exception 'Enter a correction reason (3 to 1,000 characters).';end if;
 if p_action='edit' then
  qty=(p_payload->>'amount_cents')::bigint;day=(p_payload->>'paid_on')::date;account=p_payload->>'account';reference=btrim(coalesce(p_payload->>'reference',''));
  if account is null or account not in ('cash','bank') then raise exception 'Choose Cash on hand or Bank.';end if;
  if opening is null then raise exception 'Ask a Finance admin to configure opening balances first.';end if;
  if qty is null or qty<=0 or qty>maximum then raise exception 'Payment must be positive and cannot exceed the remaining approved amount.';end if;
  if day is null or day<date '2000-01-01' or day>(clock_timestamp() at time zone 'Asia/Manila')::date then raise exception 'Choose the actual payment date, not a future date.';end if;
  if length(reference)>120 then raise exception 'Reference must be at most 120 characters.';end if;
  if recovered>0 and (qty<>c.amount_cents or day<>c.paid_on) then raise exception 'This advance was recovered in finalized payroll. Only its account or reference can be corrected.';end if;
  if day<>c.paid_on then posted=day;end if;
  correct=qty=c.amount_cents and day=c.paid_on and account is not distinct from c.funding_account and reference=c.reference and case when day<opening then assigned=0 else jsonb_array_length(allocations)=1 and assigned=qty and exists(select 1 from public.garden_cash_allocations a where expense_id=e.id and a.account=correction.account and staff_cash_id=c.id) end;
  if correct then return detail||jsonb_build_object('saved',true);end if;
 elsif recovered>0 then raise exception 'This advance was recovered in finalized payroll and cannot be removed. Resolve that payroll recovery first.';
 end if;
 if p_expected is null or p_expected<>fingerprint then raise exception 'Payment or related records changed. Refresh and review again.' using errcode='40001';end if;
 perform set_config('gardens.staff_cash_write','on',true);perform set_config('gardens.staff_cash_correction','on',true);
 delete from public.garden_cash_allocations where expense_id=e.id;
 if p_action='void' then
  update public.garden_staff_cash set voided_at=clock_timestamp(),void_reason=reason where id=c.id;
  delete from public.garden_expenses where id=e.id;
 else
  update public.garden_staff_cash set paid_on=day,amount_cents=qty,funding_account=account,reference=correction.reference where id=c.id;
  if c.paid_on<>day or c.amount_cents<>qty or c.reference<>reference then update public.garden_expenses set paid_on=day,amount_cents=qty,reference=correction.reference where id=e.id;end if;
  if day>=opening then insert into public.garden_cash_allocations(id,account,posted_on,expense_id,amount_cents,staff_cash_id,created_by,updated_by) values(c.id,account,posted,e.id,qty,c.id,auth.uid(),auth.uid());end if;
 end if;
 perform set_config('gardens.staff_cash_write','off',true);perform set_config('gardens.staff_cash_correction','off',true);
 insert into public.garden_audit(table_name,record_id,action,before_record,after_record,actor_id) values('garden_staff_cash',c.id,'PAYMENT_'||upper(p_action),jsonb_build_object('payment',to_jsonb(c),'expense',to_jsonb(e),'allocations',allocations),jsonb_build_object('reason',reason,'account',account,'paid_on',day,'amount_cents',qty,'reference',reference),auth.uid());
 if p_action='void' then return jsonb_build_object('saved',true,'voided',true);end if;
 return public.garden_staff_payment_correct(p_payment)||jsonb_build_object('saved',true);
end;$$;
revoke all on function public.garden_staff_payment_correct(uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.garden_staff_payment_correct(uuid,text,jsonb,text) to authenticated;

do $m$declare definition text;f regprocedure;begin
 definition=replace(pg_get_functiondef('public.garden_guard_staff_expense()'::regprocedure),chr(13),'');
 definition=replace(definition,'begin', $trusted$begin
  if coalesce(current_setting('gardens.staff_cash_correction',true),'')='on' and current_user=(select pg_get_userbyid(proowner) from pg_proc where oid='public.garden_staff_payment_correct(uuid,text,jsonb,text)'::regprocedure) then if tg_op='DELETE' then return old;end if;return new;end if;$trusted$);execute definition;
 foreach f in array array['public.garden_team_command(text,jsonb)'::regprocedure,'public.garden_payroll_preview(uuid,date)'::regprocedure,'public.garden_team_snapshot()'::regprocedure,'public.garden_payroll_cutoff_summary(date)'::regprocedure,'public.garden_prepare_payroll_report(uuid,uuid,uuid)'::regprocedure] loop
  definition=replace(pg_get_functiondef(f),chr(13),'');
  definition=replace(definition,'from public.garden_staff_cash where employee_id=', 'from public.garden_staff_cash where voided_at is null and employee_id=');
  definition=replace(definition,'from public.garden_staff_cash where request_id=', 'from public.garden_staff_cash where voided_at is null and request_id=');
  definition=replace(definition,'from public.garden_staff_cash where payroll_id=', 'from public.garden_staff_cash where voided_at is null and payroll_id=');
  definition=replace(definition,'from public.garden_staff_cash where kind=', 'from public.garden_staff_cash where voided_at is null and kind=');
  definition=replace(definition,'from public.garden_staff_cash t)', 'from public.garden_staff_cash t where t.voided_at is null)');
  if f='public.garden_team_command(text,jsonb)'::regprocedure then definition=replace(definition,'if c.id is not null then', 'if c.id is not null then if c.voided_at is not null then raise exception ''This payment was removed. Use a new payment reference.'';end if;');end if;
  execute definition;
 end loop;
end;$m$;
notify pgrst,'reload schema';
