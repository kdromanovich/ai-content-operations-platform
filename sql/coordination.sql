-- Apply once to a staging copy with compatible application tables. See docs/DATA_CONTRACTS.md.
-- No credentials. Invoker functions execute with the calling role's table privileges.
begin;
alter table public.drafts add column revision integer not null default 1 check (revision > 0);
alter table public.publications add column draft_revision integer,
   add column approved_by bigint, add column approved_at timestamptz;
create unique index publication_decision_once on public.publications(draft_id, draft_revision);
create unique index wordpress_post_once on public.publications(external_id)
   where source = 'wordpress' and external_id is not null;
create unique index video_job_once on public.video_jobs(post_id);
create unique index knowledge_source_once on public.knowledge_base(platform, external_url);
create unique index source_key_once on public.source_content(source_id, external_id);

-- The daily RSS candidates do not belong to a source registry row. A plain
-- unique index containing a null source_id would still allow four duplicates.
create unique index standalone_rss_once on public.source_content(external_url)
  where source_id is null and platform='website' and external_url is not null;

create function public.content_store_rss(p_rows jsonb)
returns setof public.source_content language plpgsql set search_path = '' as $$
declare count_saved integer;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)<>4
    or (select count(distinct value->>'external_url') from jsonb_array_elements(p_rows))<>4
    or exists(
      select from jsonb_array_elements(p_rows) where
        jsonb_typeof(value->'external_url') is distinct from 'string'
        or (value->>'external_url') !~ '^https?://[^[:space:]]+$'
        or jsonb_typeof(value->'external_id') is distinct from 'number'
        or jsonb_typeof(value->'title') is distinct from 'string'
        or jsonb_typeof(value->'content') is distinct from 'string'
        or trim(value->>'title')='' or trim(value->>'content')=''
    ) then raise exception 'Expected four distinct RSS records'; end if;
  return query
    insert into public.source_content as origin
      (source_id,platform,external_id,external_url,title,content,views_count,likes_count,
       published_at,parsed_at,category)
    select null,'website',r.external_id,r.external_url,r.title,r.content,0,0,
      r.published_at,r.parsed_at,r.category
    from jsonb_to_recordset(p_rows) as r(external_id bigint,external_url text,title text,
      content text,published_at timestamptz,parsed_at timestamptz,category text)
    order by r.external_url
    on conflict(external_url) where source_id is null and platform='website' and external_url is not null
      do update set external_url=excluded.external_url
      where origin.title=excluded.title and origin.content=excluded.content
    returning *;
  get diagnostics count_saved = row_count;
  if count_saved<>4 then raise exception 'An RSS story changed. Review the source before reuse'; end if;
end $$;

create function public.content_edit(p_draft bigint,p_revision integer,p_content text,p_message bigint)
returns setof public.drafts language plpgsql set search_path = '' as $$
begin
  perform 1 from public.drafts where id=p_draft and revision=p_revision
    and telegram_message_id=p_message for update;
  if not found or coalesce(trim(p_content),'')='' then
    raise exception 'Stale draft, message mismatch or empty edit';
  end if;
  if exists(select from public.publications where draft_id=p_draft and draft_revision=p_revision) then
    raise exception 'Already approved. Create a new draft';
  end if;
  return query update public.drafts set content=p_content, revision=revision+1
    where id=p_draft and revision=p_revision returning *;
end $$;

create function public.content_queue(p_draft bigint,p_revision integer,p_when timestamptz,
                                     p_now boolean,p_editor bigint)
returns setof public.publications language plpgsql set search_path = '' as $$
declare approved_text text;
begin
  if p_editor is null or p_editor<=0 or p_now is null or not exists(
    select from public.system_settings where setting_key='admin_chat_id'
      and trim(setting_value::text)=p_editor::text
  ) then raise exception 'Unknown editor'; end if;
  select content into approved_text from public.drafts where id=p_draft and revision=p_revision for update;
  if not found or coalesce(trim(approved_text),'')='' then raise exception 'Stale or empty draft'; end if;
  if exists(select from public.publications where draft_id=p_draft and draft_revision=p_revision)
    then return; end if;
  if not p_now and (p_when is null or not isfinite(p_when) or p_when<=now()) then
    raise exception 'Publication time must be in the future';
  end if;
  return query insert into public.publications
    (draft_id,draft_revision,content,content_type,scheduled_at,status,approved_by,approved_at)
    values(p_draft,p_revision,approved_text,'post',case when p_now then now() else p_when end,
           case when p_now then 'pending' else 'scheduled' end,p_editor,now())
    on conflict(draft_id,draft_revision) do nothing returning *;
