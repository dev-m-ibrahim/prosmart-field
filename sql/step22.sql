-- ═══════════════════════════════════════════════════════════════════════════
-- Step 22: استيراد أرصدة المخزن من شيت (Excel / CSV) — معاينة الأول وبعدين تطبيق
-- شغّله مرة واحدة في Supabase > SQL Editor (بعد step21).
--
-- الفكرة: الرصيد في النظام = مجموع الحركات (stock_balance). فمفيش عمود رصيد
-- بيتكتب عليه؛ الاستيراد بيكتب **فرق** لكل صنف كحركة in / out عادية، مربوطة
-- بإذن تسوية (stock_adjustments) فيه اسم الملف ومين عملها وامتى.
--
-- المطابقة بتتطبع قبل ما تقارن (مسافات، شرطات، همزات/تاء مربوطة/ألف مقصورة)،
-- والصف اللي مش لاقي صنف **مش بيتعمل صنف جديد لوحده**: بيرجع «محتاج قرار» ومعاه
-- أقرب الأصناف، والأدمن هو اللي يربطه أو يقرر إنه جديد.
-- ═══════════════════════════════════════════════════════════════════════════

-- نفس الحكاية لو فيه نسخة قديمة من أي دالة بنوع رجوع مختلف: تتشال الأول (create or replace مش بيغيّر نوع الرجوع)
drop function if exists public.stock_import_preview(jsonb);
drop function if exists public.stock_import_apply(text, text, text, jsonb);
drop function if exists public.stock_adjustments_list();
drop function if exists public.stock_name_score(text, text);
drop function if exists public.stock_norm(text);

-- ───────── 0) تطبيع الأسماء للمقارنة ─────────
-- trim + مسافات متكررة + «-» و«–» و«—» واحد + أ/إ/آ/ٱ = ا + ى = ي + ة = ه
-- + شيل التشكيل والتطويل + حروف صغيرة.
create or replace function public.stock_norm(txt text)
returns text
language sql immutable as $$
  select btrim(
    regexp_replace(
      regexp_replace(
        translate(lower(coalesce(txt, '')), 'أإآٱىة–—−ـًٌٍَُِّْ', 'اااايه---'),
        '\s+', ' ', 'g'),
      '\s*-\s*', '-', 'g'))
$$;
grant execute on function public.stock_norm(text) to authenticated;

-- درجة التشابه بين اسمين (0..1): نسبة الكلمات المشتركة، وبتزيد لو اسم جوه التاني
create or replace function public.stock_name_score(a text, b text)
returns numeric
language plpgsql immutable as $$
declare
  na text := public.stock_norm(a);
  nb text := public.stock_norm(b);
  wa text[]; wb text[]; common int; tot int; ja numeric;
begin
  if na = '' or nb = '' then return 0; end if;
  wa := array_remove(string_to_array(na, ' '), '');
  wb := array_remove(string_to_array(nb, ' '), '');
  if wa is null or wb is null then return 0; end if;
  select count(*) into common from (select unnest(wa) intersect select unnest(wb)) s;
  tot := greatest(coalesce(array_length(wa, 1), 0), coalesce(array_length(wb, 1), 0));
  if tot = 0 then return 0; end if;
  ja := common::numeric / tot;
  if position(na in nb) > 0 or position(nb in na) > 0 then
    ja := greatest(ja, 0.9);
  end if;
  return round(ja, 2);
end $$;
grant execute on function public.stock_name_score(text, text) to authenticated;

-- ───────── 1) إذن التسوية (رأس العملية) ─────────
create table if not exists public.stock_adjustments (
  id            uuid primary key default gen_random_uuid(),
  source_file   text,                       -- اسم الشيت اللي اتقرأ
  note          text,
  items_count   int not null default 0,     -- عدد الأصناف اللي اتغيرت
  created_count int not null default 0,     -- عدد الأصناف الجديدة اللي اتضافت
  total_in      numeric not null default 0,
  total_out     numeric not null default 0,
  created_by    uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);
alter table public.stock_adjustments enable row level security;   -- الوصول من الدوال بس

alter table public.stock_movements add column if not exists adjustment_id uuid
  references public.stock_adjustments(id) on delete set null;
create index if not exists stock_movements_adj_idx on public.stock_movements(adjustment_id);

