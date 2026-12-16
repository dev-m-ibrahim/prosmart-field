-- ═══════════════════════════════════════════════════════════════════════════
-- Step 25: تصفير المخزن نهائيًا (بأمان)
-- شغّله مرة واحدة في Supabase > SQL Editor بعد step24.
--
-- اللي بيتمسح: كل حركات المخزون، كل السيريالات، كل أذون التسوية، كل أذون
-- التوريد، وكل المنتجات (بما فيهم المخفي). الرصيد بيبقى صفر تمامًا.
-- اللي **مش** بيتمسح: أوامر الشغل، تقاريرها، صورها، معايناتها، العملاء،
-- الفئات، المستخدمين، سجل العمليات.
--
-- قبل أي مسح، الدالة بتفحص كل صنف: لو صنف ماسك أمر شغل (خامات مصروفة/مرتجع/
-- طلب صرف/تقرير فني) أو أي جدول تاني، **مفيش أي حاجة بتتمسح خالص** وبترجع
-- رسالة فيها اسم الصنف والمستند اللي ماسكه.
-- ═══════════════════════════════════════════════════════════════════════════

drop function if exists public.stock_wipe_preflight();
drop function if exists public.stock_wipe(text);

-- ───────── 1) الفحص (معاينة من غير أي مسح) ─────────
create or replace function public.stock_wipe_preflight() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  n_prod int; n_mov int; n_ser int; n_adj int; n_rec int; n_ret int; n_req int; n_use int;
  blocked jsonb := '[]'::jsonb;
  r record; b jsonb;
begin
  if not public.is_stock_manager() then
    raise exception 'تصفير المخزن لمدير المخزن أو المالك بس';
  end if;
  if to_regprocedure('public.product_blockers(uuid)') is null then
    raise exception 'شغّل sql/step24.sql الأول (دالة فحص المراجع مش موجودة)';
  end if;

  select count(*) into n_prod from public.products;
  select count(*) into n_mov  from public.stock_movements;
  select count(*) into n_ser  from public.stock_items;
  select count(*) into n_adj  from public.stock_adjustments;
  select count(*) into n_rec  from public.stock_receipts;
  select count(*) into n_ret  from public.stock_returns;
  select count(*) into n_req  from public.stock_issue_request_lines;
  select count(*) into n_use  from public.order_stock_usage;

  for r in select id, name from public.products order by name loop
    b := public.product_blockers(r.id);
    if jsonb_array_length(b) > 0 then
      blocked := blocked || jsonb_build_object('product', r.name, 'refs', b);
    end if;
  end loop;

  return jsonb_build_object(
    'ok', jsonb_array_length(blocked) = 0,
    'counts', jsonb_build_object(
      'products', n_prod, 'movements', n_mov, 'serials', n_ser, 'adjustments', n_adj,
      'receipts', n_rec, 'returns', n_ret, 'issue_lines', n_req, 'usage', n_use),
    'blocked', blocked);
end $$;
grant execute on function public.stock_wipe_preflight() to authenticated;

-- ───────── 2) التصفير ─────────
create or replace function public.stock_wipe(p_confirm text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pv jsonb; r record; detail text := '';
  n_prod int := 0; n_mov int := 0; n_ser int := 0; n_adj int := 0; n_rec int := 0;
begin
  if not public.is_stock_manager() then
    raise exception 'تصفير المخزن لمدير المخزن أو المالك بس';
  end if;
  if btrim(coalesce(p_confirm, '')) <> 'تصفير المخزن' then
    raise exception 'مفيش تنفيذ — كلمة التأكيد لازم تكون: تصفير المخزن';
  end if;

  pv := public.stock_wipe_preflight();

  -- فيه أصناف ماسكة مستندات؟ مفيش أي مسح، وبنرجّع التفاصيل
  if (pv ->> 'ok')::boolean is not true then
    for r in select value from jsonb_array_elements(pv -> 'blocked') loop
      detail := detail || E'\n• ' || (r.value ->> 'product') || ' → ' ||
                (select string_agg(x ->> 'label', ' / ') from jsonb_array_elements(r.value -> 'refs') x);
    end loop;
    return jsonb_build_object(
      'ok', false,
      'deleted', false,
      'message', 'مفيش أي حاجة اتمسحت: الأصناف دي مربوطة بمستندات وهتضيع لو اتمسحت:' || detail,
      'counts', pv -> 'counts',
      'blocked', pv -> 'blocked');
  end if;

  -- الترتيب: حركات → سيريالات → أذون تسوية → أذون توريد → منتجات
  delete from public.stock_movements;    get diagnostics n_mov = row_count;
  delete from public.stock_items;        get diagnostics n_ser = row_count;
  delete from public.stock_adjustments;  get diagnostics n_adj = row_count;
  delete from public.stock_receipts;     get diagnostics n_rec = row_count;
  delete from public.products;           get diagnostics n_prod = row_count;

  begin
    perform public.audit('stock_wipe', 'stock',
      'تصفير المخزن: ' || n_prod || ' منتج و' || n_mov || ' حركة اتشالوا',
      jsonb_build_object('منتجات', n_prod, 'حركات', n_mov, 'سيريالات', n_ser,
                         'أذون تسوية', n_adj, 'أذون توريد', n_rec));
  exception when others then
    raise warning 'stock_wipe audit failed: %', sqlerrm;
  end;

  return jsonb_build_object(
    'ok', true,
    'deleted', true,
    'message', 'المخزن بقى صفر: ' || n_prod || ' منتج و' || n_mov || ' حركة اتشالوا. ارفع الشيت من شاشة الاستيراد.',
    'products', n_prod, 'movements', n_mov, 'serials', n_ser,
    'adjustments', n_adj, 'receipts', n_rec);
end $$;
grant execute on function public.stock_wipe(text) to authenticated;

-- ───────── 3) التنفيذ ─────────
-- لو عايز تتفرج بس قبل أي مسح: شغّل السطر ده لوحده
--   select public.stock_wipe_preflight();
--
-- السطر اللي تحت هو اللي بينفّذ. لو رجع "ok": false يبقى مفيش أي حاجة اتمسحت،
-- والرسالة بتقول إيه اللي ماسك إيه.
select public.stock_wipe('تصفير المخزن');
