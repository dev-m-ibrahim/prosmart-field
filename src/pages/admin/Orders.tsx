import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { FileSpreadsheet, MessageCircle, Pencil, Plus, Search, Share2, Trash2, Users, X } from 'lucide-react';
import { waLink } from '../../lib/phone';
import { useAuth } from '../../auth';
import { supabase } from '../../lib/supabase';
import Photos from '../../components/Photos';
import OrderDetails from '../../components/OrderDetails';
import SurveyView from '../../components/SurveyView';
import { t } from '../../i18n';
import { exportExcel } from '../../lib/export';
import { Badge, KindChip, L, btn, card, fmt, inp, kindLabel, statusLabel, taskLabel } from '../../ui';

interface Tech {
  id: string;
  full_name: string;
  role?: string;
}
interface Share {
  user_id: string;
  note: string | null;
  profiles: { full_name: string } | null;
}
interface Row {
  id: string;
  order_no: number;
  client_name: string;
  client_phone?: string | null;
  location_text: string;
  location_url?: string | null;
  details?: string | null;
  kind?: string;
  parent_order_id?: string | null;
  scheduled_at: string;
  status: string;
  team_leader_id: string | null;
  work_order_tasks: { id: string; title: string; assigned_to: string; bonus: number; status: string; tech_note: string | null }[];
  work_order_techs: {
    tech_id: string;
    arrived_at: string | null;
    acknowledged_at?: string | null;
    departed_at: string | null;
    profiles: { full_name: string } | null;
  }[];
  work_order_shares?: Share[];
}

/** رسالة أوضح لو الدالة/الجدول الجديد لسه ما اتعملش في Supabase (step19) */
const sqlHint = (m: string) =>
  /PGRST202|schema cache|Could not find the function|does not exist/i.test(m)
    ? 'شغّل sql/step19.sql في Supabase مرة واحدة وبعدين جرّب تاني.'
    : m;

const dayStart = (d: string) => new Date(d + 'T00:00:00').getTime();
const dayEnd = (d: string) => new Date(d + 'T23:59:59.999').getTime();

