-- ═══════════════════════════════════════════════════════════════════════════
-- Step 19: مشاركة أوامر الشغل + تعديل الفنيين بعد الإنشاء + حذف أي إداري
--          + لوحة مساحة الداتابيز
-- شغّله مرة واحدة في Supabase > SQL Editor (بعد step18).
-- كله additive وآمن: مفيش أي عمود أو جدول قديم بيتغير أو بيتشال، ومفيش داتا بتتمسح.
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────── 1) جدول المشاركة: أمر شغل يتشارك مع أي مستخدم في التطبيق ─────────
create table if not exists public.work_order_shares (
  id            uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references work_orders(id) on delete cascade,
  user_id       uuid not null references profiles(id) on delete cascade,
  shared_by     uuid,                                   -- مين شارك (بدون FK عشان الاستعلام عن الاسم يبقى unambiguous)
  note          text,
  created_at    timestamptz not null default now(),
  unique (work_order_id, user_id)
);
create index if not exists wos_wo_idx   on public.work_order_shares(work_order_id);
create index if not exists wos_user_idx on public.work_order_shares(user_id);

-- الصلاحيات الأساسية (Supabase بيعملها تلقائي، وبنكتبها هنا للتأكيد)
grant select, insert, update, delete on public.work_order_shares to authenticated;
alter table public.work_order_shares enable row level security;

-- المستخدم بيشوف المشاركات اللي ليه، اللي شاركها هو، والإداري بيشوف الكل
drop policy if exists wos_read on public.work_order_shares;
create policy wos_read on public.work_order_shares for select to authenticated
  using (user_id = auth.uid() or shared_by = auth.uid() or public.my_role() = 'admin');

-- الكتابة المباشرة للإداريين بس (والتطبيق بيكتب من خلال share_work_order/unshare_work_order)
drop policy if exists wos_write on public.work_order_shares;
create policy wos_write on public.work_order_shares for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');

-- ───────── 2) كل الإداريين يشوفوا الأوامر والمعاينات والتقارير ─────────
-- (step18 عمل for all للإداري، وده تأكيد إضافي لصلاحية القراءة لو الـ policies القديمة أضيق)
do $$
declare t text;
begin
  foreach t in array array['work_orders','work_order_techs','work_order_tasks','site_reports',
                           'work_order_photos','site_surveys','client_feedback'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists admin_read_%I on public.%I', t, t);
      execute format($p$create policy admin_read_%I on public.%I for select to authenticated
        using (public.my_role() = 'admin')$p$, t, t);
    end if;
  end loop;
end $$;

-- ───────── 3) اللي اتشارك معاه الأمر يقدر يقراه (قراءة بس) ─────────
-- work_orders
drop policy if exists wo_shared_read on public.work_orders;
create policy wo_shared_read on public.work_orders for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = work_orders.id and s.user_id = auth.uid()));

-- الفنيين المسندين للأمر
drop policy if exists wot_shared_read on public.work_order_techs;
create policy wot_shared_read on public.work_order_techs for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = work_order_techs.work_order_id and s.user_id = auth.uid()));

-- المهام
drop policy if exists wotask_shared_read on public.work_order_tasks;
create policy wotask_shared_read on public.work_order_tasks for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = work_order_tasks.work_order_id and s.user_id = auth.uid()));

-- تقرير الموقع
drop policy if exists sr_shared_read on public.site_reports;
create policy sr_shared_read on public.site_reports for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = site_reports.work_order_id and s.user_id = auth.uid()));

-- المعاينة
drop policy if exists sv_shared_read on public.site_surveys;
create policy sv_shared_read on public.site_surveys for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = site_surveys.work_order_id and s.user_id = auth.uid()));

-- الصور
drop policy if exists wop_shared_read on public.work_order_photos;
create policy wop_shared_read on public.work_order_photos for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = work_order_photos.work_order_id and s.user_id = auth.uid()));

-- رأي العميل
drop policy if exists cf_shared_read on public.client_feedback;
create policy cf_shared_read on public.client_feedback for select to authenticated
  using (exists (select 1 from public.work_order_shares s
                 where s.work_order_id = client_feedback.work_order_id and s.user_id = auth.uid()));

-- ملحوظة: report_credentials (باسوردات الأجهزة) مش بتتشارك — بتفضل للإداري والفني المسند له بس.

