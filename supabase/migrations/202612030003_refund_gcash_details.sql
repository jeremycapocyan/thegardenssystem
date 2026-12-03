-- Change only future customer submissions. Historical cash requests remain unchanged.
do $m$declare def text;needle text;replacement text;begin
 def=replace(pg_get_functiondef('public.garden_refund_submit(uuid,jsonb,text,text,text)'::regprocedure),chr(13),'');
 needle=$old$if p_data->>'resolution'='refund' and (coalesce(p_data->>'mode','') not in ('cash','bank') or (p_data->>'mode'='bank' and (coalesce(p_data->>'bank_name','')='' or coalesce(p_data->>'account_name','')='' or coalesce(p_data->>'account_number','')=''))) then raise exception 'Complete the refund payment details.';end if;$old$;
 replacement=$new$if p_data->>'resolution'='refund' then
  if coalesce(p_data->>'mode','') not in ('gcash','bank') or trim(coalesce(p_data->>'account_name',''))='' then raise exception 'Choose GCash or Bank and enter the receiving account name and details.';end if;
  if p_data->>'mode'='gcash' and coalesce(p_data->>'account_number','')!~ '^09[0-9]{9}$' then raise exception 'Enter a valid GCash mobile number.';end if;
  if p_data->>'mode'='bank' and (trim(coalesce(p_data->>'bank_name',''))='' or coalesce(p_data->>'account_number','')!~ '^[0-9 -]{4,50}$' or length(regexp_replace(p_data->>'account_number','[^0-9]','','g'))<4) then raise exception 'Enter the bank name, account name and valid account number.';end if;
 end if;$new$;
 if position(needle in def)=0 then raise exception 'Refund receiving-detail validation hook not found.';end if;
 execute replace(def,needle,replacement);
end;$m$;
notify pgrst,'reload schema';