export default function Orders() {
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  const { profile } = useAuth();
  const canManage = !!(profile?.is_owner || profile?.can_manage_orders); // تعديل بيانات الأمر
  const [editing, setEditing] = useState<string | null>(null);
  const [techEdit, setTechEdit] = useState<string | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [needsSql, setNeedsSql] = useState(false); // جدول المشاركة مش موجود (step19 ما اتشغّلش)

  // ───── الفلاتر ─────
  const [showF, setShowF] = useState(false);
  const [q, setQ] = useState('');
  const [fKind, setFKind] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [fTech, setFTech] = useState('');
  const [fFrom, setFFrom] = useState('');
  const [fTo, setFTo] = useState('');
  const activeF = [fKind, fStatus, fTech, fFrom, fTo].filter(Boolean).length;
  const resetF = () => {
    setQ('');
    setFKind('');
    setFStatus('');
    setFTech('');
    setFFrom('');
    setFTo('');
  };

  const remove = async (r: Row) => {
    if (!navigator.onLine) return setErr('الحذف محتاج نت — جرّب لما النت يرجع.');
    if (!window.confirm(`حذف أمر #${r.order_no} (${r.client_name}) نهائيًا بكل مهامه وتقاريره وصوره؟ مفيش رجوع.`)) return;
    setErr('');
    setBusy(true);
    // best effort: remove the files too
    const [{ data: ph }, { data: rep }] = await Promise.all([
      supabase.from('work_order_photos').select('storage_path').eq('work_order_id', r.id),
      supabase.from('site_reports').select('signature_path').eq('work_order_id', r.id).maybeSingle(),
    ]);
    let { error } = await supabase.rpc('delete_work_order', { wo: r.id, p_force: false });
    // الخامات المصروفة لسه مش مسجلة؟ بنسأله تاني بدل ما نرفض على طول
    if (error && error.message.includes('الخامات المصروفة')) {
      if (!window.confirm(`${error.message}\n\nتحذف الأمر برضه؟`)) {
        setBusy(false);
        return;
      }
      ({ error } = await supabase.rpc('delete_work_order', { wo: r.id, p_force: true }));
    }
    setBusy(false);
    if (error) return setErr(sqlHint(error.message));
    const files = [...(ph ?? []).map((p) => p.storage_path as string), rep?.signature_path as string | undefined].filter(Boolean) as string[];
    if (files.length) await supabase.storage.from('work-files').remove(files);
    load();
  };

  const load = useCallback(async () => {
    const base = '*, work_order_tasks(id,title,assigned_to,bonus,status,tech_note), work_order_techs(tech_id,arrived_at,departed_at,acknowledged_at,profiles(full_name))';
    const full = `${base}, work_order_shares(user_id,note,profiles!work_order_shares_user_id_fkey(full_name))`;
    let { data, error } = await supabase.from('work_orders').select(full).order('scheduled_at', { ascending: false });
    if (error) {
      // step19 لسه ما اتشغّلش: بنعرض الأوامر من غير المشاركة بدل ما الشاشة تفضى
      setNeedsSql(true);
      ({ data } = await supabase.from('work_orders').select(base).order('scheduled_at', { ascending: false }));
    } else {
      setNeedsSql(false);
    }
    setRows((data ?? []) as unknown as Row[]);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const review = async (id: string, status: string) => {
    await supabase.from('work_order_tasks').update({ status }).eq('id', id);
    load();
  };

  // الفنيين اللي ظاهرين في الأوامر (للفلتر)
  const techOptions = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach((r) => r.work_order_techs.forEach((t) => m.set(t.tech_id, t.profiles?.full_name || '—')));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  }, [rows]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (fKind && (r.kind || 'install') !== fKind) return false;
      if (fStatus && r.status !== fStatus) return false;
      if (fTech && !r.work_order_techs.some((t) => t.tech_id === fTech)) return false;
      const at = new Date(r.scheduled_at).getTime();
      if (fFrom && at < dayStart(fFrom)) return false;
      if (fTo && at > dayEnd(fTo)) return false;
      if (s) {
        const hay = [r.order_no, r.client_name, r.client_phone, r.location_text, r.details, r.work_order_techs.map((t) => t.profiles?.full_name).join(' ')]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(s)) return false;
      }
      return true;
    });
  }, [rows, q, fKind, fStatus, fTech, fFrom, fTo]);

  const exportXlsx = async () => {
    setBusy(true);
    try {
      await exportExcel(`orders-${new Date().toISOString().slice(0, 10)}`, [
        {
          name: 'أوامر الشغل',
          headers: ['رقم الأمر', 'النوع', 'الحالة', 'العميل', 'التليفون', 'العنوان', 'الميعاد', 'الفنيين', 'التيم ليدر', 'عدد المهام', 'ملاحظات'],
          rows: shown.map((r) => [
            r.order_no,
            kindLabel(r.kind),
            statusLabel[r.status] ?? r.status,
            r.client_name,
            r.client_phone ?? '',
            r.location_text,
            fmt(r.scheduled_at),
            r.work_order_techs.map((t) => t.profiles?.full_name ?? '').join('، '),
            r.work_order_techs.find((t) => t.tech_id === r.team_leader_id)?.profiles?.full_name ?? '',
            r.work_order_tasks.length,
            r.details ?? '',
          ]),
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-bold">أوامر الشغل</h1>
        <div className="flex items-center gap-2">
          <button aria-label={t('فلترة', 'Filter')} onClick={() => setShowF(!showF)}
            className={`relative rounded-xl border px-3 py-2.5 ${activeF || q ? 'border-brand text-brand' : 'border-navy-600'}`}>
            <Search size={16} />
            {activeF > 0 && <span className="absolute -end-1 -top-1 rounded-full bg-brand px-1.5 text-[10px] font-bold text-on-brand">{activeF}</span>}
          </button>
          <button className={btn + ' flex items-center gap-1'} onClick={() => setOpen(!open)}>
            <Plus size={16} />
            أمر جديد
          </button>
        </div>
      </div>

      {needsSql && (
        <p className="mb-3 rounded-lg bg-amber-400/15 px-3 py-2 text-sm text-amber-200">
          {t('المشاركة وتعديل الفنيين محتاجين تشغّل sql/step19.sql في Supabase مرة واحدة.', 'Sharing and technician editing need sql/step19.sql to be run once in Supabase.')}
        </p>
      )}
      {showF && (
        <div className={card + ' mb-4 space-y-2'}>
          <input className={inp} placeholder={t('ابحث برقم الأمر أو اسم العميل أو التليفون أو العنوان', 'Search by order no, client, phone or address')}
            value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <select className={inp} value={fKind} onChange={(e) => setFKind(e.target.value)}>
              <option value="">{t('كل الأنواع', 'All types')}</option>
              <option value="install">{kindLabel('install')}</option>
              <option value="survey">{kindLabel('survey')}</option>
              <option value="maintenance">{kindLabel('maintenance')}</option>
            </select>
            <select className={inp} value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
              <option value="">{t('كل الحالات', 'All statuses')}</option>
              {Object.entries(statusLabel).map(([k, v]) => (<option key={k} value={k}>{v}</option>))}
            </select>
            <select className={inp + ' col-span-2'} value={fTech} onChange={(e) => setFTech(e.target.value)}>
              <option value="">{t('كل الفنيين', 'All technicians')}</option>
              {techOptions.map(([id, name]) => (<option key={id} value={id}>{name}</option>))}
            </select>
            <label className="text-xs text-fg/60">{t('من تاريخ', 'From')}
              <input type="date" className={inp} value={fFrom} onChange={(e) => setFFrom(e.target.value)} />
            </label>
            <label className="text-xs text-fg/60">{t('إلى تاريخ', 'To')}
              <input type="date" className={inp} value={fTo} onChange={(e) => setFTo(e.target.value)} />
            </label>
          </div>
          <div className="flex gap-2">
            <button onClick={resetF} className="flex-1 rounded-xl border border-navy-600 py-2 text-sm">{t('مسح الفلاتر', 'Clear filters')}</button>
            <button disabled={busy} onClick={exportXlsx} className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-brand py-2 text-sm text-brand disabled:opacity-50">
              <FileSpreadsheet size={15} /> {t('تصدير النتيجة (Excel)', 'Export result (Excel)')}
            </button>
          </div>
          <p className="text-xs text-fg/50">{t('ظاهر', 'Showing')} {shown.length} {t('من', 'of')} {rows.length}</p>
        </div>
      )}

      {err && <p className="mb-3 rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      {open && (
        <NewOrder
          onDone={() => {
            setOpen(false);
            load();
          }}
        />
      )}
      <div className="space-y-3">
        {shown.map((r) => (
          <div key={r.id} className={card}>
            <div className="flex justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <b>
                  #{r.order_no} · {r.client_name}
                </b>
                <KindChip k={r.kind} />
              </div>
              <Badge s={r.status} />
            </div>
            {r.parent_order_id && (
              <div className="mt-1 text-xs text-rose-200">
                {t('صيانة لأمر', 'Maintenance for order')} #{rows.find((x) => x.id === r.parent_order_id)?.order_no ?? '—'}
              </div>
            )}
            {r.client_phone && profile?.can_whatsapp !== false && (
              <button
                onClick={() => window.open(waLink(r.client_phone!, `أهلاً أستاذ/ة ${r.client_name} 👋\nمعاك ${profile?.full_name || 'الإدارة'} من شركة PROSMART.\nبنأكد معاد أمر الشغل #${r.order_no} يوم ${fmt(r.scheduled_at)}.\nيرجى تأكيد الميعاد، شكراً لحضرتك 🙏`), '_blank')}
                className="mt-2 flex items-center gap-1 rounded-lg border border-green-500/50 px-2.5 py-1 text-xs text-green-200"
              >
                <MessageCircle size={13} /> تأكيد الميعاد (واتساب)
              </button>
            )}
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              {canManage && (
                <button onClick={() => setEditing(editing === r.id ? null : r.id)} className="flex items-center gap-1 rounded-lg border border-navy-600 px-2.5 py-1">
                  <Pencil size={13} /> تعديل
                </button>
              )}
              <button onClick={() => { setTechEdit(techEdit === r.id ? null : r.id); setSharing(null); }}
                className="flex items-center gap-1 rounded-lg border border-navy-600 px-2.5 py-1">
                <Users size={13} /> الفنيين
              </button>
              <button onClick={() => { setSharing(sharing === r.id ? null : r.id); setTechEdit(null); }}
                className="flex items-center gap-1 rounded-lg border border-navy-600 px-2.5 py-1">
                <Share2 size={13} /> مشاركة
              </button>
              <button disabled={busy} onClick={() => remove(r)} className="flex items-center gap-1 rounded-lg border border-red-300/50 px-2.5 py-1 text-red-200 disabled:opacity-50">
                <Trash2 size={13} /> حذف
              </button>
            </div>
            {editing === r.id && (
              <EditOrder
                row={r}
                onDone={() => {
                  setEditing(null);
                  load();
                }}
              />
            )}
            {techEdit === r.id && (
              <TechEditor
                row={r}
                onClose={() => setTechEdit(null)}
                onDone={() => {
                  setTechEdit(null);
                  load();
                }}
              />
            )}
            {sharing === r.id && (
              <ShareDialog
                row={r}
                onClose={() => setSharing(null)}
                onDone={() => {
                  setSharing(null);
                  load();
                }}
              />
            )}
            <div className="mt-1 text-sm text-fg/60">{r.location_text}</div>
            <div className="text-sm text-fg/60">{fmt(r.scheduled_at)}</div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
              {r.work_order_techs.map((t) => (
                <span key={t.tech_id} className="rounded-lg bg-navy-700 px-2 py-1">
                  {t.tech_id === r.team_leader_id ? '⭐ ' : ''}
                  {t.profiles?.full_name}
                  {t.departed_at ? ' ✓ انصرف' : t.arrived_at ? ' ✓ وصل' : t.acknowledged_at ? ' ✓ استلم' : ''}
                </span>
              ))}
            </div>
            {!!r.work_order_shares?.length && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-amber-200">
                <Share2 size={12} /> {t('متشارك مع', 'Shared with')}:
                {r.work_order_shares.map((s) => (
                  <span key={s.user_id} className="rounded-lg bg-amber-400/15 px-2 py-0.5">{s.profiles?.full_name ?? '—'}</span>
                ))}
              </div>
            )}
            {r.work_order_tasks.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {r.work_order_tasks.map((t) => {
                  const who = r.work_order_techs.find((x) => x.tech_id === t.assigned_to)?.profiles?.full_name;
                  return (
                    <div key={t.id} className="rounded-xl bg-navy-800 p-2 text-sm">
                      <div className="flex justify-between gap-2">
                        <span>{t.title} · {who} · {t.bonus} ج</span>
                        <span className="whitespace-nowrap text-xs text-brand">{taskLabel[t.status]}</span>
                      </div>
                      {t.tech_note && <p className="text-xs text-fg/60">{t.tech_note}</p>}
                      {t.status === 'done' && (
                        <div className="mt-1 flex gap-2">
                          <button onClick={() => review(t.id, 'approved')} className="rounded-lg bg-brand px-3 py-1 text-xs font-bold text-on-brand">موافقة</button>
                          <button onClick={() => review(t.id, 'rejected')} className="rounded-lg border border-red-300/50 px-3 py-1 text-xs text-red-200">رفض</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <div className="mt-3">
              <Photos orderId={r.id} />
            </div>
            {r.kind === 'survey' ? <SurveyView order={r} /> : <OrderDetails order={r} />}
          </div>
        ))}
        {!rows.length && <p className="text-fg/50">مفيش أوامر لسه.</p>}
        {!!rows.length && !shown.length && <p className="text-fg/50">مفيش أوامر مطابقة للفلتر ده.</p>}
      </div>
    </div>
  );
}

interface Prev { id: string; order_no: number; client_name: string; client_phone: string | null; location_text: string; location_url: string | null }

function NewOrder({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<'install' | 'survey' | 'maintenance'>('install');
  const [parent, setParent] = useState('');
  const [prev, setPrev] = useState<Prev[]>([]);
  const [techs, setTechs] = useState<Tech[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [leader, setLeader] = useState('');
  const [tasks, setTasks] = useState<{ title: string; assigned_to: string; bonus: number }[]>([]);
  const upd = (i: number, k: string, v: string | number) =>
    setTasks(tasks.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const [f, setF] = useState({
    client_name: '',
    client_phone: '',
    location_text: '',
    location_url: '',
    scheduled_at: '',
    details: '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase
      .from('profiles')
      .select('id,full_name,role')
      .in('role', ['technician', 'admin']) // الإداري يتسند له أمر زي الفني
      .eq('is_active', true)
      .then(({ data }) => setTechs((data ?? []) as Tech[]));
  }, []);

  useEffect(() => {
    if (kind !== 'maintenance' || prev.length) return;
    supabase
      .from('work_orders')
      .select('id,order_no,client_name,client_phone,location_text,location_url')
      .order('scheduled_at', { ascending: false })
      .limit(150)
      .then(({ data }) => setPrev((data ?? []) as Prev[]));
  }, [kind, prev.length]);

  const pickParent = (id: string) => {
    setParent(id);
    const p = prev.find((x) => x.id === id);
    if (p)
      setF((x) => ({
        ...x,
        client_name: p.client_name,
        client_phone: p.client_phone ?? '',
        location_text: p.location_text,
        location_url: p.location_url ?? '',
        details: x.details || `${t('صيانة لأمر سابق', 'Maintenance for previous order')} #${p.order_no}`,
      }));
  };

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const toggle = (id: string) =>
    setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!sel.length) return setErr('اختار فني واحد على الأقل');
    if (!leader || !sel.includes(leader)) return setErr('اختار التيم ليدر من الفنيين المختارين');
    setBusy(true);
    setErr('');
    const { data, error } = await supabase
      .from('work_orders')
      .insert({
        ...f,
        kind,
        parent_order_id: kind === 'maintenance' && parent ? parent : null,
        location_url: f.location_url || null,
        details: f.details || null,
        scheduled_at: new Date(f.scheduled_at).toISOString(),
        team_leader_id: leader,
      })
      .select('id')
      .single();
    if (error || !data) {
      setErr(error?.message ?? 'حصل خطأ');
      setBusy(false);
      return;
    }
    const { error: e2 } = await supabase
      .from('work_order_techs')
      .insert(sel.map((t) => ({ work_order_id: data.id, tech_id: t })));
    const tk = tasks.filter((t) => t.title.trim() && sel.includes(t.assigned_to));
    if (!e2 && tk.length) {
      const { error: e3 } = await supabase
        .from('work_order_tasks')
        .insert(tk.map((t) => ({ ...t, work_order_id: data.id })));
      if (e3) {
        setBusy(false);
        return setErr(e3.message);
      }
    }
    setBusy(false);
    if (e2) return setErr(e2.message);
    onDone();
  };

  return (
    <form onSubmit={submit} className={card + ' mb-4 space-y-3'}>
      <div className="grid grid-cols-3 gap-2">
        {(['install', 'survey', 'maintenance'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)}
            className={`rounded-xl border py-2 text-sm font-bold ${kind === k ? 'border-brand bg-brand/15 text-brand' : 'border-navy-600'}`}>
            {kindLabel(k)}
          </button>
        ))}
      </div>
      {kind === 'maintenance' && (
        <L t={t('ربط بأمر سابق (اختياري)', 'Link to a previous order (optional)')}>
          <select className={inp} value={parent} onChange={(e) => pickParent(e.target.value)}>
            <option value="">{t('— صيانة جديدة من غير ربط —', '— New maintenance, no link —')}</option>
            {prev.map((p) => (<option key={p.id} value={p.id}>#{p.order_no} · {p.client_name}</option>))}
          </select>
        </L>
      )}
      <L t="اسم العميل">
        <input required className={inp} value={f.client_name} onChange={set('client_name')} />
      </L>
      <L t="رقم العميل">
        <input required type="tel" dir="ltr" className={inp} value={f.client_phone} onChange={set('client_phone')} />
      </L>
      <L t="العنوان">
        <input required className={inp} value={f.location_text} onChange={set('location_text')} />
      </L>
      <L t="رابط اللوكيشن (جوجل ماب)">
        <input dir="ltr" className={inp} value={f.location_url} onChange={set('location_url')} />
      </L>
      <L t="الميعاد والساعة">
        <input required type="datetime-local" className={inp} value={f.scheduled_at} onChange={set('scheduled_at')} />
      </L>
      <L t="تفاصيل الشغلانة">
        <textarea rows={3} className={inp} value={f.details} onChange={set('details')} />
      </L>
      <div className="space-y-1">
        <span className="text-sm text-fg/70">الفنيين</span>
        {techs.map((t) => (
          <div key={t.id} className="flex items-center justify-between rounded-xl bg-navy-800 px-3 py-2">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={sel.includes(t.id)} onChange={() => toggle(t.id)} />
              {t.full_name || 'بدون اسم'}{t.role === 'admin' ? ' (إداري)' : ''}
            </label>
            {sel.includes(t.id) && (
              <label className="flex items-center gap-1 text-xs text-brand">
                <input type="radio" name="leader" checked={leader === t.id} onChange={() => setLeader(t.id)} />
                تيم ليدر
              </label>
            )}
          </div>
        ))}
        {!techs.length && <p className="text-sm text-fg/50">مفيش فنيين مسجلين لسه.</p>}
      </div>
      <div className="space-y-2">
        <span className="text-sm text-fg/70">المهام (مهمة وبونص لكل فني)</span>
        {tasks.map((t, i) => (
          <div key={i} className="grid grid-cols-6 gap-2 rounded-xl bg-navy-800 p-2">
            <input placeholder="المهمة (سمارت، كاميرات...)" className={inp + ' col-span-6'} value={t.title} onChange={(e) => upd(i, 'title', e.target.value)} />
            <select className={inp + ' col-span-3'} value={t.assigned_to} onChange={(e) => upd(i, 'assigned_to', e.target.value)}>
              <option value="">لمين؟</option>
              {techs.filter((x) => sel.includes(x.id)).map((x) => (
                <option key={x.id} value={x.id}>{x.full_name}</option>
              ))}
            </select>
            <input type="number" min={0} placeholder="البونص" className={inp + ' col-span-2'} value={t.bonus} onChange={(e) => upd(i, 'bonus', Number(e.target.value))} />
            <button type="button" onClick={() => setTasks(tasks.filter((_, j) => j !== i))} className="text-sm text-red-300">حذف</button>
          </div>
        ))}
        <button type="button" onClick={() => setTasks([...tasks, { title: '', assigned_to: '', bonus: 0 }])} className="text-sm text-brand">+ مهمة</button>
      </div>
      {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      <button disabled={busy} className={btn + ' w-full'}>
        {busy ? 'جاري الإرسال...' : 'إرسال أمر الشغل'}
      </button>
    </form>
  );
}

function EditOrder({ row, onDone }: { row: Row; onDone: () => void }) {
  const local = (iso: string) => {
    const d = new Date(iso);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  };
  const [f, setF] = useState({
    client_name: row.client_name ?? '',
    client_phone: row.client_phone ?? '',
    location_text: row.location_text ?? '',
    location_url: row.location_url ?? '',
    scheduled_at: local(row.scheduled_at),
    details: row.details ?? '',
    team_leader_id: row.team_leader_id ?? '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const { error } = await supabase
      .from('work_orders')
      .update({
        client_name: f.client_name,
        client_phone: f.client_phone,
        location_text: f.location_text,
        location_url: f.location_url || null,
        details: f.details || null,
        scheduled_at: new Date(f.scheduled_at).toISOString(),
        team_leader_id: f.team_leader_id || null,
      })
      .eq('id', row.id);
    setBusy(false);
    if (error) return setErr(error.message);
    onDone();
  };

  return (
    <form onSubmit={save} className="mt-3 space-y-2 rounded-xl bg-navy-800 p-3">
      <L t="اسم العميل"><input required className={inp} value={f.client_name} onChange={set('client_name')} /></L>
      <L t="رقم العميل"><input required type="tel" dir="ltr" className={inp} value={f.client_phone} onChange={set('client_phone')} /></L>
      <L t="العنوان"><input required className={inp} value={f.location_text} onChange={set('location_text')} /></L>
      <L t="رابط اللوكيشن"><input dir="ltr" className={inp} value={f.location_url} onChange={set('location_url')} /></L>
      <L t="الميعاد"><input required type="datetime-local" className={inp} value={f.scheduled_at} onChange={set('scheduled_at')} /></L>
      <L t="التفاصيل"><textarea rows={3} className={inp} value={f.details} onChange={set('details')} /></L>
      <L t="التيم ليدر">
        <select className={inp} value={f.team_leader_id} onChange={set('team_leader_id')}>
          {row.work_order_techs.map((t) => (<option key={t.tech_id} value={t.tech_id}>{t.profiles?.full_name}</option>))}
        </select>
      </L>
      {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      <button disabled={busy} className={btn + ' w-full'}>{busy ? 'جاري الحفظ...' : 'حفظ التعديل'}</button>
    </form>
  );
}

/** تعديل فنيين الأمر بعد إنشائه: إضافة / شيل / تيم ليدر / نقل مهمة لفني تاني. */
function TechEditor({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const [techs, setTechs] = useState<Tech[]>([]);
  const [sel, setSel] = useState<string[]>(row.work_order_techs.map((t) => t.tech_id));
  const [leader, setLeader] = useState(row.team_leader_id ?? '');
  const [tasks, setTasks] = useState(row.work_order_tasks.map((t) => ({ id: t.id, title: t.title, assigned_to: t.assigned_to, bonus: t.bonus })));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase
      .from('profiles')
      .select('id,full_name,role')
      .in('role', ['technician', 'admin'])
      .eq('is_active', true)
      .then(({ data }) => setTechs((data ?? []) as Tech[]));
  }, []);

  const toggle = (id: string) =>
    setSel((s) => {
      const next = s.includes(id) ? s.filter((x) => x !== id) : [...s, id];
      if (leader === id && !next.includes(id)) setLeader('');
      return next;
    });

  // اسم الفني من الأمر الأصلي (لو الفني بقى موقوف ومش في القائمة)
  const nameOf = (id: string) => techs.find((t) => t.id === id)?.full_name || row.work_order_techs.find((t) => t.tech_id === id)?.profiles?.full_name || '—';
  const orphanTasks = tasks.filter((t) => !sel.includes(t.assigned_to));

  const save = async () => {
    setErr('');
    if (!navigator.onLine) return setErr('الحفظ محتاج نت — جرّب لما النت يرجع.');
    if (!sel.length) return setErr('لازم فني واحد على الأقل على الأمر');
    if (!leader || !sel.includes(leader)) return setErr('اختار التيم ليدر من الفنيين المختارين');
    if (orphanTasks.length) return setErr('في مهام مسندة لفني شلته — انقلها لفني تاني الأول');
    const removed = row.work_order_techs.filter((t) => !sel.includes(t.tech_id));
    if (removed.some((t) => t.arrived_at || t.departed_at) && !window.confirm('في فني اتشال وكان مسجل وصول/انصراف على الأمر — التسجيل ده هيتشال. تحفظ؟')) return;
    setBusy(true);
    const { error } = await supabase.rpc('set_order_techs', {
      p_wo: row.id,
      p_techs: sel,
      p_leader: leader,
      p_tasks: tasks.map((t) => ({ id: t.id, assigned_to: t.assigned_to, bonus: t.bonus })),
    });
    setBusy(false);
    if (error) return setErr(sqlHint(error.message));
    onDone();
  };

  return (
    <div className="mt-3 space-y-2 rounded-xl bg-navy-800 p-3">
      <div className="flex items-center justify-between">
        <b className="text-sm">فنيين الأمر #{row.order_no}</b>
        <button onClick={onClose} className="text-fg/60"><X size={16} /></button>
      </div>
      <p className="text-xs text-fg/60">شيل أو ضيف فنيين، وحدد التيم ليدر. الفني الجديد بيوصله تنبيه فورًا.</p>
      {techs.map((t) => (
        <div key={t.id} className="flex items-center justify-between rounded-xl bg-navy-900 px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={sel.includes(t.id)} onChange={() => toggle(t.id)} />
            {t.full_name || 'بدون اسم'}{t.role === 'admin' ? ' (إداري)' : ''}
          </label>
          {sel.includes(t.id) && (
            <label className="flex items-center gap-1 text-xs text-brand">
              <input type="radio" name={`leader-${row.id}`} checked={leader === t.id} onChange={() => setLeader(t.id)} />
              تيم ليدر
            </label>
          )}
        </div>
      ))}
      {!techs.length && <p className="text-sm text-fg/50">مفيش فنيين مسجلين لسه.</p>}

      {tasks.length > 0 && (
        <div className="space-y-1.5 border-t border-navy-700 pt-2">
          <span className="text-sm text-fg/70">المهام</span>
          {tasks.map((t, i) => (
            <div key={t.id} className="rounded-xl bg-navy-900 p-2 text-sm">
              <div className="mb-1">{t.title} · {t.bonus} ج</div>
              <select
                className={inp}
                value={sel.includes(t.assigned_to) ? t.assigned_to : ''}
                onChange={(e) => setTasks(tasks.map((x, j) => (j === i ? { ...x, assigned_to: e.target.value } : x)))}
              >
                <option value="">لمين؟</option>
                {sel.map((id) => (<option key={id} value={id}>{nameOf(id)}</option>))}
              </select>
              {!sel.includes(t.assigned_to) && (
                <p className="mt-1 text-xs text-red-200">المهمة دي كانت لـ {nameOf(t.assigned_to)} — اختار فني تاني.</p>
              )}
            </div>
          ))}
        </div>
      )}

      {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      <button disabled={busy} onClick={save} className={btn + ' w-full'}>{busy ? 'جاري الحفظ...' : 'حفظ الفنيين'}</button>
    </div>
  );
}

/** مشاركة الأمر مع أي مستخدم في التطبيق (بيوصله تنبيه، وبيشوف الأمر في قايمته). */
function ShareDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const { profile } = useAuth();
  const [people, setPeople] = useState<Tech[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase
      .from('profiles')
      .select('id,full_name,role')
      .eq('is_active', true)
      .order('full_name')
      .then(({ data }) => setPeople((data ?? []) as Tech[]));
  }, []);

  const shared = new Map((row.work_order_shares ?? []).map((s) => [s.user_id, s.profiles?.full_name ?? '—']));
  const list = people.filter((p) => p.id !== profile?.id && (!q.trim() || (p.full_name || '').includes(q.trim())));

  const share = async () => {
    setErr('');
    setMsg('');
    if (!navigator.onLine) return setErr('المشاركة محتاجة نت — جرّب لما النت يرجع.');
    if (!sel.length) return setErr('اختار شخص واحد على الأقل');
    setBusy(true);
    const { data, error } = await supabase.rpc('share_work_order', { p_wo: row.id, p_users: sel, p_note: note || null });
    setBusy(false);
    if (error) return setErr(sqlHint(error.message));
    setMsg(`تمت المشاركة مع ${Number(data ?? sel.length)} ✓`);
    setSel([]);
    setNote('');
    onDone();
  };

  const unshare = async (userId: string) => {
    setErr('');
    setBusy(true);
    const { error } = await supabase.rpc('unshare_work_order', { p_wo: row.id, p_user: userId });
    setBusy(false);
    if (error) return setErr(sqlHint(error.message));
    onDone();
  };

  return (
    <div className="mt-3 space-y-2 rounded-xl bg-navy-800 p-3">
      <div className="flex items-center justify-between">
        <b className="text-sm">مشاركة أمر #{row.order_no}</b>
        <button onClick={onClose} className="text-fg/60"><X size={16} /></button>
      </div>
      <p className="text-xs text-fg/60">أي حد في التطبيق تقدر تشارك معاه الأمر — هيوصله تنبيه ويشوف الأمر للعرض بس.</p>

      {shared.size > 0 && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {[...shared.entries()].map(([id, name]) => (
            <span key={id} className="flex items-center gap-1 rounded-lg bg-amber-400/15 px-2 py-1 text-amber-200">
              {name}
              <button disabled={busy} onClick={() => unshare(id)} aria-label="إلغاء المشاركة"><X size={12} /></button>
            </span>
          ))}
        </div>
      )}

      <input className={inp} placeholder={t('دوّر على اسم المستخدم', 'Search a user')} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-64 space-y-1 overflow-auto">
        {list.map((p) => {
          const already = shared.has(p.id);
          return (
            <label key={p.id} className={'flex items-center gap-2 rounded-lg px-3 py-2 text-sm ' + (already ? 'bg-navy-900/50 text-fg/50' : 'bg-navy-900')}>
              <input type="checkbox" disabled={already} checked={sel.includes(p.id)}
                onChange={() => setSel(sel.includes(p.id) ? sel.filter((x) => x !== p.id) : [...sel, p.id])} />
              {p.full_name || 'بدون اسم'}
              {already && <span className="text-xs">(متشارك)</span>}
            </label>
          );
        })}
        {!list.length && <p className="text-sm text-fg/50">مفيش نتايج.</p>}
      </div>
      <input className={inp} placeholder={t('ملاحظة للمستلم (اختياري)', 'Note for the recipient (optional)')} value={note} onChange={(e) => setNote(e.target.value)} />
      {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      {msg && <p className="text-sm text-brand">{msg}</p>}
      <button disabled={busy} onClick={share} className={btn + ' w-full'}>{busy ? 'جاري المشاركة...' : 'مشاركة الأمر'}</button>
    </div>
  );
}
