-- ═══════════════════════════════════════════════════════════════════════════
-- Step 21: تصحيحين صغيرين على step20
--   1) restore_work_order: ما يعملش حاجة على أمر مش مؤرشف (ولا يكتب سطر في السجل)
--   2) report_credentials: الحاجز بقى على القراءة والكتابة كلها (مش SELECT بس)
-- شغّله مرة واحدة في Supabase > SQL Editor (بعد step20). كله additive وآمن.
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────── 1) الاسترجاع: للأمر المؤرشف بس ─────────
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
  -- مش مؤرشف (أو اتسترجع قبل كده): مفيش حاجة نعملها، ومفيش سطر في سجل العمليات
  if o.archived_at is null then
    return;
  end if;
  st := coalesce(nullif(o.status_before_archive, ''), 'new');
  execute format('update work_orders set status = %L, archived_at = null, status_before_archive = null where id = $1', st)
    using wo;
  perform public.audit('order_restore', wo::text,
    'استرجاع أمر #' || o.order_no || ' — ' || o.client_name,
    jsonb_build_object('الحالة بعد الاسترجاع', st));
end $$;
grant execute on function public.restore_work_order(uuid) to authenticated;

-- ───────── 2) باسوردات الأجهزة: القراءة والكتابة كلها تحت نفس الصلاحية ─────────
-- القاعدة:
--   • إداري معاه can_see_credentials: يقرا + يضيف + يعدّل + يحذف (لازم يصلّح IP أو باسورد غلط).
--   • إداري من غير الصلاحية: لا قراءة ولا كتابة ولا حذف (مينفعش يعدّل حاجة مش شايفها).
--   • الفني المسند له الأمر: يقرا + يضيف + يعدّل باسوردات تقرير أمره (ده اللي التطبيق بيعمله)، ومش بيحذف.
--   • حذف أمر شغل بيتمسح معاه باسورداته من دالة delete_work_order (مش من الجدول مباشرة).
-- الحاجز هنا restrictive: بيضيّق أي policy قديمة واسعة (زي admin_all في step18) ومش بيمنح صلاحية لوحده.

drop policy if exists rc_cred_guard on public.report_credentials;

drop policy if exists rc_cred_sel on public.report_credentials;
create policy rc_cred_sel on public.report_credentials as restrictive for select to authenticated
  using (
    (public.my_role() = 'admin' and public.can_see_credentials())
    or exists (
      select 1 from public.site_reports sr
      join public.work_order_techs t on t.work_order_id = sr.work_order_id
      where sr.id = report_credentials.report_id and t.tech_id = auth.uid()
    )
  );

drop policy if exists rc_cred_ins on public.report_credentials;
create policy rc_cred_ins on public.report_credentials as restrictive for insert to authenticated
  with check (
    (public.my_role() = 'admin' and public.can_see_credentials())
    or exists (
      select 1 from public.site_reports sr
      join public.work_order_techs t on t.work_order_id = sr.work_order_id
      where sr.id = report_credentials.report_id and t.tech_id = auth.uid()
    )
  );

drop policy if exists rc_cred_upd on public.report_credentials;
create policy rc_cred_upd on public.report_credentials as restrictive for update to authenticated
  using (
    (public.my_role() = 'admin' and public.can_see_credentials())
    or exists (
      select 1 from public.site_reports sr
      join public.work_order_techs t on t.work_order_id = sr.work_order_id
      where sr.id = report_credentials.report_id and t.tech_id = auth.uid()
    )
  )
  with check (
    (public.my_role() = 'admin' and public.can_see_credentials())
    or exists (
      select 1 from public.site_reports sr
      join public.work_order_techs t on t.work_order_id = sr.work_order_id
      where sr.id = report_credentials.report_id and t.tech_id = auth.uid()
    )
  );

drop policy if exists rc_cred_del on public.report_credentials;
create policy rc_cred_del on public.report_credentials as restrictive for delete to authenticated
  using (public.my_role() = 'admin' and public.can_see_credentials());

-- ═══════════════════════════════════════════════════════════════════════════
-- للتأكد:
--   select public.restore_work_order('00000000-0000-0000-0000-000000000000');
--   select * from pg_policies where tablename = 'report_credentials';
-- ═══════════════════════════════════════════════════════════════════════════
