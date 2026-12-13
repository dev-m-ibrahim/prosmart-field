import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { btn, inp } from '../../ui';
import { sqlHint, type Row, type Tech } from './types';

/** تعديل فنيين الأمر بعد إنشائه: إضافة / شيل / تيم ليدر / نقل مهمة لفني تاني. */
export default function TechEditor({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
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
  const nameOf = (id: string) =>
    techs.find((t) => t.id === id)?.full_name || row.work_order_techs.find((t) => t.tech_id === id)?.profiles?.full_name || '—';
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