end $$;

create function public.content_claim_publication(p_publication bigint)
returns setof public.publications language sql set search_path = '' as $$
  update public.publications set status='processing'
    where id=p_publication and approved_by is not null and draft_revision is not null
      and (status='pending' or (status='scheduled' and scheduled_at <= now()))
  returning *;
$$;

create table public.content_text_posts(
  post_id text primary key,
  envelope jsonb not null,
  received_at timestamptz not null default now()
);
create table public.content_deliveries(
  post_id text references public.content_text_posts,
  channel text check(channel in ('telegram','vk','max','threads')),
  state text not null default 'ready' check(state in ('ready','sending','review','confirmed')),
  token uuid, attempt integer not null default 0,
  receipt jsonb, updated_at timestamptz not null default now(),
  primary key(post_id,channel)
);
create table public.content_delivery_events(
  post_id text not null, channel text not null, attempt integer not null,
  state text not null, note text, recorded_at timestamptz not null default now(),
  foreign key(post_id,channel) references public.content_deliveries
);
create function public.content_accept_wp(p_envelope jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  key text := p_envelope#>>'{post,ID}';
  link text := p_envelope#>>'{post,post_permalink}';
  saved jsonb;
begin
  if key is null or key !~ '^[1-9][0-9]{0,15}$' or link is null or link !~ '^https://'
     or (p_envelope#>>'{post,post_status}') is distinct from 'publish' then
    raise exception 'Expected a published WordPress post';
  end if;
  perform 1 from public.publications where source='wordpress' and external_id::text=key
      and approved_by is not null and draft_revision is not null
      and status in ('awaiting_publish','published') for update;
  if not found then raise exception 'Unknown WordPress article. Reconcile the pending job'; end if;
  if exists(select from public.video_jobs where post_id=key and
         (source_url is distinct from link or title is distinct from trim(p_envelope#>>'{post,post_title}')))
    then raise exception 'Publication disagrees with reserved video'; end if;
  insert into public.content_text_posts(post_id,envelope) values(key,p_envelope)
    on conflict do nothing;
  select envelope into saved from public.content_text_posts where post_id=key;
  if saved is distinct from p_envelope then raise exception 'Changed payload for existing post'; end if;
  update public.publications set status='published',published_at=now(),publication_url=link
    where source='wordpress' and external_id::text=key and status='awaiting_publish';
  insert into public.content_deliveries(post_id,channel)
    select key,unnest(array['telegram','vk','max','threads']) on conflict do nothing;
  return jsonb_build_object('post_id',key,'channels',
    coalesce((select jsonb_agg(channel order by channel)
      from public.content_deliveries where post_id=key and state='ready'),'[]'::jsonb));
end $$;

create function public.content_start(p_post text,p_channel text)
returns jsonb language plpgsql set search_path = '' as $$
declare d public.content_deliveries;
begin
  update public.content_deliveries set state='sending',token=gen_random_uuid(),
    attempt=attempt+1,updated_at=now() where post_id=p_post and channel=p_channel and state='ready'
    returning * into d;
  if not found then return jsonb_build_object('claimed',false); end if;
  insert into public.content_delivery_events(post_id,channel,attempt,state)
    values(p_post,p_channel,d.attempt,'sending');
  return jsonb_build_object('claimed',true,'post_id',p_post,'channel',p_channel,'token',d.token);
end $$;

create function public.content_finish(p_post text,p_channel text,p_token uuid,p_receipt jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare d public.content_deliveries;
  outcome text := p_receipt->>'state';
  provider_id text := p_receipt->>'provider_id';
  link text := p_receipt->>'url';
begin
  select * into d from public.content_deliveries where post_id=p_post and channel=p_channel for update;
  if not found or p_token is null or d.token is distinct from p_token then
    raise exception 'Stale delivery token';
  end if;
  if d.state<>'sending' then
    if d.receipt=p_receipt then return d.receipt; end if;
    raise exception 'Conflicting delivery evidence';
  end if;
  if outcome is null or outcome not in ('confirmed','review') or
     (outcome='confirmed' and coalesce(trim(provider_id),'')='') or
     (link is not null and link !~ '^https://') then raise exception 'Invalid delivery evidence'; end if;
  update public.content_deliveries set state=outcome,receipt=p_receipt,updated_at=now()
    where post_id=p_post and channel=p_channel;
  insert into public.content_delivery_events(post_id,channel,attempt,state,note)
    values(p_post,p_channel,d.attempt,outcome,provider_id);
  if outcome='confirmed' then
    insert into public.publications(content,content_type,source,external_id,status,publication_url,published_at)
      values(p_receipt->>'content','post',p_channel,provider_id,'published',link,now());
  end if;
  return p_receipt;
end $$;

-- No automated retry of a write with an unknown outcome. Check the provider first.
create function public.content_reopen(p_post text,p_channel text,p_token uuid,p_reason text)
returns void language plpgsql set search_path = '' as $$
declare n integer;
begin
  if coalesce(trim(p_reason),'')='' then raise exception 'Supply evidence of non-delivery'; end if;
  update public.content_deliveries set state='ready',token=null,receipt=null,updated_at=now()
    where post_id=p_post and channel=p_channel and token=p_token and state in ('review','sending')
    returning attempt into n;
  if not found then raise exception 'Stale or confirmed delivery'; end if;
  insert into public.content_delivery_events(post_id,channel,attempt,state,note)
    values(p_post,p_channel,n,'ready',p_reason);
end $$;

create table public.content_video_slots(
  post_id text not null, branch integer check(branch between 1 and 3),
  platform text check(platform in ('youtube','instagram','threads','tiktok','vk')),
  evidence jsonb not null, received_at timestamptz not null default now(),
  primary key(post_id,branch,platform),
  check(platform<>'vk' or branch=1)
);
create function public.content_video_claim(p_post text,p_title text,p_url text)
returns jsonb language plpgsql set search_path = '' as $$
declare inserted boolean;
begin
  if p_post is null or p_post !~ '^[1-9][0-9]{0,15}$' or coalesce(trim(p_title),'')=''
     or p_url is null or p_url !~ '^https://' then
    raise exception 'Invalid video input';
  end if;
  -- Either webhook may arrive first. Serialize on the approved CMS row.
  perform 1 from public.publications where source='wordpress' and external_id::text=p_post
    and approved_by is not null and draft_revision is not null
    and status in ('awaiting_publish','published') for update;
  if not found then raise exception 'Unknown or unapproved WordPress article'; end if;
  if exists(select from public.content_text_posts where post_id=p_post and
        (envelope#>>'{post,post_permalink}' is distinct from p_url or
         trim(envelope#>>'{post,post_title}') is distinct from p_title))
    then raise exception 'Video disagrees with confirmed publication'; end if;
  insert into public.video_jobs(post_id,title,source_url,status,updated_at)
    values(p_post,p_title,p_url,'processing',now()) on conflict(post_id) do nothing;
  inserted := found;
  if exists(select from public.video_jobs where post_id=p_post and
    (title is distinct from p_title or source_url is distinct from p_url)) then
    raise exception 'Changed video source for existing job';
  end if;
  return jsonb_build_object('post_id',p_post,'claimed',inserted);
end $$;
create function public.content_save_slot(p_post text,p_evidence jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare saved jsonb;
begin
  perform 1 from public.video_jobs where post_id=p_post and status='processing' for share;
  if not found then raise exception 'No open video job'; end if;
  insert into public.content_video_slots(post_id,branch,platform,evidence)
    values(p_post,(p_evidence->>'branch')::integer,p_evidence->>'platform',p_evidence)
    on conflict do nothing;
  select evidence into saved from public.content_video_slots
    where post_id=p_post and branch=(p_evidence->>'branch')::integer
      and platform=p_evidence->>'platform';
  if saved is distinct from p_evidence then raise exception 'Conflicting slot evidence'; end if;
  return saved;
end $$;

-- Only the trusted workflow role should have RPC access. Keep content_reopen operator-only.
revoke all on public.content_deliveries, public.content_delivery_events,
   public.content_text_posts, public.content_video_slots from public;
do $$
declare f regprocedure; t text;
begin
  for t in select unnest(array['content_deliveries','content_delivery_events','content_text_posts','content_video_slots'])
  loop
    execute format('alter table public.%I enable row level security',t);
  end loop;
  for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace
    and proname=any(array['content_store_rss','content_edit','content_queue','content_claim_publication','content_accept_wp',
      'content_start','content_finish','content_reopen','content_video_claim','content_save_slot'])
  loop
    execute format('revoke execute on function %s from public',f);
    for t in select rolname from pg_roles where rolname in ('anon','authenticated','service_role') loop
      execute format('revoke execute on function %s from %I',f,t);
    end loop;
  end loop;
end $$;
commit;
