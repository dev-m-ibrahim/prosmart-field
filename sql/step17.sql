-- Step 17: المستلم في إذن الصرف + تسليم الباقي لمدير المخزن + إخفاء المنتجات اللي عليها حركات
-- شغّله مرة واحدة في SQL Editor (بعد step16)

-- ═════════ 1) إخفاء منتج (بدل الحذف لو عليه حركات) ═════════
alter table products add column if not exists is_hidden boolean not null default false;

do $$
declare has_min boolean; v text;
begin
  select exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'products' and column_name = 'min_stock') into has_min;
  v := 'select p.id as product_id, p.name, p.brand, p.model, p.category, p.barcode, '
    || case when has_min then 'p.min_stock' else '0::numeric as min_stock' end
    || ', coalesce(p.track_serial, false) as track_serial, '
    || 'coalesce(sum(case m.type::text when ''in'' then abs(m.quantity) when ''out'' then -abs(m.quantity) else 0 end), 0) as balance, '
    || 'p.category_id, coalesce(public.category_path(p.category_id), p.category) as category_path '
    || 'from public.products p left join public.stock_movements m on m.product_id = p.id '
    || 'where not coalesce(p.is_hidden, false) group by p.id';
  begin
    execute 'create or replace view public.stock_balance as ' || v;
  exception when others then
    execute 'drop view public.stock_balance';
    execute 'create view public.stock_balance as ' || v;
  end;
  execute 'grant select on public.stock_balance to authenticated';
end $$;

-- ═════════ 2) المستلم في إذن الصرف ═════════
alter table stock_issue_requests add column if not exists received_by uuid references profiles(id) on delete set null;

