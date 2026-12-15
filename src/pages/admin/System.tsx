import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Database, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../auth';
import { btn, card, fmt, fmtBytes, inp } from '../../ui';
import { t } from '../../i18n';

interface Table { name: string; bytes: number; rows: number }
interface Usage {
  at: string;
  db_bytes: number;
  db_limit_bytes: number;
  db_free_bytes: number;
  storage_bytes: number | null;
  storage_limit_bytes: number;
  storage_free_bytes: number | null;
  tables: Table[];
  counts: Record<string, number>;
}

const tableLabel: Record<string, string> = {
  work_orders: 'أوامر الشغل',
  work_order_tasks: 'مهام الأوامر',
  work_order_techs: 'فنيين الأوامر',
  work_order_photos: 'صور الأوامر',
  work_order_shares: 'المشاركات',
  site_reports: 'تقارير المواقع',
  site_surveys: 'المعاينات',
  report_credentials: 'باسوردات الأجهزة',
  client_feedback: 'آراء العملاء',
  stock_movements: 'حركات المخزون',
  stock_items: 'السيريالات',
  stock_returns: 'المرتجعات',
  stock_issue_requests: 'طلبات الصرف',
  order_stock_usage: 'خامات الأوامر',
  products: 'الأصناف',
  categories: 'الفئات',
  profiles: 'المستخدمين',
  notifications: 'التنبيهات',
  notification_recipients: 'مستلمي التنبيهات',
  audit_log: 'سجل العمليات',
  reminder_log: 'سجل التذكيرات',
  trips: 'المشاوير',
  device_tokens: 'أجهزة الإشعارات',
};

interface Orphans { count: number; bytes: number; files: { name: string; bytes: number; created_at: string }[] }

const countLabel: Record<string, string> = {
  work_orders: 'أوامر شغل',
  surveys: 'معاينات',
  photos: 'صور',
  users: 'مستخدمين',
  feedback: 'آراء عملاء',
  shares: 'مشاركات',
};

