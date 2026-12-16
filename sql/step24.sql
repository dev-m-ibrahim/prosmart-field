-- ═══════════════════════════════════════════════════════════════════════════
-- Step 24: حذف نهائي للأصناف اللي مش مربوطة بأوامر شغل + شجرة فئات من الشيت
-- شغّله مرة واحدة في Supabase > SQL Editor (بعد step23).
-- ═══════════════════════════════════════════════════════════════════════════

-- ═════════════════════════════ 1) الحذف النهائي ═════════════════════════════
-- الصنف اللي جاي من شيت (حركات مخزون بس، مفيش أمر شغل ولا طلب صرف ولا مرتجع
-- ولا تقرير فني) بيتمسح نهائيًا: حركاته وسيريالاته بيتشالوا معاه، وأذون التسوية
-- اللي كان جواها بتتصحح أرقامها (ولو فضيت بتتشال). كل حاجة في عملية واحدة،
-- وبتتسجل في سجل العمليات باسم اللي عملها ووقتها.
-- الصنف المربوط بمستند مبيتمسحش، وبيرجع سبب واضح (رقم أمر الشغل اللي ماسكه).

-- ملاحظة: نسخة قديمة من الدالة دي موجودة في السكيما الأساسية بنوع رجوع مختلف،
-- فلازم تتشال الأول (create or replace مش بيعرف يغيّر نوع الرجوع).
drop function if exists public.delete_product(uuid);
drop function if exists public.product_blockers(uuid);