-- ───────── 2) المعاينة ─────────
-- p_rows = [{ name, barcode, model, qty, product_id?, create?, skip? }]
--   product_id: الأدمن ربط الصف بصنف موجود بنفسه
--   create:     الأدمن قرر إنه صنف جديد
--   skip:       الأدمن قرر يستبعد الصف (مش موجود في المخزن ومش عايز يضيفه)
-- بيرجع: token + rows + summary. الـ token بيتحسب من (الصف، الصنف/القرار، الكمية،
-- الرصيد الحالي) فلو أي رصيد أو قرار اتغير بعد المعاينة، التطبيق بيترفض.
create or replace function public.stock_import_preview(p_rows jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r jsonb;
  i int := 0;
  v_disp text; v_bc text; v_mdl text; v_qty numeric;
  v_nn text; v_nb text; v_nm text;
  v_manual uuid; v_create boolean; v_skip boolean;
  pid uuid; pname text; hits int; old_bal numeric; trk boolean; hid boolean;
  st text; rsn text; key text; d numeric; sug jsonb;
  seen text[] := '{}';
  out_rows jsonb := '[]'::jsonb;
  tok_rows jsonb := '[]'::jsonb;
  n_upd int := 0; n_new int := 0; n_same int := 0; n_bad int := 0; n_dup int := 0;
  n_unm int := 0; n_skip int := 0;
  n_in numeric := 0; n_out numeric := 0;
begin
  if not public.is_stock_manager() then
    raise exception 'استيراد الأرصدة لمدير المخزن بس';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'مفيش صفوف في الشيت';
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    raise exception 'الحد الأقصى 2000 صنف في المرة الواحدة';
  end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_disp   := nullif(btrim(coalesce(r->>'name', '')), '');
    v_bc     := nullif(btrim(coalesce(r->>'barcode', '')), '');
    v_mdl    := nullif(btrim(coalesce(r->>'model', '')), '');
    v_qty    := case when btrim(coalesce(r->>'qty', '')) ~ '^[0-9]+([.][0-9]+)?$'
                     then btrim(r->>'qty')::numeric else null end;
    v_manual := nullif(btrim(coalesce(r->>'product_id', '')), '')::uuid;
    v_create := coalesce((r->>'create')::boolean, false);
    v_skip   := coalesce((r->>'skip')::boolean, false);

    v_nn := nullif(public.stock_norm(v_disp), '');
    v_nb := nullif(public.stock_norm(v_bc), '');
    v_nm := nullif(public.stock_norm(v_mdl), '');

    pid := null; pname := null; old_bal := null; trk := false; hid := false;
    st := 'update'; rsn := null; d := null; sug := null;

    if v_skip then
      st := 'skipped';
    elsif v_disp is null and v_bc is null and v_manual is null then
      st := 'invalid'; rsn := 'مفيش اسم ولا باركود';
    elsif v_qty is null then
      st := 'invalid'; rsn := 'الكمية مش رقم صحيح (أو سالبة)';
    end if;

    -- 1) ربط يدوي من الأدمن
    if st = 'update' and v_manual is not null then
      select count(*), (array_agg(p.id))[1] into hits, pid from public.products p where p.id = v_manual;
      if hits = 0 then
        pid := null; st := 'invalid'; rsn := 'الصنف اللي اتربط بيه مش موجود';
      end if;
    end if;

    -- 2) مطابقة بالباركود (بعد التطبيع)
    if st = 'update' and pid is null and v_nb is not null then
      select count(*), (array_agg(p.id))[1] into hits, pid
        from public.products p
       where public.stock_norm(coalesce(p.barcode, '')) = v_nb;
      if hits > 1 then
        pid := null; st := 'invalid'; rsn := 'الباركود ده متكرر في المخزن أكتر من مرة';
      end if;
    end if;

    -- 3) مطابقة بالاسم + الموديل (بعد التطبيع)
    if st = 'update' and pid is null and v_nn is not null and v_nm is not null then
      select count(*), (array_agg(p.id))[1] into hits, pid
        from public.products p
       where public.stock_norm(p.name) = v_nn
         and public.stock_norm(coalesce(p.model, '')) = v_nm;
      if hits <> 1 then pid := null; end if;
    end if;

    -- 4) مطابقة بالاسم لوحده
    if st = 'update' and pid is null and v_nn is not null then
      select count(*), (array_agg(p.id))[1] into hits, pid
        from public.products p
       where public.stock_norm(p.name) = v_nn;
      if hits = 0 then
        pid := null;
      elsif hits > 1 then
        pid := null; st := 'invalid';
        rsn := 'الاسم ده موجود في المخزن أكتر من مرة — اربطه بصنف أو استخدم الباركود';
      end if;
    end if;

    -- 5) مفيش مطابقة: قرار الأدمن (جديد) أو «محتاج قرار» + أقرب الأصناف
    if st = 'update' and pid is null then
      if v_create then
        st := 'create';
      else
        st := 'unmatched';
        select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'score', s.score)), '[]'::jsonb)
          into sug
          from (
            select p.id, p.name, round(public.stock_name_score(v_disp, p.name) * 100) as score
              from public.products p
             where not coalesce(p.is_hidden, false)
             order by 3 desc
             limit 3
          ) s
         where s.score >= 25;
      end if;
    end if;

    -- 6) تكرار داخل الشيت نفسه
    if st in ('update', 'create', 'unmatched') then
      key := case when pid is not null then 'id:' || pid::text
                  else 'new:' || coalesce(v_nn, '') || '|' || coalesce(v_nb, '') end;
      if key = any(seen) then
        st := 'duplicate'; rsn := 'الصف ده متكرر في الشيت';
      end if;
      seen := seen || key;
    end if;

    -- 7) الفرق
    if st = 'update' then
      select p.name, coalesce(p.track_serial, false), coalesce(p.is_hidden, false)
        into pname, trk, hid
        from public.products p where p.id = pid;
      if trk then
        st := 'invalid';
        rsn := 'منتج بسيريال — رصيده بيتعدل بالاستلام والصرف مش بالاستيراد';
      else
        select coalesce(sum(case m.type::text
                              when 'in'  then abs(m.quantity)
                              when 'out' then -abs(m.quantity)
                              else 0 end), 0)
          into old_bal
          from public.stock_movements m where m.product_id = pid;
        d := v_qty - old_bal;
        if d = 0 then st := 'same'; end if;
      end if;
    elsif st = 'create' then
      d := v_qty;
    end if;

    -- 8) العدادات
    if st = 'invalid' then
      n_bad := n_bad + 1;
    elsif st = 'duplicate' then
      n_dup := n_dup + 1;
    elsif st = 'unmatched' then
      n_unm := n_unm + 1;
    elsif st = 'skipped' then
      n_skip := n_skip + 1;
    elsif st = 'same' then
      n_same := n_same + 1;
    elsif st = 'create' then
      n_new := n_new + 1; n_in := n_in + v_qty;
    elsif st = 'update' then
      n_upd := n_upd + 1;
      if d > 0 then n_in := n_in + d; else n_out := n_out + abs(d); end if;
    end if;

    out_rows := out_rows || jsonb_build_object(
      'line', i, 'status', st, 'product_id', pid,
      'name', v_disp, 'product_name', pname, 'barcode', v_bc, 'model', v_mdl,
      'old_balance', old_bal, 'new_balance', v_qty, 'delta', d,
      'reason', rsn, 'hidden', hid, 'track_serial', trk,
      'suggestions', coalesce(sug, '[]'::jsonb));

    tok_rows := tok_rows || jsonb_build_object(
      'l', i,
      'p', coalesce(pid::text,
                    case when st = 'skipped' then 'skip'
                         when st = 'unmatched' then 'unm:' || coalesce(v_nn, '')
                         else 'new:' || coalesce(v_nn, '') end),
      'q', v_qty, 'o', old_bal);
  end loop;

  return jsonb_build_object(
    'token', md5(tok_rows::text),
    'rows', out_rows,
    'summary', jsonb_build_object(
      'total', i, 'update', n_upd, 'create', n_new, 'same', n_same,
      'invalid', n_bad, 'duplicate', n_dup, 'unmatched', n_unm, 'skipped', n_skip,
      'net_in', n_in, 'net_out', n_out));
