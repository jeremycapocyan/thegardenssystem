-- One receipt can cover more than one distinct court booking.
drop index public.garden_refund_receipt_duplicate;
create unique index garden_refund_receipt_duplicate on public.garden_refund_requests(
 receipt_sha,(data->>'email'),(data->>'starts_at'),(data->>'service'),
 (coalesce(data->>'court','')),(coalesce(data->>'booking_reference',''))
);
do $m$declare def text;needle text;replacement text;begin
 def=replace(pg_get_functiondef('public.garden_refund_submit(uuid,jsonb,text,text,text)'::regprocedure),chr(13),'');
 needle='where receipt_sha=p_sha and data->>''email''=p_data->>''email'' and data->>''starts_at''=p_data->>''starts_at'';';
 replacement='where receipt_sha=p_sha and data->>''email''=p_data->>''email'' and data->>''starts_at''=p_data->>''starts_at'' and data->>''service''=p_data->>''service'' and coalesce(data->>''court'','''')=coalesce(p_data->>''court'','''') and coalesce(data->>''booking_reference'','''')=coalesce(p_data->>''booking_reference'','''');';
 if position(needle in def)=0 then raise exception 'Refund duplicate identity hook not found.';end if;
 execute replace(def,needle,replacement);
end;$m$;
notify pgrst,'reload schema';
