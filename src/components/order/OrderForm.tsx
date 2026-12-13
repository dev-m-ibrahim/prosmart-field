import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import { t } from '../../i18n';
import { L, btn, card, inp, kindLabel } from '../../ui';
import { SECTIONS, normSurvey, roomWord, secLabel, totals, type SurveyData } from '../../lib/survey';
import type { Row, Tech } from './types';

interface Prev { id: string; order_no: number; client_name: string; client_phone: string | null; location_text: string; location_url: string | null; details: string | null }

/** ملخص مختصر للمعاينة يتكتب في تفاصيل أمر التركيب. */
const brief = (d: SurveyData) =>
  SECTIONS.filter((s) => d[s].length)
    .map((s) => `${secLabel(s)}: ${totals(d[s]).reduce((n, x) => n + Number(x.qty), 0)} (${d[s].length} ${roomWord(s)})`)
    .join(' · ');

export default function OrderForm({ onDone, initial }: { onDone: () => void; initial?: { parent: Row } }) {
  const [kind, setKind] = useState<'install' | 'survey' | 'maintenance'>(initial ? 'install' : 'install');
  const [parent, setParent] = useState(initial?.parent.id ?? '');
  const [prev, setPrev] = useState<Prev[]>([]);
  const [techs, setTechs] = useState<Tech[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [leader, setLeader] = useState('');
  const [tasks, setTasks] = useState<{ title: string; assigned_to: string; bonus: number }[]>([]);
  const [survey, setSurvey] = useState<{ customer: string; data: SurveyData } | null>(null);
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

  // قايمة الأوامر اللي ينفع نربط بيها: التركيب ← معاينة، الصيانة ← أي أمر سابق
  useEffect(() => {
    if (kind === 'survey') return;
    let q = supabase
      .from('work_orders')
      .select('id,order_no,client_name,client_phone,location_text,location_url,details')
      .is('archived_at', null)
      .order('scheduled_at', { ascending: false })
      .limit(kind === 'install' ? 100 : 150);
    if (kind === 'install') q = q.eq('kind', 'survey');
    q.then(({ data }) => setPrev((data ?? []) as Prev[]));
  }, [kind]);

  const applyParent = (p: Prev) => {
    setParent(p.id);
    setF((x) => ({
      ...x,
      client_name: p.client_name,
      client_phone: p.client_phone ?? '',
      location_text: p.location_text,
      location_url: p.location_url ?? '',
      details: x.details || p.details || '',
    }));
    // معاينة؟ نجيب اللي فيها ونكتب ملخصه في التفاصيل
    supabase
      .from('site_surveys')
      .select('customer_name,data')
      .eq('work_order_id', p.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return setSurvey(null);
        const d = normSurvey(data.data as Partial<SurveyData>);
        setSurvey({ customer: (data.customer_name as string) ?? '', data: d });
        const b = brief(d);
        setF((x) => {
          const line = `من معاينة #${p.order_no}${b ? `\n${b}` : ''}${d.notes ? `\nملاحظات المعاينة: ${d.notes}` : ''}`;
          if (x.details.includes(`من معاينة #${p.order_no}`)) return x;
          return { ...x, details: [x.details.trim(), line].filter(Boolean).join('\n\n') };
        });
      });
  };

  // فتح الفورم من كارت معاينة: بنملا البيانات فورًا
  useEffect(() => {
    if (!initial) return;
    const p = initial.parent;
    applyParent({
      id: p.id,
      order_no: p.order_no,
      client_name: p.client_name,
      client_phone: p.client_phone ?? null,
      location_text: p.location_text,
      location_url: p.location_url ?? null,
      details: p.details ?? null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        parent_order_id: parent || null,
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
          <button key={k} type="button" onClick={() => { setKind(k); setParent(''); setSurvey(null); }}
            className={`rounded-xl border py-2 text-sm font-bold ${kind === k ? 'border-brand bg-brand/15 text-brand' : 'border-navy-600'}`}>
            {kindLabel(k)}
          </button>
        ))}
      </div>

      {kind !== 'survey' && (
        <L t={kind === 'install' ? 'المعاينة اللي الأمر جاي منها (اختياري)' : 'ربط بأمر سابق (اختياري)'}>
          <select className={inp} value={parent} onChange={(e) => {
            const p = prev.find((x) => x.id === e.target.value);
            if (p) applyParent(p);
            else { setParent(''); setSurvey(null); }
          }}>
            <option value="">
              {kind === 'install' ? '— تركيب جديد من غير معاينة —' : '— صيانة جديدة من غير ربط —'}
            </option>
            {prev.map((p) => (<option key={p.id} value={p.id}>#{p.order_no} · {p.client_name}</option>))}
          </select>
        </L>
      )}

      {kind === 'install' && survey && (
        <div className="space-y-1 rounded-xl bg-navy-800 p-3 text-sm">
          <b className="text-brand">اللي في المعاينة</b>
          {SECTIONS.filter((s) => survey.data[s].length).map((s) => (
            <div key={s} className="text-fg/80">
              <b>{secLabel(s)}</b> · {survey.data[s].length} {roomWord(s)} ·{' '}
              {totals(survey.data[s]).map((x) => `${x.name} ${x.qty}`).join(' · ')}
            </div>
          ))}
          {!SECTIONS.some((s) => survey.data[s].length) && <p className="text-fg/60">المعاينة دي لسه فاضية (مفيش أجهزة مسجلة).</p>}
          <p className="text-xs text-fg/50">البيانات دي اتكتبت في التفاصيل — عدّلها زي ما تحب.</p>
        </div>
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
        <textarea rows={4} className={inp} value={f.details} onChange={set('details')} />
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
