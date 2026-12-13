import { useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import { L, btn, inp } from '../../ui';
import type { Row } from './types';

/** تعديل بيانات الأمر (العميل/العنوان/الميعاد/التفاصيل/التيم ليدر). */
export default function OrderEdit({ row, onDone }: { row: Row; onDone: () => void }) {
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