-- تنفيذ الصرف (نفس step16 + إشعار للمستلم)
create or replace function public._apply_issue(rid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r stock_issue_requests%rowtype; ln record; bal numeric; free numeric; o work_orders%rowtype;
begin
  select * into r from stock_issue_requests where id = rid and status = 'pending' for update;
  if not found then raise exception 'الطلب مش موجود أو اتراجع قبل كده'; end if;
  for ln in
    select l.product_id, l.stock_item_id, l.quantity, p.name
      from stock_issue_request_lines l join products p on p.id = l.product_id
     where l.request_id = rid
  loop
    if ln.stock_item_id is not null then
      select coalesce(sum(case m.type::text when 'in' then 1 when 'out' then -1 else 0 end), 0) into free
        from stock_movements m where m.stock_item_id = ln.stock_item_id;
      if free <= 0 then raise exception 'السيريال مش متاح في المخزن (%)', ln.name; end if;
      insert into stock_movements (product_id, stock_item_id, type, quantity, work_order_id, issue_request_id)
        values (ln.product_id, ln.stock_item_id, 'out', 1, r.work_order_id, rid);
    else
      select coalesce(sum(case m.type::text when 'in' then abs(m.quantity) when 'out' then -abs(m.quantity) else 0 end), 0) into bal
        from stock_movements m where m.product_id = ln.product_id;
      if bal < ln.quantity then raise exception 'الرصيد مش كفاية: % (المتاح %)', ln.name, bal; end if;
      insert into stock_movements (product_id, type, quantity, work_order_id, issue_request_id)
        values (ln.product_id, 'out', ln.quantity, r.work_order_id, rid);
    end if;
  end loop;
  update stock_issue_requests set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now() where id = rid;

  begin
    if r.received_by is not null then
      select * into o from work_orders where id = r.work_order_id;
      perform public.push_to_users('اتصرفلك خامات', 'أمر #' || o.order_no || ' · ' || o.client_name
        || E'\nراجع الخامات في تفاصيل الأمر وسلّم الباقي لمدير المخزن بعد الشغل', o.id, array[r.received_by]);
    end if;
  exception when others then
    raise warning '_apply_issue notify failed: %', sqlerrm;
  end;
end $$;
revoke all on function public._apply_issue(uuid) from public, anon, authenticated;

-- طلب صرف + المستلم (إجباري)
drop function if exists public.request_issue(uuid, jsonb, text);
create or replace function public.request_issue(p_wo uuid, p_lines jsonb, p_note text default null, p_receiver uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare rid uuid; l jsonb; sid uuid; q numeric; o work_orders%rowtype; mgr uuid; who text;
begin
  if not (public.my_role() in ('admin', 'storekeeper') or public.is_stock_manager()) then
    raise exception 'مش مصرّح لك تطلب صرف';
  end if;
  if p_receiver is null or not exists (select 1 from profiles where id = p_receiver and is_active) then
    raise exception 'اختار المستلم';
  end if;
  select * into o from work_orders where id = p_wo and status::text <> 'cancelled';
  if not found then raise exception 'أمر الشغل مش موجود أو ملغي'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'القائمة فاضية';
  end if;

  insert into stock_issue_requests (work_order_id, requested_by, note, received_by)
    values (p_wo, auth.uid(), nullif(trim(coalesce(p_note, '')), ''), p_receiver) returning id into rid;
  for l in select * from jsonb_array_elements(p_lines) loop
    sid := nullif(l ->> 'stock_item_id', '')::uuid;
    q := case when sid is not null then 1 else coalesce((l ->> 'quantity')::numeric, 0) end;
    if q <= 0 then raise exception 'كمية غلط'; end if;
    insert into stock_issue_request_lines (request_id, product_id, stock_item_id, quantity)
      values (rid, (l ->> 'product_id')::uuid, sid, q);
  end loop;

  if public.is_stock_manager() then
    perform public._apply_issue(rid);
    return jsonb_build_object('id', rid, 'status', 'approved');
  end if;

  begin
    mgr := public.stock_manager_id();
    select full_name into who from profiles where id = auth.uid();
    perform public.push_to_users('طلب صرف جديد محتاج موافقتك',
      coalesce(who, 'إداري') || ' طلب صرف لأمر #' || o.order_no || ' · ' || o.client_name, o.id,
      case when mgr is null then '{}'::uuid[] else array[mgr] end);
  exception when others then
    raise warning 'request_issue notify failed: %', sqlerrm;
  end;
  return jsonb_build_object('id', rid, 'status', 'pending');
end $$;
grant execute on function public.request_issue(uuid, jsonb, text, uuid) to authenticated;

-- قائمة الطلبات + اسم المستلم
create or replace function public.issue_requests() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(s.x order by s.ts desc), '[]'::jsonb) from (
    select r.created_at as ts, jsonb_build_object(
      'id', r.id, 'status', r.status, 'note', r.note, 'reject_reason', r.reject_reason,
      'created_at', r.created_at, 'reviewed_at', r.reviewed_at,
      'order_no', w.order_no, 'client', w.client_name, 'by', pr.full_name,
      'receiver', rc.full_name,
      'mine', r.requested_by = auth.uid(),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                  'product', p.name, 'model', p.model, 'serial', si.serial_number, 'qty', l.quantity)), '[]'::jsonb)
                  from stock_issue_request_lines l
                  join products p on p.id = l.product_id
                  left join stock_items si on si.id = l.stock_item_id
                 where l.request_id = r.id)) as x
      from stock_issue_requests r
      join work_orders w on w.id = r.work_order_id
      left join profiles pr on pr.id = r.requested_by
      left join profiles rc on rc.id = r.received_by
     where (public.is_stock_manager() or r.requested_by = auth.uid())
       and (r.status = 'pending' or r.created_at > now() - interval '30 days')
     order by r.created_at desc limit 100
  ) s
$$;
grant execute on function public.issue_requests() to authenticated;

