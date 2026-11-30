import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Home, Minus, Network, Plus, Share2, Trash2, Video } from 'lucide-react';
import { exportSurveyForQuotation, shareSurveyExcel, type SurveyMeta } from '../lib/surveyExcel';
import { supabase } from '../lib/supabase';
import { t } from '../i18n';
import { L, btn, card, inp } from '../ui';
import {
  SECTIONS, emptySurvey, grp, loadCatalog, nm, normSurvey, roomWord, secLabel, styleHint, styleLabel,
  totals, uid, unitLabel, validate, type CatItem, type Panel, type Room, type Section, type SmartCfg, type Style, type SurveyData,
} from '../lib/survey';

const secIcon = { smart_home: Home, cctv: Video, network: Network } as const;
const STYLES: Style[] = ['wifi', 'zigbee', 'panel'];

// Site survey (معاينة): rooms/areas per section, devices picked from the owner-managed catalog.
export default function SurveyForm({
  orderId, defaultCustomer, onRegisterSave, meta,
}: {
  orderId: string;
  defaultCustomer: string;
  onRegisterSave?: (save: () => Promise<boolean>) => void;
  meta?: SurveyMeta;
}) {
  const [catalog, setCatalog] = useState<CatItem[]>([]);
  const [customer, setCustomer] = useState(defaultCustomer);
  const [data, setData] = useState<SurveyData>(emptySurvey());
  const [sec, setSec] = useState<Section>('smart_home');
  const [pick, setPick] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [xBusy, setXBusy] = useState(false);
  const draftKey = `survey-draft-${orderId}`;

  useEffect(() => {
    loadCatalog().then(setCatalog);
    (async () => {
      const { data: row } = await supabase.from('site_surveys').select('customer_name,data').eq('work_order_id', orderId).maybeSingle();
      let c = row?.customer_name ?? defaultCustomer;
      let d = normSurvey(row?.data as Partial<SurveyData> | undefined);
      try {
        const raw = localStorage.getItem(draftKey);
        if (raw) {
          const dr = JSON.parse(raw);
          c = dr.customer ?? c;
          d = normSurvey(dr.data);
          setDirty(true);
          setMsg(t('في مسودة لسه ماتحفظتش — اضغط حفظ', 'There is an unsaved draft — tap Save'));
        }
      } catch { /* ignore */ }
      setCustomer(c);
      setData(d);
    })();
  }, [orderId, defaultCustomer, draftKey]);

  const draft = (c: string, d: SurveyData) => {
    try { localStorage.setItem(draftKey, JSON.stringify({ customer: c, data: d })); } catch { /* ignore */ }
  };
  const edit = (fn: (d: SurveyData) => SurveyData) => {
    const nx = fn(data);
    setData(nx);
    setDirty(true);
    draft(customer, nx);
  };

  const save = useCallback(async (): Promise<boolean> => {
    const bad = validate(data);
    if (bad) { setMsg(bad); return false; }
    setBusy(true);
    setMsg('');
    const { error } = await supabase
      .from('site_surveys')
      .upsert({ work_order_id: orderId, customer_name: customer || null, data }, { onConflict: 'work_order_id' });
    setBusy(false);
    if (error) { setMsg(error.message); return false; }
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    setDirty(false);
    setMsg(t('تم الحفظ ✓', 'Saved ✓'));
    return true;
  }, [data, customer, orderId, draftKey]);

  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => { onRegisterSave?.(() => saveRef.current()); }, [onRegisterSave]);

  const runX = async (fn: () => Promise<void>) => {
    setXBusy(true);
    try { await fn(); } catch (e) { setMsg(String((e as Error)?.message ?? e)); } finally { setXBusy(false); }
  };
  const rooms = data[sec];
  const setRooms = (rs: Room[]) => edit((d) => ({ ...d, [sec]: rs }));
  // A room/area is created once and added to smart home, CCTV and network together (same id in all three).
  // Renaming / changing the floor is synced by id; devices stay separate per section.
  const upd = (id: string, patch: Partial<Room>) =>
    edit((d) => {
      const nx = { ...d };
      for (const s of SECTIONS) nx[s] = d[s].map((r) => (r.id === id ? { ...r, ...patch } : r));
      return nx;
    });
  const addRoom = () => {
    const id = uid();
    const floor = rooms.length ? rooms[rooms.length - 1].floor : '';
    edit((d) => {
      const nx = { ...d };
      for (const s of SECTIONS) nx[s] = [...d[s], { id, name: '', floor, items: [] }];
      return nx;
    });
  };
  const cfg = data.smart_cfg;
  const setCfg = (patch: Partial<SmartCfg>) => edit((d) => ({ ...d, smart_cfg: { ...d.smart_cfg, ...patch } }));
  const setPanelCount = (n: number) => {
    const k = Math.max(1, Math.min(50, Math.floor(n) || 1));
    const cur = cfg.panels;
    setCfg({ panels: k <= cur.length ? cur.slice(0, k) : [...cur, ...Array.from({ length: k - cur.length }, () => ({ l: 0, w: 0, d: 0 }))] });
  };
  const setPanel = (i: number, patch: Partial<Panel>) => setCfg({ panels: cfg.panels.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const addItem = (rid: string, c: CatItem) =>
    setRooms(rooms.map((r) => {
      if (r.id !== rid) return r;
      const has = r.items.some((i) => i.cid === c.id);
      return {
        ...r,
        items: has
          ? r.items.map((i) => (i.cid === c.id ? { ...i, qty: Number(i.qty) + 1 } : i))
          : [...r.items, { cid: c.id, name_ar: c.name_ar, name_en: c.name_en, unit: c.unit, qty: 1 }],
      };
    }));
  const setQty = (rid: string, idx: number, qty: number) =>
    setRooms(rooms.map((r) => (r.id === rid ? { ...r, items: r.items.map((i, j) => (j === idx ? { ...i, qty: Math.max(0, qty) } : i)) } : r)));
  const delItem = (rid: string, idx: number) =>
    setRooms(rooms.map((r) => (r.id === rid ? { ...r, items: r.items.filter((_, j) => j !== idx) } : r)));
  const delRoom = (r: Room) => {
    const n = SECTIONS.reduce((a, s) => a + (data[s].find((x) => x.id === r.id)?.items.length ?? 0), 0);
    if (n && !window.confirm(t(`حذف "${r.name || roomWord(sec)}" من السمارت هوم والكاميرات والشبكات وكل أجهزتها؟`, `Delete "${r.name || roomWord(sec)}" from smart home, CCTV and network, with all its devices?`))) return;
    edit((d) => {
      const nx = { ...d };
      for (const s of SECTIONS) nx[s] = d[s].filter((x) => x.id !== r.id);
      return nx;
    });
  };

  const floors = useMemo(() => [...new Set(SECTIONS.flatMap((s) => data[s].map((r) => r.floor)).filter(Boolean))], [data]);
  const secCat = catalog.filter((c) => c.section === sec);
  const tot = totals(rooms);
  const grouped = (list: CatItem[]) => {
    const m = new Map<string, CatItem[]>();
    list.forEach((c) => m.set(grp(c), [...(m.get(grp(c)) ?? []), c]));
    return [...m.entries()];
  };

  return (
    <div className="space-y-3">
      <div className={card + ' space-y-3'}>
        <h2 className="font-bold">{t('المعاينة', 'Site survey')}</h2>
        <L t={t('اسم العميل', 'Customer name')}>
          <input className={inp} value={customer} onChange={(e) => { setCustomer(e.target.value); setDirty(true); draft(e.target.value, data); }} />
        </L>
        <div className="grid grid-cols-3 gap-2">
          {SECTIONS.map((s) => {
            const Icon = secIcon[s];
            return (
              <button key={s} type="button" onClick={() => { setSec(s); setPick(null); }}
                className={`flex flex-col items-center gap-1 rounded-xl border py-2 text-xs ${sec === s ? 'border-brand bg-brand/15 text-brand' : 'border-navy-600'}`}>
                <Icon size={20} />
                {secLabel(s)}
                <span className="text-[10px] text-fg/60">{data[s].length}</span>
              </button>
            );
          })}
        </div>
      </div>

      <datalist id="floors">
        {[t('الدور الأرضي', 'Ground floor'), t('الدور الأول', 'First floor'), t('الدور الثاني', 'Second floor'), t('الدور الثالث', 'Third floor'), t('البدروم', 'Basement'), t('السطح', 'Roof'), ...floors].map((f) => (<option key={f} value={f} />))}
      </datalist>

      {sec === 'smart_home' && (
        <div className={card + ' space-y-2'}>
          <h3 className="text-sm font-bold">{t('نظام السمارت هوم في المعاينة', 'Smart-home system for this survey')}</h3>
          <div className="grid grid-cols-3 gap-2">
            {STYLES.map((s) => (
              <button key={s} type="button" onClick={() => setCfg({ style: s })}
                className={`rounded-xl border px-1 py-2 text-xs ${cfg.style === s ? 'border-brand bg-brand/15 text-brand' : 'border-navy-600'}`}>
                {styleLabel(s)}
              </button>
            ))}
          </div>
          <p className="text-xs text-fg/60">{styleHint(cfg.style)}</p>
          {cfg.style === 'zigbee' && (
            <L t={t('عدد الهابات المطلوبة', 'Hubs needed')}>
              <input type="number" min={1} className={inp} value={cfg.hubs} onChange={(e) => setCfg({ hubs: Number(e.target.value) })} />
            </L>
          )}
          {cfg.style === 'panel' && (
            <>
              <L t={t('عدد اللوحات في المعاينة', 'Number of panels')}>
                <input type="number" min={1} max={50} className={inp} value={cfg.panels.length} onChange={(e) => setPanelCount(Number(e.target.value))} />
              </L>
              {cfg.panels.map((p, i) => (
                <div key={i} className="space-y-1 rounded-xl bg-navy-800 p-2">
                  {cfg.panels.length > 1 && <div className="text-xs font-bold text-brand">{t('لوحة', 'Panel')} {i + 1}</div>}
                  <div className="grid grid-cols-3 gap-2">
                    {([['l', t('الطول (سم)', 'Length (cm)')], ['w', t('العرض (سم)', 'Width (cm)')], ['d', t('العمق (سم)', 'Depth (cm)')]] as const).map(([k, lab]) => (
                      <L key={k} t={lab}>
                        <input type="number" min={0} step="any" className={inp} value={p[k]} onChange={(e) => setPanel(i, { [k]: Number(e.target.value) })} />
                      </L>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {rooms.map((r) => (
        <div key={r.id} className={card + ' space-y-3'}>
          <div className="flex gap-2">
            <input className={inp} placeholder={`${roomWord(sec)} — ${t('الاسم', 'name')}`} value={r.name} onChange={(e) => upd(r.id, { name: e.target.value })} />
            <input list="floors" className={inp} placeholder={t('الدور', 'Floor')} value={r.floor} onChange={(e) => upd(r.id, { floor: e.target.value })} />
            <button type="button" aria-label={t('حذف', 'Delete')} onClick={() => delRoom(r)} className="rounded-xl border border-red-300/50 px-3 text-red-200"><Trash2 size={16} /></button>
          </div>

          <div className="space-y-1.5">
            {r.items.map((i, idx) => (
              <div key={idx} className="flex items-center justify-between gap-2 rounded-xl bg-navy-800 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">{nm(i)}</span>
                <span className="flex items-center gap-1">
                  <button type="button" onClick={() => setQty(r.id, idx, Number(i.qty) - 1)} className="rounded-lg border border-navy-600 p-1"><Minus size={14} /></button>
                  <input type="number" min={0} step="any" className="w-16 rounded-lg border border-navy-600 bg-navy-900 px-1 py-1 text-center" value={i.qty}
                    onChange={(e) => setQty(r.id, idx, Number(e.target.value))} />
                  <button type="button" onClick={() => setQty(r.id, idx, Number(i.qty) + 1)} className="rounded-lg border border-navy-600 p-1"><Plus size={14} /></button>
                  <span className="w-5 text-xs text-fg/60">{unitLabel(i.unit)}</span>
                  <button type="button" aria-label={t('حذف', 'Delete')} onClick={() => delItem(r.id, idx)} className="p-1 text-red-300"><Trash2 size={14} /></button>
                </span>
              </div>
            ))}
          </div>

          {pick === r.id ? (
            <div className="space-y-2 rounded-xl border border-brand/40 p-2">
              <input autoFocus className={inp} placeholder={t('ابحث عن جهاز...', 'Search devices...')} value={q} onChange={(e) => setQ(e.target.value)} />
              {!secCat.length && <p className="text-sm text-fg/60">{t('الكتالوج فاضي — المالك بيضيف الأجهزة من الإعدادات.', 'The catalog is empty — the owner adds devices in Settings.')}</p>}
              {grouped(secCat.filter((c) => (nm(c) + c.name_ar + c.name_en).toLowerCase().includes(q.toLowerCase()))).map(([g, list]) => (
                <div key={g}>
                  <div className="mb-1 text-xs text-fg/60">{g}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((c) => {
                      const n = r.items.find((i) => i.cid === c.id)?.qty;
                      return (
                        <button key={c.id} type="button" onClick={() => addItem(r.id, c)}
                          className={`rounded-full border px-3 py-1 text-xs ${n ? 'border-brand bg-brand/15 text-brand' : 'border-navy-600'}`}>
                          + {nm(c)}{n ? ` (${n})` : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <button type="button" onClick={() => { setPick(null); setQ(''); }} className="w-full rounded-xl border border-navy-600 py-2 text-sm">{t('تم', 'Done')}</button>
            </div>
          ) : (
            <button type="button" onClick={() => { setPick(r.id); setQ(''); }} className="flex items-center gap-1 text-sm text-brand"><Plus size={16} /> {t('إضافة جهاز', 'Add device')}</button>
          )}
        </div>
      ))}

      <button type="button" onClick={addRoom} className="flex w-full items-center justify-center gap-1 rounded-xl border border-dashed border-brand py-3 text-brand">
        <Plus size={16} /> {t('إضافة', 'Add')} {roomWord(sec)}
      </button>

      {tot.length > 0 && (
        <div className={card + ' space-y-1 text-sm'}>
          <b>{t('إجمالي', 'Total —')} {secLabel(sec)}</b>
          {tot.map((x) => (
            <div key={x.key} className="flex justify-between"><span>{x.name}</span><span className="font-bold text-brand">{x.qty} {unitLabel(x.unit)}</span></div>
          ))}
        </div>
      )}

      <div className={card + ' space-y-2'}>
        <L t={t('ملاحظات المعاينة', 'Survey notes')}>
          <textarea rows={3} className={inp} value={data.notes} onChange={(e) => edit((d) => ({ ...d, notes: e.target.value }))} />
        </L>
        {msg && <p className="text-sm text-brand">{msg}</p>}
        {meta && (
          <div className="grid grid-cols-2 gap-2">
            <button type="button" disabled={xBusy} onClick={() => runX(() => exportSurveyForQuotation(meta, customer, data))}
              className="flex items-center justify-center gap-1 rounded-xl border border-brand px-2 py-2 text-xs text-brand">
              <FileSpreadsheet size={14} /> {t('مشاركة للسمارت هوم (Excel)', 'Share to smart-home app (Excel)')}
            </button>
            <button type="button" disabled={xBusy} onClick={() => runX(() => shareSurveyExcel(meta, customer, data))}
              className="flex items-center justify-center gap-1 rounded-xl border border-navy-600 px-2 py-2 text-xs">
              <Share2 size={14} /> {t('مشاركة Excel منظم', 'Share organized Excel')}
            </button>
          </div>
        )}
        <button type="button" disabled={busy} onClick={save} className={btn + ' w-full'}>
          {busy ? t('جاري الحفظ...', 'Saving...') : dirty ? t('حفظ المعاينة', 'Save survey') + ' •' : t('حفظ المعاينة', 'Save survey')}
        </button>
      </div>
    </div>
  );
}