-- ───────── 4) مشاركة أمر شغل مع مستخدمين + إشعارهم ─────────
create or replace function public.share_work_order(p_wo uuid, p_users uuid[], p_note text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  o work_orders%rowtype;
  nid uuid;
  n int := 0;
  u uuid;
  has_cb boolean;
  who text;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'المشاركة متاحة للإداريين بس';
  end if;
  if coalesce(array_length(p_users, 1), 0) = 0 then
    raise exception 'اختار شخص واحد على الأقل';
  end if;
  select * into o from work_orders where id = p_wo;
  if o.id is null then
    raise exception 'أمر الشغل مش موجود';
  end if;
  select full_name into who from profiles where id = auth.uid();

  foreach u in array p_users loop
    if u is null or u = auth.uid() then continue; end if;           -- مشاركة مع نفسك مالهاش لازمة
    if not exists (select 1 from profiles p where p.id = u and p.is_active) then
      raise exception 'في حساب موقوف أو مش موجود';
    end if;
    insert into work_order_shares (work_order_id, user_id, shared_by, note)
    values (p_wo, u, auth.uid(), nullif(btrim(coalesce(p_note, '')), ''))
    on conflict (work_order_id, user_id) do update
      set shared_by = excluded.shared_by, note = coalesce(excluded.note, work_order_shares.note);
    n := n + 1;
  end loop;

  if n > 0 then
    -- إشعار داخلي للمستلمين (زي أي تنبيه تاني في التطبيق)
    select exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = 'notifications' and column_name = 'created_by') into has_cb;
    if has_cb then
      insert into notifications (title, body, work_order_id, created_by)
      values ('أمر شغل اتشارك معاك',
              'أمر #' || o.order_no || ' — ' || o.client_name || E'\n' || coalesce(who, 'الإدارة') || ' شارك الأمر معاك.' ||
              coalesce(E'\n' || nullif(btrim(coalesce(p_note, '')), ''), ''),
              p_wo, auth.uid())
      returning id into nid;
    else
      insert into notifications (title, body, work_order_id)
      values ('أمر شغل اتشارك معاك',
              'أمر #' || o.order_no || ' — ' || o.client_name || E'\n' || coalesce(who, 'الإدارة') || ' شارك الأمر معاك.',
              p_wo)
      returning id into nid;
    end if;
    insert into notification_recipients (notification_id, user_id)
      select nid, x from unnest(p_users) x where x is not null and x <> auth.uid();
    perform public.audit('order_share', p_wo::text,
      'مشاركة أمر #' || o.order_no || ' — ' || o.client_name,
      jsonb_build_object('مع', (select coalesce(jsonb_agg(full_name), '[]'::jsonb) from profiles where id = any(p_users)),
                         'ملاحظة', p_note));
  end if;
  return n;
end $$;
grant execute on function public.share_work_order(uuid, uuid[], text) to authenticated;

create or replace function public.unshare_work_order(p_wo uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare o work_orders%rowtype; nm text;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'المشاركة متاحة للإداريين بس';
  end if;
  select * into o from work_orders where id = p_wo;
  select full_name into nm from profiles where id = p_user;
  delete from work_order_shares where work_order_id = p_wo and user_id = p_user;
  perform public.audit('order_share', p_wo::text,
    'إلغاء مشاركة أمر #' || coalesce(o.order_no::text, '') || ' مع ' || coalesce(nm, '—'), '{}'::jsonb);
end $$;
grant execute on function public.unshare_work_order(uuid, uuid) to authenticated;

-- ───────── 5) تعديل فنيين الأمر بعد إنشائه (إضافة / شيل / تيم ليدر / نقل مهمة) ─────────
-- الحاجز القديم على تعديل work_orders بيتخطاه الأمر ده بس (set_config محلي للـ transaction)
create or replace function public.guard_work_order_edit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('prosmart.skip_wo_guard', true), '') = 'on' then
    return new;
  end if;
  if auth.uid() is not null
     and (new.client_name, new.client_phone, new.location_text, new.location_url,
          new.scheduled_at, new.details, new.team_leader_id)
         is distinct from
         (old.client_name, old.client_phone, old.location_text, old.location_url,
          old.scheduled_at, old.details, old.team_leader_id)
     and not public.can_manage_orders() then
    raise exception 'تعديل أمر الشغل متاح للإداري المصرّح له بس';
  end if;
  return new;
end $$;

