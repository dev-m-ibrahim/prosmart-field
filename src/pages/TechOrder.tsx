import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MapPin, MessageCircle, Phone, LogIn, LogOut, Plus, CheckCheck, Eye, EyeOff } from 'lucide-react';
import { waLink } from '../lib/phone';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth';
import Photos from '../components/Photos';
import FeedbackQR from '../components/FeedbackQR';
import Materials from '../components/Materials';
import SurveyForm from '../components/SurveyForm';
import { t } from '../i18n';
import { Badge, KindChip, L, btn, card, fmt, inp, taskLabel } from '../ui';

interface Order {
  id: string;
  order_no: number;
  client_name: string;
  client_phone: string;
  location_text: string;
  location_url: string | null;
  scheduled_at: string;
  details: string | null;
  status: string;
  kind?: string;
  parent_order_id?: string | null;
}
interface Cred {
  id?: string;
  kind: string;
  label: string;
  ip_address: string;
  username: string;
  password: string;
}
const kinds: Record<string, string> = { camera: 'كاميرا', network: 'شبكة', intercom: 'انتركم', other: 'أخرى' };
const emptyR = {
  work_done: '',
  maint_issue: '',
  modules_count: 0,
  cameras_count: 0,
  intercoms_count: 0,
  cable_length_m: 0,
  needs_followup: false,
  followup_notes: '',
};

