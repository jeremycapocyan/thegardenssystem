-- New court-refund requests report actual usage. Historical request JSON stays untouched.
do $migration$
declare definition text;needle text;replacement text;
begin
 definition=replace(pg_get_functiondef('public.garden_refund_submit(uuid,jsonb,text,text,text)'::regprocedure),chr(13),'');
 needle=$old$ if p_data->>'resolution'='refund' then$old$;
 replacement=$new$ if p_data->>'service'='court' and p_data->>'resolution'='refund' then
  if coalesce(jsonb_typeof(p_data->'court_hours_used'),'null')<>'number'
    or coalesce(p_data->>'court_hours_used','') !~ '^[0-9]{1,2}(\.[0-9]{1,2})?$' then
   raise exception 'Enter hours of court used as zero or a positive number with up to two decimal places.';
  end if;
  if (p_data->>'court_hours_used')::numeric*3600 > extract(epoch from (e-s)) then
   raise exception 'Hours of court used cannot exceed your reserved session duration.';
  end if;
 end if;
 if p_data->>'resolution'='refund' then$new$;
 if position(needle in definition)=0 then raise exception 'Court refund usage validation hook not found.';end if;
 execute replace(definition,needle,replacement);
end $migration$;
notify pgrst,'reload schema';
