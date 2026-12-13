-- ═══════════════════════════════════════════════════════════════════════════
-- Step 20: أرشيف أوامر الشغل + صلاحية باسوردات الأجهزة + تقرير الملفات اليتيمة
-- شغّله مرة واحدة في Supabase > SQL Editor (بعد step19).
-- كله additive وآمن: مفيش عمود أو صف بيتشال، ومفيش داتا بتتمسح.
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────── 1) الأرشيف: أمر يتشال من الشغل اليومي من غير ما يتمسح ─────────
alter table public.work_orders add column if not exists archived_at timestamptz;
alter table public.work_orders add column if not exists status_before_archive text;
create index if not exists wo_archived_idx on public.work_orders(archived_at);
create index if not exists wo_parent_idx   on public.work_orders(parent_order_id);

create or replace function public.archive_work_order(wo uuid) returns void
language plpgsql security definer set search_path = public as $$
declare o work_orders%rowtype;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'الأرشفة متاحة للإداريين بس';
  end if;
  select * into o from work_orders where id = wo;
  if o.id is null then
    raise exception 'أمر الشغل مش موجود';
  end if;
  if o.archived_at is not null then
    return;                                  -- متأرشف خلاص
  end if;
  -- بنخليها "ملغي" كمان عشان كل الاستعلامات القديمة (التذكيرات، قايمة الصرف) تستثنيها لوحدها
  update work_orders
     set archived_at = now(),
         status_before_archive = status::text,
         status = 'cancelled'
   where id = wo;
  perform public.audit('order_archive', wo::text,
    'أرشفة أمر #' || o.order_no || ' — ' || o.client_name,
    jsonb_build_object('الحالة قبل الأرشفة', o.status::text));
end $$;
grant execute on function public.archive_work_order(uuid) to authenticated;

create or replace function public.restore_work_order(wo uuid) returns void
language plpgsql security definer set search_path = public as $$
declare o work_orders%rowtype; st text;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'الاسترجاع متاح للإداريين بس';
  end if;
  select * into o from work_orders where id = wo;
  if o.id is null then
    raise exception 'أمر الشغل مش موجود';
  end if;
  st := coalesce(nullif(o.status_before_archive, ''), 'new');
  execute format('update work_orders set status = %L, archived_at = null, status_before_archive = null where id = $1', st)
    using wo;
  perform public.audit('order_restore', wo::text,
    'استرجاع أمر #' || o.order_no || ' — ' || o.client_name,
    jsonb_build_object('الحالة بعد الاسترجاع', st));
end $$;
grant execute on function public.restore_work_order(uuid) to authenticated;

-- ───────── 2) باسوردات الأجهزة: صلاحية منفصلة + منع القراءة الجماعية ─────────
alter table public.profiles add column if not exists can_see_credentials boolean not null default true;

create or replace function public.can_see_credentials() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (is_owner or can_see_credentials) from profiles
                   where id = auth.uid() and is_active and role::text = 'admin'), false)
$$;
grant execute on function public.can_see_credentials() to authenticated;

-- أي إداري شال عنه المالك الصلاحية مبيشوفش باسوردات الأجهزة؛ والفني المسند له الأمر لسه بيشوفها
drop policy if exists rc_cred_guard on public.report_credentials;
create policy rc_cred_guard on public.report_credentials as restrictive for select to authenticated
  using (
    (public.my_role() = 'admin' and public.can_see_credentials())
    or exists (
      select 1 from public.site_reports sr
      join public.work_order_techs t on t.work_order_id = sr.work_order_id
      where sr.id = report_credentials.report_id and t.tech_id = auth.uid()
    )
  );

-- المالك بس يقدر يغيّر الصلاحية دي
create or replace function public.guard_profile_flags() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null
     and (new.role is distinct from old.role
          or new.is_active is distinct from old.is_active
          or new.can_manage_orders is distinct from old.can_manage_orders
          or new.can_manage_catalog is distinct from old.can_manage_catalog
          or new.can_see_credentials is distinct from old.can_see_credentials
          or new.is_owner is distinct from old.is_owner)
     and not public.is_owner() then
    raise exception 'إدارة المستخدمين والأدوار للمالك بس';
  end if;
  return new;
end $$;

-- ───────── 3) الملفات اليتيمة في التخزين (اترفعت واتنسيت بعد حذف الأمر) ─────────
create or replace function public.storage_orphans(p_limit integer default 200) returns jsonb
language plpgsql security definer set search_path = public as $$
declare files jsonb; n bigint; b bigint;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'تقرير الملفات للإداريين بس';
  end if;

  -- ملفات في bucket العمل (work-files) مش مربوطة بأي أمر ولا تقرير، وعمرها أكتر من ساعة
  -- (الساعة دي عشان ما نلمسش ملف بيترفع دلوقتي ومحصلش له صف لسه)
  with orphan as (
    select o.name,
           case when (o.metadata ->> 'size') ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint else 0 end as bytes,
           o.created_at
    from storage.objects o
    where o.bucket_id = 'work-files'
      and o.created_at < now() - interval '1 hour'
      and not exists (select 1 from public.work_order_photos p where p.storage_path = o.name)
      and not exists (select 1 from public.site_reports r where r.signature_path = o.name)
  )
  , agg as (select count(*) as cnt, coalesce(sum(bytes), 0) as byt from orphan),
  page as (
    select * from orphan order by created_at desc
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
  )
  select coalesce((select jsonb_agg(jsonb_build_object('name', name, 'bytes', bytes, 'created_at', created_at)
                                    order by created_at desc) from page), '[]'::jsonb),
         (select cnt from agg), (select byt from agg)
    into files, n, b;

  return jsonb_build_object('count', n, 'bytes', b, 'files', files);
end $$;
grant execute on function public.storage_orphans(integer) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- للتأكد:
--   select public.storage_orphans();
--   select id, order_no, archived_at from public.work_orders where archived_at is not null;
-- ═══════════════════════════════════════════════════════════════════════════