export default function TechOrder() {
  const { id } = useParams();
  const { session, profile } = useAuth();
  const uid = session!.user.id;
  const [o, setO] = useState<Order | null>(null);
  const [me, setMe] = useState<{ arrived_at: string | null; departed_at: string | null; acknowledged_at: string | null } | null>(null);
  const [r, setR] = useState(emptyR);
  const [creds, setCreds] = useState<Cred[]>([]);
  const [msg, setMsg] = useState('');
  const [matLeft, setMatLeft] = useState(0); // خامات لسه على ذمة الفني (مش مركّبة ولا مرتجعة)
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false); // اتقرأ الأمر؟ (لو مش مسند لي: للعرض بس)
  const [parentNo, setParentNo] = useState<number | null>(null); // رقم المعاينة/الأمر الأصلي
  const [showPw, setShowPw] = useState<Record<string, boolean>>({}); // إظهار باسورد جهاز واحد بواحد
  const [fbDone, setFbDone] = useState(false); // the customer already sent his opinion + signature from his own phone
  const [tasks, setTasks] = useState<{ id: string; title: string; bonus: number; status: string; tech_note: string | null }[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const surveySave = useRef<(() => Promise<boolean>) | null>(null);
  const regSave = useCallback((fn: () => Promise<boolean>) => { surveySave.current = fn; }, []);

  const load = useCallback(async () => {
    const { data: ord } = await supabase.from('work_orders').select('*').eq('id', id!).single();
    setO(ord as Order);
    if (ord?.parent_order_id) {
      const { data: par } = await supabase.from('work_orders').select('order_no').eq('id', ord.parent_order_id).maybeSingle();
      setParentNo((par?.order_no as number) ?? null);
    } else {
      setParentNo(null);
    }
    const { data: m } = await supabase
      .from('work_order_techs')
      .select('arrived_at,departed_at,acknowledged_at')
      .eq('work_order_id', id!)
      .eq('tech_id', uid)
      .maybeSingle(); // الأمر ممكن يكون متشارك معايا بس (مش مسند) — مفيش صف هنا
    setMe(m);
    const { data: tk } = await supabase
      .from('work_order_tasks')
      .select('id,title,bonus,status,tech_note')
      .eq('work_order_id', id!)
      .eq('assigned_to', uid);
    setTasks(tk ?? []);
    const { data: rep } = await supabase.from('site_reports').select('*').eq('work_order_id', id!).maybeSingle();
    if (rep) {
      setR({
        work_done: rep.work_done ?? '',
        maint_issue: rep.maint_issue ?? '',
        modules_count: rep.modules_count,
        cameras_count: rep.cameras_count,
        intercoms_count: rep.intercoms_count,
        cable_length_m: Number(rep.cable_length_m),
        needs_followup: rep.needs_followup,
        followup_notes: rep.followup_notes ?? '',
      });
      const { data: c } = await supabase.from('report_credentials').select('*').eq('report_id', rep.id);
      setCreds(
        (c ?? []).map((x) => ({
          id: x.id,
          kind: x.kind,
          label: x.label ?? '',
          ip_address: x.ip_address ?? '',
          username: x.username ?? '',
          password: x.password ?? '',
        })),
      );
    }
    setLoaded(true);
  }, [id, uid]);
  useEffect(() => {
    load();
  }, [load]);

  const arrive = async () => {
    setBusy(true);
    const pos = await new Promise<GeolocationPosition | null>((res) =>
      navigator.geolocation
        ? navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 8000 })
        : res(null),
    );
    const { error } = await supabase
      .from('work_order_techs')
      .update({
        arrived_at: new Date().toISOString(),
        arrival_lat: pos?.coords.latitude ?? null,
        arrival_lng: pos?.coords.longitude ?? null,
      })
      .eq('work_order_id', id!)
      .eq('tech_id', uid);
    setBusy(false);
    if (error) setMsg(error.message);
    else load();
  };

  const save = async (): Promise<boolean> => {
    setBusy(true);
    setMsg('');
    const { data, error } = await supabase
      .from('site_reports')
      .upsert({ work_order_id: id!, ...r }, { onConflict: 'work_order_id' })
      .select('id')
      .single();
    if (error || !data) {
      setMsg(error?.message ?? 'حصل خطأ');
      setBusy(false);
      return false;
    }
    const fresh = creds.filter((c) => !c.id && (c.ip_address || c.username || c.password));
    if (fresh.length) {
      const { error: e2 } = await supabase
        .from('report_credentials')
        .insert(fresh.map((c) => ({ kind: c.kind, label: c.label, ip_address: c.ip_address, username: c.username, password: c.password, report_id: data.id })));
      if (e2) {
        setMsg(e2.message);
        setBusy(false);
        return false;
      }
    }
    setBusy(false);
    setMsg('تم الحفظ ✓');
    await load();
    return true;
  };

  const ack = async () => {
    await supabase
      .from('work_order_techs')
      .update({ acknowledged_at: new Date().toISOString() })
      .eq('work_order_id', id!)
      .eq('tech_id', uid);
    load();
  };

  const onTheWay = () => {
    const name = profile?.full_name || 'الفني';
    const text = `أهلاً أستاذ/ة ${o!.client_name} 👋\nمعاك ${name} من شركة PROSMART، أنا في الطريق لحضرتك دلوقتي إن شاء الله لأمر الشغل #${o!.order_no}.\nلو في أي تعديل في الميعاد أو العنوان من فضلك عرّفني.`;
    window.open(waLink(o!.client_phone, text), '_blank');
  };

  const depart = async () => {
    if (matLeft > 0) {
      setMsg(`عليك ${matLeft} من الخامات المصروفة لسه مش متسجّلة. سجّلها (ركّبت / مرتجع لمدير المخزن) واضغط "حفظ الخامات" قبل الانصراف.`);
      return;
    }
    if (!fbDone && !window.confirm('العميل لسه ماسجّلش رأيه وتوقيعه (QR). تنصرف برضه؟')) return;
    if (!(await save())) return;
    const { error } = await supabase
      .from('work_order_techs')
      .update({ departed_at: new Date().toISOString() })
      .eq('work_order_id', id!)
      .eq('tech_id', uid);
    if (!error) await supabase.rpc('finish_order', { wo: id!, followup: r.needs_followup });
    load();
  };

  const departSurvey = async () => {
    if (surveySave.current && !(await surveySave.current())) return;
    const { error } = await supabase
      .from('work_order_techs')
      .update({ departed_at: new Date().toISOString() })
      .eq('work_order_id', id!)
      .eq('tech_id', uid);
    if (!error) await supabase.rpc('finish_order', { wo: id!, followup: false });
    load();
  };

  const doTask = async (tid: string) => {
    const { error } = await supabase.rpc('submit_task', { task: tid, note: notes[tid] ?? '' });
    if (error) setMsg(error.message);
    else load();
  };

  const num = (k: 'modules_count' | 'cameras_count' | 'intercoms_count' | 'cable_length_m') => (
    <input type="number" min={0} step="any" className={inp} value={r[k]} onChange={(e) => setR({ ...r, [k]: Number(e.target.value) })} />
  );
  const setCred = (i: number, k: keyof Cred, v: string) =>
    setCreds(creds.map((c, j) => (j === i ? { ...c, [k]: v } : c)));

  if (!o) return <p className="text-fg/60">جاري التحميل...</p>;

  return (
    <div className="space-y-4">
      <div className={card + ' space-y-2'}>
        <div className="flex justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <b>
              #{o.order_no} · {o.client_name}
            </b>
            <KindChip k={o.kind} />
          </div>
          <Badge s={o.status} />
        </div>
        <div className="text-sm text-fg/70">{fmt(o.scheduled_at)}</div>
        <div className="text-sm text-fg/70">{o.location_text}</div>
        {parentNo != null && (
          <div className="text-xs text-amber-200">
            {o.kind === 'maintenance' ? t('صيانة لأمر', 'Maintenance for order') : t('من معاينة', 'From survey')} #{parentNo}
          </div>
        )}
        {o.details && <p className="whitespace-pre-wrap text-sm">{o.details}</p>}
        <div className="flex gap-2 pt-1">
          <a href={`tel:${o.client_phone}`} className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-navy-600 py-2 text-sm">
            <Phone size={16} /> اتصال بالعميل
          </a>
          <button type="button" onClick={onTheWay} className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-green-500/50 py-2 text-sm text-green-300">
            <MessageCircle size={16} /> في الطريق (واتساب)
          </button>
          {profile?.can_whatsapp !== false && (
            <button type="button" onClick={() => window.open(waLink(o.client_phone, `أهلاً أستاذ/ة ${o.client_name} 👋\nمعاك ${profile?.full_name || 'الفني'} من شركة PROSMART.\nبنأكد معاد أمر الشغل #${o.order_no} يوم ${fmt(o.scheduled_at)}.\nيرجى تأكيد الميعاد، شكراً لحضرتك 🙏`), '_blank')} className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-green-500/50 py-2 text-sm text-green-200">
              <MessageCircle size={16} /> تأكيد الميعاد
            </button>
          )}
          {o.location_url && (
            <a href={o.location_url} target="_blank" rel="noreferrer" className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-navy-600 py-2 text-sm">
              <MapPin size={16} /> الموقع
            </a>
          )}
        </div>
      </div>

      {loaded && !me && (
        <p className="rounded-xl bg-amber-400/15 px-3 py-2 text-sm text-amber-200">
          {t('الأمر ده متشارك معاك للعرض بس — مش مسند لك، فمش هتقدر تسجل وصول أو انصراف.', 'This order is shared with you to view only — it is not assigned to you, so you cannot record arrival or departure.')}
        </p>
      )}
      {me && !me.acknowledged_at && !me.arrived_at && (
        <button onClick={ack} className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-brand py-3 font-bold text-brand">
          <CheckCheck /> استلمت الأمر
        </button>
      )}
      {me?.acknowledged_at && !me.arrived_at && <p className="text-sm text-brand">✓ تم تأكيد الاستلام {fmt(me.acknowledged_at)}</p>}

      {me && !me.arrived_at && (
        <button disabled={busy} onClick={arrive} className={btn + ' flex w-full items-center justify-center gap-2 py-4 text-lg'}>
          <LogIn /> وصلت
        </button>
      )}
      {me?.arrived_at && <p className="text-sm text-brand">وقت الوصول: {fmt(me.arrived_at)}</p>}
      {me?.departed_at && <p className="text-sm text-brand">وقت الانصراف: {fmt(me.departed_at)}</p>}

      {me?.arrived_at && o.kind !== 'survey' && <Materials orderId={id!} onLeft={setMatLeft} />}

      {tasks.length > 0 && (
        <div className={card + ' space-y-2'}>
          <h2 className="font-bold">مهامي</h2>
          {tasks.map((t) => (
            <div key={t.id} className="rounded-xl bg-navy-800 p-3 text-sm">
              <div className="flex justify-between gap-2">
                <b>{t.title} · {t.bonus} ج</b>
                <span className="whitespace-nowrap text-xs text-brand">{taskLabel[t.status]}</span>
              </div>
              {me?.arrived_at && (t.status === 'pending' || t.status === 'rejected') && (
                <div className="mt-2 space-y-2">
                  <textarea rows={2} placeholder="عملت إيه في المهمة دي؟" className={inp} value={notes[t.id] ?? ''} onChange={(e) => setNotes({ ...notes, [t.id]: e.target.value })} />
                  <button onClick={() => doTask(t.id)} className={btn + ' w-full'}>تمت المهمة</button>
                </div>
              )}
              {t.tech_note && t.status !== 'pending' && <p className="mt-1 text-xs text-fg/60">{t.tech_note}</p>}
            </div>
          ))}
        </div>
      )}

      {me?.arrived_at && (
        <div className={card + ' space-y-2'}>
          <h2 className="font-bold">صور الموقع</h2>
          <Photos orderId={o.id} />
        </div>
      )}

      {me?.arrived_at && o.kind === 'survey' && (
        <>
          <SurveyForm orderId={o.id} defaultCustomer={o.client_name} onRegisterSave={regSave}
            meta={{ order_no: o.order_no, client_name: o.client_name, location_text: o.location_text, when: fmt(o.scheduled_at) }} />
          {!me.departed_at && (
            <button onClick={departSurvey} className={btn + ' flex w-full items-center justify-center gap-1'}>
              <LogOut size={16} /> {t('حفظ المعاينة وانصراف', 'Save survey & leave site')}
            </button>
          )}
        </>
      )}

      {me?.arrived_at && o.kind !== 'survey' && (
        <FeedbackQR orderId={o.id} clientName={o.client_name} clientPhone={o.client_phone} orderNo={o.order_no} onStatus={setFbDone} />
      )}

      {me?.arrived_at && o.kind !== 'survey' && (
        <div className={card + ' space-y-3'}>
          <h2 className="font-bold">{o.kind === 'maintenance' ? t('تقرير الصيانة', 'Maintenance report') : 'تقرير الموقع'}</h2>
          {o.kind === 'maintenance' && (
            <L t={t('المشكلة / العطل اللي اتلاقى', 'Problem found')}>
              <textarea rows={2} className={inp} value={r.maint_issue} onChange={(e) => setR({ ...r, maint_issue: e.target.value })} />
            </L>
          )}
          <L t={o.kind === 'maintenance' ? t('اللي حصل في الصيانة (إيه اتعمل)', 'What happened in the maintenance (what was done)') : 'اللي اتعمل في الموقع'}>
            <textarea rows={3} className={inp} value={r.work_done} onChange={(e) => setR({ ...r, work_done: e.target.value })} />
          </L>
          {o.kind !== 'maintenance' && (
            <div className="grid grid-cols-2 gap-3">
              <L t="عدد المديولات">{num('modules_count')}</L>
              <L t="عدد الكاميرات">{num('cameras_count')}</L>
              <L t="عدد الانتركم">{num('intercoms_count')}</L>
              <L t="السلك (متر)">{num('cable_length_m')}</L>
            </div>
          )}

          <div className="space-y-2">
            <span className="text-sm text-fg/70">باسوردات و IP</span>
            {creds.map((c, i) => (
              <div key={c.id ?? i} className="grid grid-cols-2 gap-2 rounded-xl bg-navy-800 p-2">
                <select disabled={!!c.id} className={inp} value={c.kind} onChange={(e) => setCred(i, 'kind', e.target.value)}>
                  {Object.entries(kinds).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
                <input disabled={!!c.id} placeholder="الاسم / المكان" className={inp} value={c.label} onChange={(e) => setCred(i, 'label', e.target.value)} />
                <input disabled={!!c.id} dir="ltr" placeholder="IP" className={inp} value={c.ip_address} onChange={(e) => setCred(i, 'ip_address', e.target.value)} />
                <input disabled={!!c.id} dir="ltr" placeholder="اليوزر" className={inp} value={c.username} onChange={(e) => setCred(i, 'username', e.target.value)} />
                {c.id ? (
                  <div className="col-span-2 flex items-center gap-2">
                    <input disabled dir="ltr" className={inp} value={showPw[c.id] ? c.password : '••••••••'} />
                    <button type="button" aria-label={t('إظهار الباسورد', 'Show password')}
                      onClick={() => setShowPw({ ...showPw, [c.id!]: !showPw[c.id!] })}
                      className="rounded-lg border border-navy-600 p-2 text-fg/70">
                      {showPw[c.id] ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                ) : (
                  <input dir="ltr" placeholder="الباسورد" className={inp + ' col-span-2'} value={c.password} onChange={(e) => setCred(i, 'password', e.target.value)} />
                )}
              </div>
            ))}
            <button type="button" onClick={() => setCreds([...creds, { kind: 'camera', label: '', ip_address: '', username: '', password: '' }])} className="flex items-center gap-1 text-sm text-brand">
              <Plus size={16} /> إضافة
            </button>
          </div>

          <label className="flex items-center gap-2">
            <input type="checkbox" checked={r.needs_followup} onChange={(e) => setR({ ...r, needs_followup: e.target.checked })} />
            لسه في تكملة للسايت
          </label>
          {r.needs_followup && (
            <textarea rows={2} placeholder="إيه المتبقي؟" className={inp} value={r.followup_notes} onChange={(e) => setR({ ...r, followup_notes: e.target.value })} />
          )}
          {msg && <p className="text-sm text-brand">{msg}</p>}
          <div className="flex gap-2">
            <button disabled={busy} onClick={save} className="flex-1 rounded-xl border border-brand py-2.5 font-bold text-brand disabled:opacity-50">
              حفظ
            </button>
            {!me.departed_at && (
              <button disabled={busy} onClick={depart} className={btn + ' flex flex-1 items-center justify-center gap-1'}>
                <LogOut size={16} /> انصراف
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
