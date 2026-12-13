import { useState } from 'react';
import { Archive, ArchiveRestore, FilePlus2, MessageCircle, Pencil, Share2, Trash2, Users } from 'lucide-react';
import { waLink } from '../../lib/phone';
import { useAuth } from '../../auth';
import { supabase } from '../../lib/supabase';
import { t } from '../../i18n';
import { Badge, KindChip, card, fmt, kindLabel, taskLabel } from '../../ui';
import Photos from '../Photos';
import OrderDetails from '../OrderDetails';
import SurveyView from '../SurveyView';
import OrderEdit from './OrderEdit';
import TechEditor from './TechEditor';
import ShareDialog from './ShareDialog';
import { sqlHint, type Row } from './types';

export interface Ref { order_no: number; kind: string | null }
export interface Kid { id: string; order_no: number; kind: string | null }

/** كارت أمر شغل واحد في لوحة الإدارة. */
export default function OrderCard({ row, refs, kids, onChanged, onNewFromSurvey, busy }: {
  row: Row;
  refs: Map<string, Ref>;
  kids: Kid[];
  onChanged: () => void;
  onNewFromSurvey: (r: Row) => void;
  busy: boolean;
}) {
  const { profile } = useAuth();
  const canManage = !!(profile?.is_owner || profile?.can_manage_orders);
  const [panel, setPanel] = useState<'edit' | 'techs' | 'share' | null>(null);
  const [err, setErr] = useState('');
  const [work, setWork] = useState(false);
  const parent = row.parent_order_id ? refs.get(row.parent_order_id) : undefined;
  const archived = !!row.archived_at;

  const del = async () => {
    if (!navigator.onLine) return setErr('الحذف محتاج نت — جرّب لما النت يرجع.');
    if (!window.confirm(`حذف أمر #${row.order_no} (${row.client_name}) نهائيًا بكل مهامه وتقاريره وصوره؟ مفيش رجوع.`)) return;
    setErr('');
    setWork(true);
    const [{ data: ph }, { data: rep }] = await Promise.all([
      supabase.from('work_order_photos').select('storage_path').eq('work_order_id', row.id),
      supabase.from('site_reports').select('signature_path').eq('work_order_id', row.id).maybeSingle(),
    ]);
    let { error } = await supabase.rpc('delete_work_order', { wo: row.id, p_force: false });
    if (error && error.message.includes('الخامات المصروفة')) {
      if (!window.confirm(`${error.message}\n\nتحذف الأمر برضه؟`)) return setWork(false);
      ({ error } = await supabase.rpc('delete_work_order', { wo: row.id, p_force: true }));
    }
    setWork(false);
    if (error) return setErr(sqlHint(error.message));
    const files = [...(ph ?? []).map((p) => p.storage_path as string), rep?.signature_path as string | undefined].filter(Boolean) as string[];
    if (files.length) await supabase.storage.from('work-files').remove(files);
    onChanged();
  };

  const archive = async () => {
    if (!navigator.onLine) return setErr('الأرشفة محتاجة نت.');
    if (!window.confirm(`أرشفة أمر #${row.order_no} (${row.client_name})؟ هيتشال من القوايم والتذكيرات، والبيانات بتفضل محفوظة وتقدر ترجّعه في أي وقت.`)) return;
    setErr('');
    setWork(true);
    const { error } = await supabase.rpc('archive_work_order', { wo: row.id });
    setWork(false);
    if (error) return setErr(sqlHint(error.message, 'step20'));
    onChanged();
  };

  const restore = async () => {
    setErr('');
    setWork(true);
    const { error } = await supabase.rpc('restore_work_order', { wo: row.id });
    setWork(false);
    if (error) return setErr(sqlHint(error.message, 'step20'));
    onChanged();
  };

  return (
    <div id={`wo-${row.id}`} className={card + (archived ? ' opacity-80' : '')}>
      <div className="flex justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <b>
            #{row.order_no} · {row.client_name}
          </b>
          <KindChip k={row.kind} />
          {archived && <span className="rounded-full bg-navy-700 px-2 py-0.5 text-[11px] text-fg/70">مؤرشف</span>}
        </div>
        <Badge s={row.status} />
      </div>

      {parent && (
        <div className="mt-1 text-xs text-rose-200">
          {row.kind === 'install' ? t('من معاينة', 'From survey') : t('صيانة لأمر', 'Maintenance for order')} #{parent.order_no}
          {parent.kind === 'survey' && (
            <button onClick={() => document.getElementById(`wo-${row.parent_order_id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              className="ms-2 underline">{t('شوفها', 'view')}</button>
          )}
        </div>
      )}
      {kids.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-brand">
          {t('أوامر مرتبطة', 'Linked orders')}:
          {kids.map((k) => (
            <button key={k.id} onClick={() => document.getElementById(`wo-${k.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              className="rounded-lg bg-brand/15 px-2 py-0.5">
              {kindLabel(k.kind)} #{k.order_no}
            </button>
          ))}
        </div>
      )}

      {row.client_phone && profile?.can_whatsapp !== false && !archived && (
        <button
          onClick={() => window.open(waLink(row.client_phone!, `أهلاً أستاذ/ة ${row.client_name} 👋\nمعاك ${profile?.full_name || 'الإدارة'} من شركة PROSMART.\nبنأكد معاد أمر الشغل #${row.order_no} يوم ${fmt(row.scheduled_at)}.\nيرجى تأكيد الميعاد، شكراً لحضرتك 🙏`), '_blank')}
          className="mt-2 flex items-center gap-1 rounded-lg border border-green-500/50 px-2.5 py-1 text-xs text-green-200"
        >
          <MessageCircle size={13} /> تأكيد الميعاد (واتساب)
        </button>
      )}

      <div className="mt-2 flex flex-wrap gap-2 text-xs">
        {canManage && !archived && (
          <button onClick={() => setPanel(panel === 'edit' ? null : 'edit')} className="flex items-center gap-1 rounded-lg border border-navy-600 px-2.5 py-1">
            <Pencil size={13} /> تعديل
          </button>
        )}
        {!archived && (
          <button onClick={() => { setPanel(panel === 'techs' ? null : 'techs'); }} className="flex items-center gap-1 rounded-lg border border-navy-600 px-2.5 py-1">
            <Users size={13} /> الفنيين
          </button>
        )}
        {!archived && (
          <button onClick={() => { setPanel(panel === 'share' ? null : 'share'); }} className="flex items-center gap-1 rounded-lg border border-navy-600 px-2.5 py-1">
            <Share2 size={13} /> مشاركة
          </button>
        )}
        {row.kind === 'survey' && !archived && (
          <button onClick={() => onNewFromSurvey(row)} className="flex items-center gap-1 rounded-lg border border-brand px-2.5 py-1 text-brand">
            <FilePlus2 size={13} /> أمر تركيب من المعاينة
          </button>
        )}
        {archived ? (
          <button disabled={work} onClick={restore} className="flex items-center gap-1 rounded-lg border border-brand/60 px-2.5 py-1 text-brand disabled:opacity-50">
            <ArchiveRestore size={13} /> استرجاع
          </button>
        ) : (
          <button disabled={work} onClick={archive} className="flex items-center gap-1 rounded-lg border border-amber-300/50 px-2.5 py-1 text-amber-200 disabled:opacity-50">
            <Archive size={13} /> أرشفة
          </button>
        )}
        <button disabled={work || busy} onClick={del} className="flex items-center gap-1 rounded-lg border border-red-300/50 px-2.5 py-1 text-red-200 disabled:opacity-50">
          <Trash2 size={13} /> حذف
        </button>
      </div>

      {panel === 'edit' && <OrderEdit row={row} onDone={() => { setPanel(null); onChanged(); }} />}
      {panel === 'techs' && <TechEditor row={row} onClose={() => setPanel(null)} onDone={() => { setPanel(null); onChanged(); }} />}
      {panel === 'share' && <ShareDialog row={row} onClose={() => setPanel(null)} onDone={() => { setPanel(null); onChanged(); }} />}

      <div className="mt-1 text-sm text-fg/60">{row.location_text}</div>
      <div className="text-sm text-fg/60">{fmt(row.scheduled_at)}</div>
      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
        {row.work_order_techs.map((t) => (
          <span key={t.tech_id} className="rounded-lg bg-navy-700 px-2 py-1">
            {t.tech_id === row.team_leader_id ? '⭐ ' : ''}
            {t.profiles?.full_name}
            {t.departed_at ? ' ✓ انصرف' : t.arrived_at ? ' ✓ وصل' : t.acknowledged_at ? ' ✓ استلم' : ''}
          </span>
        ))}
      </div>
      {!!row.work_order_shares?.length && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-amber-200">
          <Share2 size={12} /> {t('متشارك مع', 'Shared with')}:
          {row.work_order_shares.map((s) => (
            <span key={s.user_id} className="rounded-lg bg-amber-400/15 px-2 py-0.5">{s.profiles?.full_name ?? '—'}</span>
          ))}
        </div>
      )}

      {row.work_order_tasks.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {row.work_order_tasks.map((task) => {
            const who = row.work_order_techs.find((x) => x.tech_id === task.assigned_to)?.profiles?.full_name;
            return (
              <div key={task.id} className="rounded-xl bg-navy-800 p-2 text-sm">
                <div className="flex justify-between gap-2">
                  <span>{task.title} · {who} · {task.bonus} ج</span>
                  <span className="whitespace-nowrap text-xs text-brand">{taskLabel[task.status]}</span>
                </div>
                {task.tech_note && <p className="text-xs text-fg/60">{task.tech_note}</p>}
                {task.status === 'done' && (
                  <div className="mt-1 flex gap-2">
                    <button onClick={async () => { await supabase.from('work_order_tasks').update({ status: 'approved' }).eq('id', task.id); onChanged(); }}
                      className="rounded-lg bg-brand px-3 py-1 text-xs font-bold text-on-brand">موافقة</button>
                    <button onClick={async () => { await supabase.from('work_order_tasks').update({ status: 'rejected' }).eq('id', task.id); onChanged(); }}
                      className="rounded-lg border border-red-300/50 px-3 py-1 text-xs text-red-200">رفض</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-3">
        <Photos orderId={row.id} />
      </div>
      {row.kind === 'survey' ? <SurveyView order={row} /> : <OrderDetails order={row} />}
      {err && <p className="mt-2 rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
    </div>
  );
}
