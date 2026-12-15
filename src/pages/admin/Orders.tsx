import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Plus, Search, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { t } from '../../i18n';
import { exportExcel } from '../../lib/export';
import { btn, card, fmt, inp, kindLabel, statusLabel } from '../../ui';
import OrderCard, { type Kid, type Ref } from '../../components/order/OrderCard';
import OrderForm from '../../components/order/OrderForm';
import { sqlHint, type Row } from '../../components/order/types';

const PAGE = 40;
const SEL = '*, work_order_tasks(id,title,assigned_to,bonus,status,tech_note), work_order_techs(tech_id,arrived_at,departed_at,acknowledged_at,profiles(full_name)), work_order_shares(user_id,note,profiles!work_order_shares_user_id_fkey(full_name))';

interface Filters { q: string; kind: string; status: string; tech: string; from: string; to: string }
const emptyF: Filters = { q: '', kind: '', status: '', tech: '', from: '', to: '' };

/** الفلترة بتتم على السيرفر (فقط الأوامر المطلوبة بتتحمّل) — عشان الشاشة تفضل سريعة مهما كترت الأوامر. */
export default function Orders() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [needsSql, setNeedsSql] = useState(false);
  const [showF, setShowF] = useState(false);
  const [f, setF] = useState<Filters>(emptyF);
  const [qDeb, setQDeb] = useState('');
  const [archived, setArchived] = useState(false);
  const [open, setOpen] = useState(false);
  const [newFrom, setNewFrom] = useState<Row | null>(null);
  const [techs, setTechs] = useState<{ id: string; full_name: string }[]>([]);
  const [refs, setRefs] = useState<Map<string, Ref>>(new Map());
  const [kids, setKids] = useState<Map<string, Kid[]>>(new Map());
  const formRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t0 = setTimeout(() => setQDeb(f.q), 400);
    return () => clearTimeout(t0);
  }, [f.q]);

  useEffect(() => {
    supabase.from('profiles').select('id,full_name').in('role', ['technician', 'admin']).eq('is_active', true).order('full_name')
      .then(({ data }) => setTechs((data ?? []) as { id: string; full_name: string }[]));
  }, []);

  const activeF = [f.kind, f.status, f.tech, f.from, f.to].filter(Boolean).length + (qDeb ? 1 : 0);

  /** نفس الفلاتر على السيرفر — بنستخدمها للعرض وللتصدير. */
  const build = useCallback(async (withCount: boolean) => {
    let q = supabase.from('work_orders').select(SEL, withCount ? { count: 'exact' } : undefined);
    q = archived ? q.not('archived_at', 'is', null) : q.is('archived_at', null);
    if (f.kind) q = q.eq('kind', f.kind);
    if (f.status) q = q.eq('status', f.status);
    if (f.from) q = q.gte('scheduled_at', new Date(f.from + 'T00:00:00').toISOString());
    if (f.to) q = q.lte('scheduled_at', new Date(f.to + 'T23:59:59.999').toISOString());
    if (f.tech) {
      const { data: mine } = await supabase.from('work_order_techs').select('work_order_id').eq('tech_id', f.tech).limit(1000);
      const ids = (mine ?? []).map((x) => x.work_order_id as string);
      if (!ids.length) return { rows: [] as Row[], count: 0 };
      q = q.in('id', ids);
    }
    const s = qDeb.trim().replace(/[,()%]/g, ' ');
    if (s) {
      const parts = [`client_name.ilike.%${s}%`, `client_phone.ilike.%${s}%`, `location_text.ilike.%${s}%`];
      if (/^\d+$/.test(s)) parts.push(`order_no.eq.${s}`);
      q = q.or(parts.join(','));
    }
    const { data, count } = await q.order('scheduled_at', { ascending: false });
    return { rows: (data ?? []) as unknown as Row[], count: count ?? null };
  }, [archived, f.kind, f.status, f.tech, f.from, f.to, qDeb]);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    // بنجيب من الأول لحد آخر صفحة عشان "شوف المزيد" تضيف من غير تعقيد
    let q = supabase.from('work_orders').select(SEL, { count: 'exact' });
    q = archived ? q.not('archived_at', 'is', null) : q.is('archived_at', null);
    if (f.kind) q = q.eq('kind', f.kind);
    if (f.status) q = q.eq('status', f.status);
    if (f.from) q = q.gte('scheduled_at', new Date(f.from + 'T00:00:00').toISOString());
    if (f.to) q = q.lte('scheduled_at', new Date(f.to + 'T23:59:59.999').toISOString());
    if (f.tech) {
      const { data: mine } = await supabase.from('work_order_techs').select('work_order_id').eq('tech_id', f.tech).limit(1000);
      const ids = (mine ?? []).map((x) => x.work_order_id as string);
      if (!ids.length) {
        setRows([]);
        setTotal(0);
        setLoading(false);
        return;
      }
      q = q.in('id', ids);
    }
    const s = qDeb.trim().replace(/[,()%]/g, ' ');
    if (s) {
      const parts = [`client_name.ilike.%${s}%`, `client_phone.ilike.%${s}%`, `location_text.ilike.%${s}%`];
      if (/^\d+$/.test(s)) parts.push(`order_no.eq.${s}`);
      q = q.or(parts.join(','));
    }
    const { data, count, error } = await q.order('scheduled_at', { ascending: false }).range(0, page * PAGE - 1);
    if (error) {
      setLoading(false);
      // step19 لسه ما اتشغّلش: بنعرض الأوامر من غير المشاركة بدل ما الشاشة تفضى
      if (/work_order_shares|archived_at|schema cache/i.test(error.message)) {
        setNeedsSql(true);
        const { data: d2 } = await supabase.from('work_orders')
          .select('*, work_order_tasks(id,title,assigned_to,bonus,status,tech_note), work_order_techs(tech_id,arrived_at,departed_at,acknowledged_at,profiles(full_name))')
          .order('scheduled_at', { ascending: false })
          .range(0, page * PAGE - 1);
        setRows((d2 ?? []) as unknown as Row[]);
        setTotal(null);
        return;
      }
      setErr(error.message);
      return;
    }
    setNeedsSql(false);
    const list = (data ?? []) as unknown as Row[];
    setRows(list);
    setTotal(count ?? null);
    setLoading(false);

    // أوامر مرتبطة: الآباء (لو مش في الصفحة) والأبناء
    const inPage = new Set(list.map((r) => r.id));
    const parentIds = [...new Set(list.map((r) => r.parent_order_id).filter(Boolean) as string[])].filter((id) => !inPage.has(id));
    const ids = list.map((r) => r.id);
    const map = new Map<string, Ref>();
    const kidMap = new Map<string, Kid[]>();
    if (ids.length) {
      const { data: ks } = await supabase.from('work_orders')
        .select('id,order_no,kind,parent_order_id')
        .in('parent_order_id', ids);
      (ks ?? []).forEach((k) => {
        const pid = k.parent_order_id as string;
        kidMap.set(pid, [...(kidMap.get(pid) ?? []), { id: k.id as string, order_no: k.order_no as number, kind: (k.kind as string) ?? null }]);
      });
    }
    if (parentIds.length) {
      const { data: ps } = await supabase.from('work_orders').select('id,order_no,kind').in('id', parentIds);
      (ps ?? []).forEach((p) => map.set(p.id as string, { order_no: p.order_no as number, kind: (p.kind as string) ?? null }));
    }
    list.forEach((r) => map.set(r.id, { order_no: r.order_no, kind: r.kind ?? null }));
    setRefs(map);
    setKids(kidMap);
  }, [archived, f.kind, f.status, f.tech, f.from, f.to, qDeb, page]);

  useEffect(() => {
    load();
  }, [load]);

  const reload = () => { setPage(1); load(); };

  const exportXlsx = async () => {
    setBusy(true);
    setErr('');
    try {
      const { rows: all, count } = await build(false);
      if (!all.length) return setErr('مفيش أوامر مطابقة للفلتر ده.');
      await exportExcel(`orders-${new Date().toISOString().slice(0, 10)}`, [
        {
          name: 'أوامر الشغل',
          headers: ['رقم الأمر', 'النوع', 'الحالة', 'العميل', 'التليفون', 'العنوان', 'الميعاد', 'الفنيين', 'التيم ليدر', 'عدد المهام', 'ملاحظات'],
          rows: all.map((r) => [
            r.order_no,
            kindLabel(r.kind),
            statusLabel[r.status] ?? r.status,
            r.client_name,
            r.client_phone ?? '',
            r.location_text,
            fmt(r.scheduled_at),
            r.work_order_techs.map((x) => x.profiles?.full_name ?? '').join('، '),
            r.work_order_techs.find((x) => x.tech_id === r.team_leader_id)?.profiles?.full_name ?? '',
            r.work_order_tasks.length,
            r.details ?? '',
          ]),
        },
      ]);
      if (count && count > all.length) setErr(`تم تصدير أول ${all.length} أمر من ${count} (قلّل الفلتر لو عايز الباقي).`);
    } finally {
      setBusy(false);
    }
  };

  const openNew = (from: Row | null) => {
    setNewFrom(from);
    setOpen(true);
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };

  const more = total != null && rows.length < total;
  const countLabel = useMemo(() => (total == null ? `${rows.length}` : `${rows.length} ${t('من', 'of')} ${total}`), [rows.length, total]);

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-bold">{archived ? 'الأرشيف' : 'أوامر الشغل'}</h1>
        <div className="flex items-center gap-2">
          <button aria-label={t('فلترة', 'Filter')} onClick={() => setShowF(!showF)}
            className={`relative rounded-xl border px-3 py-2.5 ${activeF ? 'border-brand text-brand' : 'border-navy-600'}`}>
            <Search size={16} />
            {activeF > 0 && <span className="absolute -end-1 -top-1 rounded-full bg-brand px-1.5 text-[10px] font-bold text-on-brand">{activeF}</span>}
          </button>
          {!archived && (
            <button className={btn + ' flex items-center gap-1'} onClick={() => (open ? setOpen(false) : openNew(null))}>
              <Plus size={16} />
              أمر جديد
            </button>
          )}
        </div>
      </div>

      <div className="mb-3 flex items-center gap-2 text-xs">
        <button onClick={() => { setArchived(false); setPage(1); }} className={`rounded-lg px-2.5 py-1 ${!archived ? 'bg-brand/15 text-brand' : 'border border-navy-600 text-fg/70'}`}>
          الحالية
        </button>
        <button onClick={() => { setArchived(true); setPage(1); }} className={`rounded-lg px-2.5 py-1 ${archived ? 'bg-brand/15 text-brand' : 'border border-navy-600 text-fg/70'}`}>
          الأرشيف
        </button>
        <span className="text-fg/50">{countLabel}</span>
      </div>

      {needsSql && (
        <p className="mb-3 rounded-lg bg-amber-400/15 px-3 py-2 text-sm text-amber-200">
          {t('المشاركة وتعديل الفنيين محتاجين تشغّل sql/step19.sql في Supabase مرة واحدة.', 'Sharing and technician editing need sql/step19.sql to be run once in Supabase.')}
        </p>
      )}

      {showF && (
        <div className={card + ' mb-4 space-y-2'}>
          <input className={inp} placeholder={t('ابحث برقم الأمر أو اسم العميل أو التليفون أو العنوان', 'Search by order no, client, phone or address')}
            value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <select className={inp} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              <option value="">{t('كل الأنواع', 'All types')}</option>
              <option value="install">{kindLabel('install')}</option>
              <option value="survey">{kindLabel('survey')}</option>
              <option value="maintenance">{kindLabel('maintenance')}</option>
            </select>
            <select className={inp} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">{t('كل الحالات', 'All statuses')}</option>
              {Object.entries(statusLabel).map(([k, v]) => (<option key={k} value={k}>{v}</option>))}
            </select>
            <select className={inp + ' col-span-2'} value={f.tech} onChange={(e) => setF({ ...f, tech: e.target.value })}>
              <option value="">{t('كل الفنيين', 'All technicians')}</option>
              {techs.map((x) => (<option key={x.id} value={x.id}>{x.full_name || '—'}</option>))}
            </select>
            <label className="text-xs text-fg/60">{t('من تاريخ', 'From')}
              <input type="date" className={inp} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
            </label>
            <label className="text-xs text-fg/60">{t('إلى تاريخ', 'To')}
              <input type="date" className={inp} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
            </label>
          </div>
          <div className="flex gap-2">
            <button onClick={() => { setF(emptyF); setPage(1); }} className="flex-1 rounded-xl border border-navy-600 py-2 text-sm">{t('مسح الفلاتر', 'Clear filters')}</button>
            <button disabled={busy} onClick={exportXlsx} className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-brand py-2 text-sm text-brand disabled:opacity-50">
              <FileSpreadsheet size={15} /> {t('تصدير النتيجة (Excel)', 'Export result (Excel)')}
            </button>
          </div>
        </div>
      )}

      {err && (
        <p className="mb-3 flex items-start justify-between gap-2 rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">
          <span>{err}</span>
          <button onClick={() => setErr('')} aria-label="إغلاق"><X size={14} /></button>
        </p>
      )}

      <div ref={formRef}>
        {open && (
          <OrderForm
            initial={newFrom ? { parent: newFrom } : undefined}
            onDone={() => { setOpen(false); setNewFrom(null); reload(); }}
          />
        )}
      </div>

      <div className="space-y-3">
        {rows.map((r) => (
          <OrderCard
            key={r.id}
            row={r}
            refs={refs}
            kids={kids.get(r.id) ?? []}
            busy={busy}
            onChanged={load}
            onNewFromSurvey={(survey) => openNew(survey)}
          />
        ))}
        {loading && <p className="text-fg/50">جاري التحميل...</p>}
        {!loading && !rows.length && <p className="text-fg/50">{archived ? 'مفيش أوامر في الأرشيف.' : 'مفيش أوامر لسه.'}</p>}
        {more && (
          <button onClick={() => setPage(page + 1)} className="w-full rounded-xl border border-navy-600 py-2.5 text-sm">
            {t('شوف المزيد', 'Load more')} ({rows.length}/{total})
          </button>
        )}
      </div>
    </div>
  );
}