-- ═════════ 3) خامات الأمر (للفني) + مين استلم كل صنف ═════════
create or replace function public.order_stock_lines(wo uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare res jsonb;
begin
  if not (public.my_role() in ('admin', 'storekeeper')
          or exists (select 1 from work_order_techs where work_order_id = wo and tech_id = auth.uid())) then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(q.l order by q.l ->> 'name'), '[]'::jsonb) into res
  from (
    select jsonb_build_object(
      'product_id', p.id, 'name', p.name, 'model', p.model,
      'track_serial', coalesce(p.track_serial, false),
      'issued', o.issued,
      'receivers', (select string_agg(distinct pr.full_name, '، ')
                      from stock_issue_request_lines l
                      join stock_issue_requests rq on rq.id = l.request_id and rq.status = 'approved' and rq.work_order_id = wo
                      join profiles pr on pr.id = rq.received_by
                     where l.product_id = p.id),
      'returned', coalesce(r.returned, 0) + coalesce(rp.pending, 0), 'returned_pending', coalesce(rp.pending, 0),
      'installed', case when coalesce(p.track_serial, false) then coalesce(u.inst_serial, 0) else coalesce(u.inst, 0) end,
      'serials', case when coalesce(p.track_serial, false) then (
          select coalesce(jsonb_agg(jsonb_build_object(
                   'id', si.id, 'sn', si.serial_number,
                   'pending_return', exists (select 1 from stock_returns sr2 where sr2.work_order_id = wo and sr2.stock_item_id = si.id and sr2.status = 'pending'),
                   'state', case
                     when exists (select 1 from stock_movements m2 where m2.work_order_id = wo and m2.stock_item_id = si.id and m2.type::text = 'in') then 'returned'
                     when exists (select 1 from stock_returns sr where sr.work_order_id = wo and sr.stock_item_id = si.id and sr.status = 'pending') then 'returned'
                     when exists (select 1 from order_stock_usage u2 where u2.work_order_id = wo and u2.stock_item_id = si.id and u2.installed > 0) then 'installed'
                     else 'pending' end
                 ) order by si.serial_number), '[]'::jsonb)
            from stock_items si
           where si.id in (select stock_item_id from stock_movements
                            where work_order_id = wo and type::text = 'out' and stock_item_id is not null and product_id = p.id))
        else '[]'::jsonb end
    ) as l
    from products p
    join (select product_id, sum(abs(quantity)) as issued from stock_movements
           where work_order_id = wo and type::text = 'out' group by product_id) o on o.product_id = p.id
    left join (select product_id, sum(abs(quantity)) as returned from stock_movements
                where work_order_id = wo and type::text = 'in' group by product_id) r on r.product_id = p.id
    left join (select product_id, sum(quantity) as pending from stock_returns
                where work_order_id = wo and status = 'pending' group by product_id) rp on rp.product_id = p.id
    left join (select product_id,
                      sum(installed) filter (where stock_item_id is null) as inst,
                      sum(installed) filter (where stock_item_id is not null) as inst_serial
                 from order_stock_usage where work_order_id = wo group by product_id) u on u.product_id = p.id
  ) q;
  return res;
end $$;
grant execute on function public.order_stock_lines(uuid) to authenticated;

-- ═════════ 4) إشعار لمدير المخزن لما فني يسلّم مرتجع ═════════
create or replace function public.notify_return() returns trigger
language plpgsql security definer set search_path = public as $$
declare mgr uuid; o work_orders%rowtype; who text;
begin
  begin
    if not exists (select 1 from stock_returns
                    where work_order_id = new.work_order_id and requested_by is not distinct from new.requested_by
                      and status = 'pending' and id <> new.id and created_at > now() - interval '2 minutes') then
      mgr := public.stock_manager_id();
      if mgr is not null then
        select * into o from work_orders where id = new.work_order_id;
        select full_name into who from profiles where id = new.requested_by;
        perform public.push_to_users('مرتجع مستني موافقتك',
          coalesce(who, 'فني') || ' سلّم مرتجع من أمر #' || o.order_no || ' · ' || o.client_name, o.id, array[mgr]);
      end if;
    end if;
  exception when others then
    raise warning 'notify_return failed: %', sqlerrm;
  end;
  return new;
end $$;
drop trigger if exists trg_notify_return on stock_returns;
create trigger trg_notify_return after insert on stock_returns
  for each row execute function public.notify_return();