create or replace function public.product_blockers(p_pid uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r record; n bigint; ord text; out_b jsonb := '[]'::jsonb;
begin
  -- خامات مصروفة على أمر شغل
  select count(*), string_agg(distinct '#' || w.order_no, '، ') into n, ord
    from public.stock_movements m
    left join public.work_orders w on w.id = m.work_order_id
   where m.product_id = p_pid and m.work_order_id is not null;
  if n > 0 then
    out_b := out_b || jsonb_build_object('label', 'خامات مصروفة على أمر شغل ' || coalesce(ord, ''), 'count', n);
  end if;

  -- مرتجعات
  select count(*), string_agg(distinct '#' || w.order_no, '، ') into n, ord
    from public.stock_returns sr
    join public.work_orders w on w.id = sr.work_order_id
   where sr.product_id = p_pid;
  if n > 0 then
    out_b := out_b || jsonb_build_object('label', 'مرتجع على أمر شغل ' || coalesce(ord, ''), 'count', n);
  end if;

  -- طلبات صرف (معلقة أو معتمدة)
  select count(*), string_agg(distinct '#' || w.order_no, '، ') into n, ord
    from public.stock_issue_request_lines l
    join public.stock_issue_requests q on q.id = l.request_id
    join public.work_orders w on w.id = q.work_order_id
   where l.product_id = p_pid;
  if n > 0 then
    out_b := out_b || jsonb_build_object('label', 'طلب صرف على أمر شغل ' || coalesce(ord, ''), 'count', n);
  end if;

  -- تسجيل تركيب في تقرير فني
  select count(*), string_agg(distinct '#' || w.order_no, '، ') into n, ord
    from public.order_stock_usage u
    join public.work_orders w on w.id = u.work_order_id
   where u.product_id = p_pid;
  if n > 0 then
    out_b := out_b || jsonb_build_object('label', 'تقرير فني على أمر شغل ' || coalesce(ord, ''), 'count', n);
  end if;

  -- أي جدول تاني بيشاور على المنتج (احتياطي لأي جدول جديد)
  for r in
    select c.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f'
       and c.confrelid = 'public.products'::regclass
       and c.conrelid not in
           ('public.stock_movements'::regclass, 'public.stock_returns'::regclass,
            'public.stock_issue_request_lines'::regclass, 'public.order_stock_usage'::regclass,
            'public.stock_items'::regclass)
  loop
    execute format('select count(*) from %s where %I = $1', r.tbl, r.col) into n using p_pid;
    if n > 0 then
      out_b := out_b || jsonb_build_object('label', 'بيانات مرتبطة في ' || r.tbl, 'count', n);
    end if;
  end loop;

  return out_b;
end $$;
grant execute on function public.product_blockers(uuid) to authenticated;

create or replace function public.delete_product(p_pid uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p public.products%rowtype;
  b jsonb; n_mov int := 0; n_ser int := 0; n_adj int := 0;
  adj uuid[] := '{}'; aid uuid;
begin
  if not public.is_stock_manager() then
    raise exception 'حذف المنتجات لمدير المخزن أو المالك بس';
  end if;

  select * into p from public.products where id = p_pid;
  if p.id is null then
    return jsonb_build_object('ok', false, 'blockers', jsonb_build_array(jsonb_build_object('label', 'الصنف مش موجود', 'count', 0)));
  end if;

  b := public.product_blockers(p_pid);
  if jsonb_array_length(b) > 0 then
    return jsonb_build_object('ok', false, 'blockers', b, 'name', p.name);
  end if;

  select coalesce(array_agg(distinct adjustment_id), '{}') into adj
    from public.stock_movements where product_id = p_pid and adjustment_id is not null;

  delete from public.stock_movements where product_id = p_pid;
  get diagnostics n_mov = row_count;

  delete from public.stock_items where product_id = p_pid;
  get diagnostics n_ser = row_count;

  delete from public.products where id = p_pid;

  -- تصحيح أذون التسوية اللي كان ليها حركات من الصنف ده
  foreach aid in array adj loop
    update public.stock_adjustments a
       set items_count   = (select count(distinct product_id) from public.stock_movements where adjustment_id = a.id),
           total_in      = (select coalesce(sum(abs(quantity)), 0) from public.stock_movements where adjustment_id = a.id and type::text = 'in'),
           total_out     = (select coalesce(sum(abs(quantity)), 0) from public.stock_movements where adjustment_id = a.id and type::text = 'out'),
           created_count = least(a.created_count,
                                 (select count(distinct product_id) from public.stock_movements where adjustment_id = a.id))
     where a.id = aid;
    -- الإذن اللي فضل فاضي (كان للصنف ده بس) بيتشال
    delete from public.stock_adjustments a
     where a.id = aid
       and not exists (select 1 from public.stock_movements where adjustment_id = aid);
    n_adj := n_adj + 1;
  end loop;

  begin
    perform public.audit('product_delete', p_pid::text,
      'حذف نهائي لصنف من المخزن: ' || p.name,
      jsonb_build_object('حركات اتشالت', n_mov, 'سيريالات اتشالت', n_ser, 'أذون تسوية اتحدثت', n_adj));
  exception when others then
    raise warning 'product_delete audit failed: %', sqlerrm;
  end;

  return jsonb_build_object('ok', true, 'name', p.name,
                            'movements', n_mov, 'serials', n_ser, 'adjustments', n_adj);
end $$;
grant execute on function public.delete_product(uuid) to authenticated;

-- ═════════════════════════════ 2) شجرة الفئات ═════════════════════════════
-- الشيت مفيهوش عمود فئة، فالشجرة مبنية من أسماء الأصناف نفسها:
--
-- سمارت هوم
--  ├── سويتشات          (Smart Touch Switch ×4، Mini Switch Module ×6، Scene Switch، Dimmer)
--  ├── Moes › سويتشات   (Moes Zigbee ×5)
--  ├── حساسات           (Gas، Water، Door/Window، Motion، Presence، Light)
--  ├── ريموت وتحكم      (Smart IR، IR Remote Avatto، IR Remote Zigbee)
--  ├── أقفال وأبواب     (Smart Lock، Garage Door، Electric Strikes)
--  ├── ستائر            (Curtain Motor)
--  ├── هَبّات وشبكة      (Avatto Hubs، Tenda i24)
--  └── أجهزة تانية       (Smart Plug، Valve، Warning Light، Charging Brick، DoorBell)

do $$
declare
  v_root uuid; v_switch uuid; v_moes uuid; v_sensors uuid;
  v_remote uuid; v_locks uuid; v_curtain uuid; v_hubs uuid; v_other uuid;
  dup record; ch record; existing uuid;
begin
  -- 2.1 الجذر: نستخدم «سمارت هوم» لو موجود، وإلا نعمله
  select id into v_root from public.categories
   where parent_id is null and public.stock_norm(name) in ('سمارت هوم', 'smart home', 'smart-home')
   order by (public.stock_norm(name) = 'سمارت هوم') desc
   limit 1;
  if v_root is null then
    insert into public.categories (parent_id, name) values (null, 'سمارت هوم') returning id into v_root;
  end if;

  -- 2.2 دمج أي جذر مكرر بنفس الاسم (زي «Smart home» مع «سمارت هوم»)
  for dup in
    select id, name from public.categories
     where parent_id is null and id <> v_root
       and public.stock_norm(name) in ('سمارت هوم', 'smart home', 'smart-home')
  loop
    for ch in select * from public.categories where parent_id = dup.id loop
      select id into existing from public.categories
       where parent_id = v_root and lower(name) = lower(ch.name) limit 1;
      if existing is null then
        update public.categories set parent_id = v_root where id = ch.id;
      else
        update public.products set category_id = existing where category_id = ch.id;
        update public.categories set parent_id = existing where parent_id = ch.id;
        delete from public.categories where id = ch.id;
      end if;
    end loop;
    update public.products set category_id = v_root where category_id = dup.id;
    delete from public.categories where id = dup.id;
  end loop;

  -- 2.3 الفروع
  select id into v_switch from public.categories where parent_id = v_root and lower(name) = lower('سويتشات') limit 1;
  if v_switch is null then
    insert into public.categories (parent_id, name) values (v_root, 'سويتشات') returning id into v_switch;
  end if;

  select id into v_moes from public.categories where parent_id = v_root and lower(name) = lower('Moes') limit 1;
  if v_moes is null then
    insert into public.categories (parent_id, name) values (v_root, 'Moes') returning id into v_moes;
  end if;
  select id into existing from public.categories where parent_id = v_moes and lower(name) = lower('سويتشات') limit 1;
  if existing is null then
    insert into public.categories (parent_id, name) values (v_moes, 'سويتشات') returning id into existing;
  end if;

  select id into v_sensors from public.categories where parent_id = v_root and lower(name) = lower('حساسات') limit 1;
  if v_sensors is null then
    insert into public.categories (parent_id, name) values (v_root, 'حساسات') returning id into v_sensors;
  end if;

  select id into v_remote from public.categories where parent_id = v_root and lower(name) = lower('ريموت وتحكم') limit 1;
  if v_remote is null then
    insert into public.categories (parent_id, name) values (v_root, 'ريموت وتحكم') returning id into v_remote;
  end if;

  select id into v_locks from public.categories where parent_id = v_root and lower(name) = lower('أقفال وأبواب') limit 1;
  if v_locks is null then
    insert into public.categories (parent_id, name) values (v_root, 'أقفال وأبواب') returning id into v_locks;
  end if;

  select id into v_curtain from public.categories where parent_id = v_root and lower(name) = lower('ستائر') limit 1;
  if v_curtain is null then
    insert into public.categories (parent_id, name) values (v_root, 'ستائر') returning id into v_curtain;
  end if;

  select id into v_hubs from public.categories where parent_id = v_root and lower(name) = lower('هَبّات وشبكة') limit 1;
  if v_hubs is null then
    insert into public.categories (parent_id, name) values (v_root, 'هَبّات وشبكة') returning id into v_hubs;
  end if;

  select id into v_other from public.categories where parent_id = v_root and lower(name) = lower('أجهزة تانية') limit 1;
  if v_other is null then
    insert into public.categories (parent_id, name) values (v_root, 'أجهزة تانية') returning id into v_other;
  end if;

  -- 2.4 التوزيع على الأصناف (المطابقة بالاسم المطبع: مسافات/شرطات/همزات مش فارقة)
  -- سويتشات
  update public.products set category_id = v_switch
   where category_id is distinct from v_switch
     and (public.stock_norm(name) like 'smart touch switch%'
       or public.stock_norm(name) like 'mini switch module%');

  -- Moes
  update public.products set category_id = existing
   where category_id is distinct from existing
     and public.stock_norm(name) like 'moes zigbee%';

  -- «Other - ...» الأول كلها أجهزة تانية، وبعدها القواعد المتخصصة بتصحح اللي ليها بيت
  update public.products set category_id = v_other
   where public.stock_norm(name) like 'other-%';

  -- حساسات
  update public.products set category_id = v_sensors
   where public.stock_norm(name) like 'other-%'
     and (public.stock_norm(name) like '%gas detector%'
       or public.stock_norm(name) like '%gas sensor%'
       or public.stock_norm(name) like '%water detector%'
       or public.stock_norm(name) like '%water leakage%'
       or public.stock_norm(name) like '%door/window sensor%'
       or public.stock_norm(name) like '%motion sensor%'
       or public.stock_norm(name) like '%presence sensor%'
       or public.stock_norm(name) like '%light sensor%');

  -- ريموت وتحكم
  update public.products set category_id = v_remote
   where public.stock_norm(name) like 'other-%'
     and (public.stock_norm(name) like '%ir remote%'
       or public.stock_norm(name) like '%smart ir%');

  -- أقفال وأبواب
  update public.products set category_id = v_locks
   where (public.stock_norm(name) like 'other-%'
          and (public.stock_norm(name) like '%garage door%'
            or public.stock_norm(name) like '%electric strikes%'))
      or public.stock_norm(name) like 'smart lock%';

  -- ستائر
  update public.products set category_id = v_curtain
   where public.stock_norm(name) like 'other-%'
     and public.stock_norm(name) like '%curtain motor%';

  -- هَبّات وشبكة
  update public.products set category_id = v_hubs
   where public.stock_norm(name) like 'other-%'
     and (public.stock_norm(name) like '%hub%' or public.stock_norm(name) like '%tenda%');

  -- سويتشات (الباقي من عائلة السويتش)
  update public.products set category_id = v_switch
   where public.stock_norm(name) like 'other-%'
     and (public.stock_norm(name) like '%dimmer%' or public.stock_norm(name) like '%scene switch%');

end $$;