function Meter({ icon, title, used, limit, free, note }: {
  icon: ReactNode; title: string; used: number; limit: number; free: number; note?: string;
}) {
  const pct = limit > 0 ? (used / limit) * 100 : 0;
  const tone = pct >= 90 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-400' : 'bg-brand';
  return (
    <div className={card + ' space-y-2'}>
      <div className="flex items-center gap-2 font-bold"><span className="text-brand">{icon}</span>{title}</div>
      <div className="flex items-end justify-between">
        <div className="text-2xl font-bold">{fmtBytes(used)}</div>
        <div className="text-xs text-fg/60">{t('من', 'of')} {fmtBytes(limit)}</div>
      </div>
      <div className="h-3 w-full overflow-hidden rounded-full bg-navy-700">
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(pct > 0 ? 1.5 : 0, Math.min(100, pct))}%` }} />
      </div>
      <div className="flex justify-between text-xs">
        <span className={pct >= 90 ? 'text-red-200' : pct >= 70 ? 'text-amber-200' : 'text-brand'}>
          {t('مستخدم', 'Used')} {pct.toFixed(1)}%
        </span>
        <span className="text-fg/70">{t('الفاضي', 'Free')}: <b>{fmtBytes(free)}</b></span>
      </div>
      {note && <p className="text-xs text-fg/50">{note}</p>}
    </div>
  );
}

export default function System() {
  const { profile } = useAuth();
  const [u, setU] = useState<Usage | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [mb, setMb] = useState('');
  const [smb, setSmb] = useState('');
  const [msg, setMsg] = useState('');
  const [orph, setOrph] = useState<Orphans | null>(null);
  const [orphErr, setOrphErr] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setErr('');
    const { data, error } = await supabase.rpc('db_usage');
    setBusy(false);
    if (error) {
      setErr(error.message.includes('db_usage') || error.code === 'PGRST202'
        ? 'شغّل sql/step19.sql في Supabase الأول عشان لوحة المساحة تشتغل.'
        : error.message);
      return;
    }
    const d = (data ?? null) as Usage | null;
    setU(d);
    if (d) {
      setMb(String(Math.round(d.db_limit_bytes / 1048576)));
      setSmb(String(Math.round(d.storage_limit_bytes / 1048576)));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const loadOrphans = useCallback(async () => {
    const { data, error } = await supabase.rpc('storage_orphans', { p_limit: 200 });
    if (error) {
      setOrphErr(/storage_orphans|schema cache|Could not find/i.test(error.message)
        ? 'شغّل sql/step20.sql في Supabase عشان تقرير الملفات يشتغل.'
        : error.message);
      return;
    }
    setOrphErr('');
    setOrph((data ?? null) as Orphans | null);
  }, []);
  useEffect(() => {
    loadOrphans();
  }, [loadOrphans]);

  const cleanOrphans = async () => {
    if (!orph?.files.length) return;
    if (!navigator.onLine) return setOrphErr('التنضيف محتاج نت.');
    if (!window.confirm(`تحذف ${orph.count} ملف مش مرتبط بأي أمر (${fmtBytes(orph.bytes)}) من التخزين نهائيًا؟`)) return;
    setOrphErr('');
    setBusy(true);
    for (let i = 0; i < orph.files.length; i += 50) {
      const chunk = orph.files.slice(i, i + 50).map((x) => x.name);
      const { error } = await supabase.storage.from('work-files').remove(chunk);
      if (error) {
        setBusy(false);
        setOrphErr(error.message);
        return;
      }
    }
    setBusy(false);
    setOrph(null);
    loadOrphans();
    load();
  };

  const saveLimits = async () => {
    const db = Math.round(Number(mb) * 1048576);
    const st = Math.round(Number(smb) * 1048576);
    if (!db || !st) return setErr('اكتب الحد بالميجا (مثلًا 500)');
    setBusy(true);
    setErr('');
    setMsg('');
    const { error } = await supabase.rpc('set_db_limits', { p_db_bytes: db, p_storage_bytes: st });
    setBusy(false);
    if (error) return setErr(error.message);
    setMsg('تم تحديث الحد ✓');
    load();
  };

  const pctDb = u && u.db_limit_bytes ? (u.db_bytes / u.db_limit_bytes) * 100 : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">{t('حالة النظام', 'System status')}</h1>
        <button disabled={busy} onClick={load} className="flex items-center gap-1 rounded-xl border border-navy-600 px-3 py-2 text-sm disabled:opacity-50">
          <RefreshCw size={15} className={busy ? 'animate-spin' : ''} /> {t('تحديث', 'Refresh')}
        </button>
      </div>

      {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      {!u && !err && <p className="text-fg/60">{t('جاري القراءة...', 'Reading...')}</p>}

      {u && (
        <>
          {pctDb >= 85 && (
            <p className="rounded-lg bg-amber-400/15 px-3 py-2 text-sm text-amber-200">
              ⚠ الداتابيز قربت تخلص ({pctDb.toFixed(0)}%). أفضل حل: نعمل نسخة احتياطية ونفضّي الأوامر القديمة والصور.
            </p>
          )}
          <Meter
            icon={<Database size={18} />}
            title={t('مساحة الداتابيز', 'Database space')}
            used={u.db_bytes}
            limit={u.db_limit_bytes}
            free={u.db_free_bytes}
            note={t('مساحة الداتابيز نفسها (الجداول + الفهارس) على خطة Supabase.', 'The database size (tables + indexes) on your Supabase plan.')}
          />
          {u.storage_bytes != null ? (
            <Meter
              icon={<HardDrive size={18} />}
              title={t('مساحة ملفات التخزين', 'File storage space')}
              used={u.storage_bytes}
              limit={u.storage_limit_bytes}
              free={u.storage_free_bytes ?? 0}
              note={t('صور المواقع وتوقيعات العملاء (bucket: work-files).', 'Site photos and client signatures (bucket: work-files).')}
            />
          ) : (
            <div className={card}>
              <div className="flex items-center gap-2 font-bold"><HardDrive size={18} className="text-brand" /> {t('ملفات التخزين', 'File storage')}</div>
              <p className="mt-1 text-sm text-fg/60">{t('مقدرتش أقرا حجم الملفات — تقدر تشوفه من لوحة Supabase > Storage.', "Couldn't read the files size — see it in Supabase > Storage.")}</p>
            </div>
          )}

          <div className={card + ' space-y-2'}>
            <h2 className="font-bold">{t('أكبر الجداول', 'Biggest tables')}</h2>
            {u.tables.map((tb) => (
              <div key={tb.name} className="flex items-center justify-between border-b border-navy-700 py-1.5 text-sm last:border-0">
                <span>{tableLabel[tb.name] ?? tb.name}</span>
                <span className="text-xs text-fg/60">{tb.rows} {t('صف', 'rows')} · <b className="text-fg/85">{fmtBytes(tb.bytes)}</b></span>
              </div>
            ))}
          </div>

          <div className={card + ' space-y-2'}>
            <h2 className="flex items-center gap-2 font-bold"><Trash2 size={16} className="text-brand" /> {t('ملفات مش مرتبطة بأمر', 'Files not linked to any order')}</h2>
            {orphErr && <p className="text-sm text-red-200">{orphErr}</p>}
            {!orphErr && !orph && <p className="text-sm text-fg/60">{t('جاري القراءة...', 'Reading...')}</p>}
            {!orphErr && orph && (
              <>
                <p className="text-sm text-fg/80">
                  {orph.count === 0
                    ? t('مفيش ملفات يتيمة ✓', 'No orphan files ✓')
                    : `${orph.count} ${orph.count === 1 ? t('ملف واحد', 'file') : orph.count === 2 ? t('ملفين', 'files') : orph.count <= 10 ? t('ملفات', 'files') : t('ملف', 'files')} · ${fmtBytes(orph.bytes)}`}
                </p>
                {orph.count > 0 && (
                  <>
                    <p className="text-xs text-fg/50">
                      {t('دي صور اترفعت واتنسيت (أمر اتحذف والملفات فضلت). تنضيفها بيرجّع مساحة التخزين.', 'Photos uploaded for orders that were deleted. Cleaning them frees storage space.')}
                    </p>
                    <button disabled={busy} onClick={cleanOrphans} className="rounded-xl border border-red-300/50 px-3 py-2 text-sm text-red-200 disabled:opacity-50">
                      {t('نضّف الملفات دي', 'Clean these files')}
                    </button>
                  </>
                )}
              </>
            )}
          </div>

          <div className={card + ' grid grid-cols-3 gap-2 text-center'}>
            {Object.entries(u.counts ?? {}).map(([k, v]) => (
              <div key={k} className="rounded-xl bg-navy-800 py-2">
                <div className="text-lg font-bold text-brand">{v}</div>
                <div className="text-[11px] text-fg/60">{countLabel[k] ?? k}</div>
              </div>
            ))}
          </div>

          <p className="text-xs text-fg/50">{t('آخر قراءة', 'Last read')}: {fmt(u.at)}</p>

          {profile?.is_owner && (
            <div className={card + ' space-y-2'}>
              <h2 className="font-bold">{t('حدود الخطة', 'Plan limits')}</h2>
              <p className="text-xs text-fg/60">
                {t('الحدود بتتغير لو الخطة اتغيرت: 500 ميجا للخطة المجانية، 8192 ميجا لخطة Pro.', 'Change these if your plan changes: 500 MB on the free plan, 8192 MB on Pro.')}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs text-fg/60">{t('الداتابيز (ميجا)', 'Database (MB)')}
                  <input type="number" min={1} className={inp} value={mb} onChange={(e) => setMb(e.target.value)} />
                </label>
                <label className="text-xs text-fg/60">{t('الملفات (ميجا)', 'Files (MB)')}
                  <input type="number" min={1} className={inp} value={smb} onChange={(e) => setSmb(e.target.value)} />
                </label>
              </div>
              {msg && <p className="text-sm text-brand">{msg}</p>}
              <button disabled={busy} onClick={saveLimits} className={btn + ' w-full'}>{t('حفظ الحدود', 'Save limits')}</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