create or replace function public.set_order_techs(
  p_wo uuid, p_techs uuid[], p_leader uuid default null, p_tasks jsonb default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  o work_orders%rowtype;
  t jsonb;
  removed text;
  kept int;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'تعديل الفنيين متاح للإداريين بس';
  end if;
  select * into o from work_orders where id = p_wo;
  if o.id is null then
    raise exception 'أمر الشغل مش موجود';
  end if;
  if coalesce(array_length(p_techs, 1), 0) = 0 then
    raise exception 'لازم فني واحد على الأقل على الأمر';
  end if;
  if exists (select 1 from unnest(p_techs) x
             where not exists (select 1 from profiles p
                               where p.id = x and p.is_active and p.role::text in ('admin', 'technician'))) then
    raise exception 'في فني مش موجود أو حسابه موقوف';
  end if;
  if p_leader is not null and not (p_leader = any(p_techs)) then
    raise exception 'التيم ليدر لازم يكون واحد من الفنيين المختارين';
  end if;

  -- اللي اتشال من الأمر (بنعرف أسماءهم قبل الحذف)
  select string_agg(coalesce(p.full_name, '—'), '، ') into removed
  from work_order_techs t join profiles p on p.id = t.tech_id
  where t.work_order_id = p_wo and not (t.tech_id = any(p_techs));

  -- نقل المهام الأول (لو الفني اللي عليها اتشال، لازم المهمة تتنقل في نفس الحفظة)
  if p_tasks is not null then
    for t in select * from jsonb_array_elements(p_tasks) loop
      if (t ->> 'id') is null then continue; end if;
      update work_order_tasks
         set assigned_to = coalesce((t ->> 'assigned_to')::uuid, assigned_to),
             bonus       = coalesce(nullif(t ->> 'bonus', '')::numeric, bonus)
       where id = (t ->> 'id')::uuid
         and work_order_id = p_wo
         and ((t ->> 'assigned_to') is null or (t ->> 'assigned_to')::uuid = any(p_techs));
    end loop;
  end if;

  -- لسه في مهام مسندة لفني هيتشال؟ بنرفض لحد ما تنقلها
  if exists (select 1 from work_order_tasks
             where work_order_id = p_wo and not (assigned_to = any(p_techs))) then
    raise exception 'في مهام مسندة لفني مش في القائمة — انقل المهام الأول';
  end if;

  delete from work_order_techs where work_order_id = p_wo and not (tech_id = any(p_techs));
  insert into work_order_techs (work_order_id, tech_id)
    select p_wo, x from unnest(p_techs) x
    where not exists (select 1 from work_order_techs t where t.work_order_id = p_wo and t.tech_id = x);
  select count(*) into kept from work_order_techs where work_order_id = p_wo;

  perform set_config('prosmart.skip_wo_guard', 'on', true);
  update work_orders set team_leader_id = p_leader where id = p_wo and team_leader_id is distinct from p_leader;
  perform set_config('prosmart.skip_wo_guard', 'off', true);

  perform public.audit('order_techs', p_wo::text,
    'تعديل فنيين أمر #' || o.order_no || ' — ' || o.client_name,
    jsonb_build_object(
      'الفنيين', (select coalesce(jsonb_agg(full_name), '[]'::jsonb) from profiles where id = any(p_techs)),
      'اتشال', removed,
      'التيم ليدر', (select full_name from profiles where id = p_leader)));
end $$;
grant execute on function public.set_order_techs(uuid, uuid[], uuid, jsonb) to authenticated;

-- ───────── 6) أي إداري يقدر يحذف أي أمر شغل ─────────
drop policy if exists wo_delete_guard on public.work_orders;
create policy wo_delete_guard on public.work_orders as restrictive for delete to authenticated
  using (public.my_role() = 'admin');

-- الحذف بقى بيحمي الخامات: لو عليه خامات مصروفة لسه لازم يتأكد (p_force = true)
drop function if exists public.delete_work_order(uuid);
create or replace function public.delete_work_order(wo uuid, p_force boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare left_n numeric := 0; o work_orders%rowtype;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'مش مصرّح لك تحذف أوامر الشغل';
  end if;
  select * into o from work_orders where id = wo;
  if o.id is null then return; end if;

  select coalesce(sum(greatest(0, (l ->> 'issued')::numeric - (l ->> 'installed')::numeric - (l ->> 'returned')::numeric)), 0)
    into left_n
  from jsonb_array_elements(public.order_stock_lines(wo)) l;

  if left_n > 0 and not coalesce(p_force, false) then
    raise exception 'الأمر عليه % من الخامات المصروفة لسه مش مسجلة (مركّبة أو مرتجعة). سجّلها الأول أو أكّد الحذف.', left_n;
  end if;

  delete from report_credentials where report_id in (select id from site_reports where work_order_id = wo);
  delete from site_reports where work_order_id = wo;
  delete from work_order_photos where work_order_id = wo;
  delete from work_order_tasks where work_order_id = wo;
  delete from work_order_techs where work_order_id = wo;
  delete from work_order_shares where work_order_id = wo;
  delete from reminder_log where work_order_id = wo;
  delete from work_orders where id = wo;
end $$;
grant execute on function public.delete_work_order(uuid, boolean) to authenticated;

-- ───────── 7) فلاتر أسرع على قايمة الأوامر ─────────
create index if not exists wo_scheduled_idx on public.work_orders(scheduled_at desc);
create index if not exists wo_status_idx    on public.work_orders(status);
create index if not exists wot_tech_idx     on public.work_order_techs(tech_id);