end $$;
grant execute on function public.stock_import_preview(jsonb) to authenticated;

-- ───────── 3) التطبيق: بيطابق المعاينة بالظبط، وبعدين يكتب الحركات ─────────
create or replace function public.stock_import_apply(
  p_token text, p_file text, p_note text, p_rows jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pv jsonb; r jsonb; aid uuid;
  n_new int := 0; n_upd int := 0; n_bad int := 0; n_unm int := 0;
  n_in numeric := 0; n_out numeric := 0;
  pid uuid; qty numeric; d numeric;
begin
  if not public.is_stock_manager() then
    raise exception 'استيراد الأرصدة لمدير المخزن بس';
  end if;

  pv := public.stock_import_preview(p_rows);

  select count(*) into n_bad
    from jsonb_array_elements(pv->'rows') x
   where x->>'status' in ('invalid', 'duplicate');
  select count(*) into n_unm
    from jsonb_array_elements(pv->'rows') x
   where x->>'status' = 'unmatched';
  if n_unm > 0 then
    raise exception 'في % صفوف محتاجة قرار: اربطها بصنف موجود أو اعتبرها أصناف جديدة أو استبعدها', n_unm;
  end if;
  if n_bad > 0 then
    raise exception 'في % صفوف فيها مشكلة — صلّحها أو استبعدها من الشيت الأول', n_bad;
  end if;

  if coalesce(p_token, '') = '' or (pv->>'token') is distinct from p_token then
    raise exception 'الأرصدة اتغيرت بعد المعاينة اللي شوفتها. اعمل معاينة تانية وراجعها قبل التطبيق';
  end if;

  insert into public.stock_adjustments (source_file, note, created_by)
    values (nullif(btrim(coalesce(p_file, '')), ''), nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
    returning id into aid;

  for r in select value from jsonb_array_elements(pv->'rows') loop
    if r->>'status' = 'create' then
      insert into public.products (name, barcode, model)
        values (r->>'name', nullif(r->>'barcode', ''), nullif(r->>'model', ''))
        returning id into pid;
      n_new := n_new + 1;
      qty := coalesce((r->>'new_balance')::numeric, 0);
      if qty > 0 then
        insert into public.stock_movements (product_id, type, quantity, adjustment_id)
          values (pid, 'in', qty, aid);
        n_in := n_in + qty;
      end if;

    elsif r->>'status' = 'update' then
      pid := (r->>'product_id')::uuid;
      d   := coalesce((r->>'delta')::numeric, 0);
      if d > 0 then
        insert into public.stock_movements (product_id, type, quantity, adjustment_id)
          values (pid, 'in', d, aid);
        n_in := n_in + d; n_upd := n_upd + 1;
      elsif d < 0 then
        insert into public.stock_movements (product_id, type, quantity, adjustment_id)
          values (pid, 'out', abs(d), aid);
        n_out := n_out + abs(d); n_upd := n_upd + 1;
      end if;
    end if;
  end loop;

  update public.stock_adjustments
     set items_count = n_new + n_upd, created_count = n_new,
         total_in = n_in, total_out = n_out
   where id = aid;

  begin
    perform public.audit('stock_import', aid::text,
      'استيراد أرصدة من شيت: ' || coalesce(nullif(btrim(coalesce(p_file, '')), ''), 'بدون اسم')
      || ' — ' || (n_new + n_upd) || ' صنف',
      jsonb_build_object('جديد', n_new, 'متعدل', n_upd, 'داخل', n_in, 'خارج', n_out));
  exception when others then
    raise warning 'stock_import audit failed: %', sqlerrm;
  end;

  return jsonb_build_object(
    'adjustment_id', aid, 'created', n_new, 'updated', n_upd,
    'total_in', n_in, 'total_out', n_out);
end $$;
grant execute on function public.stock_import_apply(text, text, text, jsonb) to authenticated;

-- ───────── 4) سجل التسويات (مين، امتى، من أي ملف، وكام) ─────────
create or replace function public.stock_adjustments_list()
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(s.x order by s.ts desc), '[]'::jsonb) from (
    select a.created_at as ts, jsonb_build_object(
      'id', a.id, 'file', a.source_file, 'note', a.note,
      'items', a.items_count, 'created', a.created_count,
      'in', a.total_in, 'out', a.total_out,
      'by', pr.full_name, 'at', a.created_at) as x
      from public.stock_adjustments a
      left join public.profiles pr on pr.id = a.created_by
     order by a.created_at desc
     limit 50
  ) s
$$;
grant execute on function public.stock_adjustments_list() to authenticated;
