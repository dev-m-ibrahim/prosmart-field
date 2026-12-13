import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../auth';
import { t } from '../../i18n';
import { btn, inp } from '../../ui';
import { sqlHint, type Row, type Tech } from './types';

/** مشاركة الأمر مع أي مستخدم في التطبيق (بيوصله تنبيه، وبيشوف الأمر للعرض). */
export default function ShareDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const { profile } = useAuth();
  const [people, setPeople] = useState<Tech[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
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
    if (!navigator.onLine) return setErr('المشاركة محتاجة نت — جرّب لما النت يرجع.');
    if (!sel.length) return setErr('اختار شخص واحد على الأقل');
    setBusy(true);
    const { error } = await supabase.rpc('share_work_order', { p_wo: row.id, p_users: sel, p_note: note || null });
    setBusy(false);
    if (error) return setErr(sqlHint(error.message));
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
      <button disabled={busy} onClick={share} className={btn + ' w-full'}>{busy ? 'جاري المشاركة...' : 'مشاركة الأمر'}</button>
    </div>
  );
}
