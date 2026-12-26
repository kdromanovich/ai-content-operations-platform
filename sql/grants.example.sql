-- Example for an existing, dedicated content_workflow role in a staging schema.
-- The setup operator must review policies on the original application tables separately.
begin;
grant usage on schema public to content_workflow;
grant select on public.system_settings to content_workflow;
grant select,insert,update on public.drafts to content_workflow;
grant select,insert,update on public.source_content,public.publications,public.video_jobs to content_workflow;
grant select,insert on public.content_text_posts,public.content_delivery_events,public.content_video_slots
  to content_workflow;
grant select,insert,update on public.content_deliveries to content_workflow;
do $$
declare t text; seq text;
begin
  foreach t in array array['publications','video_jobs','source_content','drafts'] loop
    if exists(select from information_schema.columns where table_schema='public' and table_name=t and column_name='id') then
      seq:=pg_get_serial_sequence('public.'||t,'id');
      if seq is not null then execute format('grant usage on sequence %s to content_workflow',seq); end if;
    end if;
  end loop;
  foreach t in array array['content_text_posts','content_delivery_events','content_deliveries','content_video_slots'] loop
    execute format('create policy workflow_rows on public.%I for all to content_workflow using (true) with check (true)',t);
  end loop;
end $$;
grant execute on function
  public.content_store_rss(jsonb),
  public.content_edit(bigint,integer,text,bigint),
  public.content_queue(bigint,integer,timestamptz,boolean,bigint),
  public.content_claim_publication(bigint),
  public.content_accept_wp(jsonb),
  public.content_start(text,text),
  public.content_finish(text,text,uuid,jsonb),
  public.content_video_claim(text,text,text),
  public.content_save_slot(text,jsonb)
to content_workflow;
-- Manual recovery remains with the operator.
commit;
