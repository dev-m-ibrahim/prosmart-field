-- Step 18: الإداري يتسند له أوامر شغل ويملا التقارير زي الفني — شغّله مرة واحدة في SQL Editor
-- كله additive (policies بتزود صلاحية للإداري بس) ومبيغيرش حاجة للفنيين.
-- ملحوظة: جداول work_orders / work_order_techs / site_reports / report_credentials / work_order_tasks
-- مش معرّفة في ملفات step7..17 (اتعملت في خطوات قبلها)، فمش قادر أشوف الـ RLS بتاعتها.
-- الـ policies دي مجرد ضمان إن الأدمن يقدر يعمل كل اللي الفني بيعمله على الأمر المتسند له.

do $$
declare t text;
begin
  foreach t in array array['work_orders','work_order_techs','work_order_tasks','site_reports','report_credentials','work_order_photos'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists admin_all_%I on public.%I', t, t);
      execute format($p$create policy admin_all_%I on public.%I for all to authenticated
        using (public.my_role() = 'admin') with check (public.my_role() = 'admin')$p$, t, t);
    end if;
  end loop;
end $$;

-- تأكد إن finish_order و submit_task مش بيشترطوا role='technician' (الدوال دي مش في الريبو):
--   select pg_get_functiondef('public.finish_order(uuid,boolean)'::regprocedure);
--   select pg_get_functiondef(p.oid) from pg_proc p where proname = 'submit_task';
-- لو لقيت شرط زي role = 'technician' ابعتهولي أعدله.