-- ───────── 8) لوحة مساحة الداتابيز ─────────
-- حدود الخطة بتتخزن هنا عشان تتغير من التطبيق من غير SQL
create table if not exists public.app_limits (
  id                 smallint primary key default 1 check (id = 1),
  db_limit_bytes     bigint not null default 524288000,    -- 500 MB (خطة Supabase المجانية)
  storage_limit_bytes bigint not null default 1073741824,  -- 1 GB
  updated_at         timestamptz not null default now()
);
insert into public.app_limits (id) values (1) on conflict (id) do nothing;
grant select, insert, update on public.app_limits to authenticated;
alter table public.app_limits enable row level security;

drop policy if exists app_limits_read on public.app_limits;
create policy app_limits_read on public.app_limits for select to authenticated
  using (public.my_role() = 'admin');
drop policy if exists app_limits_write on public.app_limits;
create policy app_limits_write on public.app_limits for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- قراءة الأرقام الحقيقية (pg_database_size + حجم ملفات التخزين + أكبر الجداول)
create or replace function public.db_usage() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  lim app_limits%rowtype;
  dbb bigint;
  stb bigint := null;
  tbls jsonb;
  cnt jsonb;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'لوحة المساحة للإداريين بس';
  end if;

  select * into lim from app_limits where id = 1;
  if lim.id is null then
    insert into app_limits (id) values (1) returning * into lim;
  end if;

  dbb := pg_database_size(current_database());

  begin
    select coalesce(sum(case when (metadata ->> 'size') ~ '^[0-9]+$' then (metadata ->> 'size')::bigint else 0 end), 0)
      into stb
    from storage.objects;
  exception when others then
    stb := null;   -- مش مسموح نقرا التخزين: بنعرض الداتابيز بس
  end;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', x.relname, 'bytes', x.bytes, 'rows', x.n_live_tup) order by x.bytes desc), '[]'::jsonb)
    into tbls
  from (
    select c.relname, pg_total_relation_size(c.oid) as bytes, coalesce(s.n_live_tup, 0) as n_live_tup
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where n.nspname = 'public' and c.relkind = 'r'
    order by pg_total_relation_size(c.oid) desc
    limit 8
  ) x;

  select jsonb_build_object(
           'work_orders', (select count(*) from work_orders),
           'surveys',     (select count(*) from work_orders where kind = 'survey'),
           'photos',      (select count(*) from work_order_photos),
           'users',       (select count(*) from profiles where is_active),
           'feedback',    (select count(*) from client_feedback),
           'shares',      (select count(*) from work_order_shares))
    into cnt;

  return jsonb_build_object(
    'at', now(),
    'db_bytes', dbb,
    'db_limit_bytes', lim.db_limit_bytes,
    'db_free_bytes', greatest(0, lim.db_limit_bytes - dbb),
    'storage_bytes', stb,
    'storage_limit_bytes', lim.storage_limit_bytes,
    'storage_free_bytes', case when stb is null then null else greatest(0, lim.storage_limit_bytes - stb) end,
    'tables', tbls,
    'counts', cnt);
end $$;
grant execute on function public.db_usage() to authenticated;

-- تغيير حدود الخطة (للمالك بس)
create or replace function public.set_db_limits(p_db_bytes bigint, p_storage_bytes bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then
    raise exception 'تغيير حدود المساحة للمالك بس';
  end if;
  if coalesce(p_db_bytes, 0) <= 0 or coalesce(p_storage_bytes, 0) <= 0 then
    raise exception 'الحد لازم يكون أكبر من صفر';
  end if;
  insert into app_limits (id, db_limit_bytes, storage_limit_bytes, updated_at)
  values (1, p_db_bytes, p_storage_bytes, now())
  on conflict (id) do update
    set db_limit_bytes = excluded.db_limit_bytes,
        storage_limit_bytes = excluded.storage_limit_bytes,
        updated_at = now();
  perform public.audit('db_limits', null, 'تغيير حدود مساحة الداتابيز',
    jsonb_build_object('داتابيز', p_db_bytes, 'ملفات', p_storage_bytes));
end $$;
grant execute on function public.set_db_limits(bigint, bigint) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- خلص. مفيش حاجة تانية مطلوبة.
-- للتأكد إن كل حاجة اتظبطت:
--   select * from public.db_usage();
-- ═══════════════════════════════════════════════════════════════════════════
