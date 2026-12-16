-- ═══════════════════════════════════════════════════════════════════════════
-- Step 23: حساب المالك كمان له كل صلاحيات المخزن
-- شغّله مرة واحدة في Supabase > SQL Editor (بعد step22).
--
-- مش بنكرر الصلاحيات: كل سياسات المخزن (step16) وكل دوال المخزن (step16/17/22)
-- بتسأل دالة واحدة — public.is_stock_manager() — فبنوسّعها هي بس.
-- المالك = profiles.is_owner (نفس الدالة اللي المرتجعات بتستخدمها من step13).
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.is_stock_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and is_active)
     and (
       lower(coalesce(auth.jwt() ->> 'email', '')) = 'andro@prosmart.app'
       or coalesce(public.is_owner(), false)
     )
$$;
grant execute on function public.is_stock_manager() to authenticated;

-- stock_manager_id() زي ما هو: إشعارات طلبات الصرف بتفضل تروح لمدير المخزن (andro@prosmart.app).
