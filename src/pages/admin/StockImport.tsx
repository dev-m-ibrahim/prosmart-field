import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, RefreshCw, Upload } from 'lucide-react';
import { t } from '../../i18n';
import { useAuth } from '../../auth';
import { supabase } from '../../lib/supabase';
import { btn, card, fmt, inp } from '../../ui';

/**
 * استيراد أرصدة المخزن من شيت Excel / CSV.
 *
 * الرصيد في النظام = مجموع الحركات، فالشاشة دي مش بتكتب رقم في عمود: بتقرا الشيت،
 * بتعرض الفرق لكل صنف (الرصيد الحالي مقابل الجديد)، وبعد ما الأدمن يأكد بتكتب فرق
 * واحد لكل صنف كحركة in/out مربوطة بإذن تسوية (stock_adjustments) فيه الملف ومين وامتى.
 *
 * المطابقة بتتطبع على السيرفر (stock_norm): مسافات، شرطات، همزات/تاء مربوطة/ألف مقصورة.
 * الصف اللي مش لاقي صنف مطابق **مش بيتعمل صنف جديد لوحده**: بيظهر «محتاج قرار» ومعاه
 * أقرب الأصناف، والأدمن يربطه أو يقرر إنه جديد أو يستبعده.
 * الحساب كله على السيرفر (stock_import_preview / stock_import_apply) عشان المعاينة
 * تبقى من نفس مصدر الحقيقة، والتطبيق يترفض لو الأرصدة اتغيرت بعد المعاينة.
 */

type Status = 'update' | 'create' | 'same' | 'invalid' | 'duplicate' | 'unmatched' | 'skipped';

interface Suggestion {
  id: string;
  name: string;
  score: number;
}
interface PRow {
  line: number;
  status: Status;
  product_id: string | null;
  name: string | null;
  product_name: string | null;
  barcode: string | null;
  model: string | null;
  old_balance: number | null;
  new_balance: number | null;
  delta: number | null;
  reason: string | null;
  hidden?: boolean;
  track_serial?: boolean;
  suggestions?: Suggestion[];
}
interface PSummary {
  total: number;
  update: number;
  create: number;
  same: number;
  invalid: number;
  duplicate: number;
  unmatched: number;
  skipped: number;
  net_in: number;
  net_out: number;
}
interface Preview {
  token: string;
  rows: PRow[];
  summary: PSummary;
}
interface ApplyResult {
  adjustment_id: string;
  created: number;
  updated: number;
  total_in: number;
  total_out: number;
}
interface Adj {
  id: string;
  file: string | null;
  note: string | null;
  items: number;
  created: number;
  in: number;
  out: number;
  by: string | null;
  at: string;
}
interface Grid {
  name: string;
  rows: { n: number; cells: string[] }[];
}
interface Cols {
  name: number;
  qty: number;
  barcode: number;
  model: number;
}
/** صف الشيت بعد ما يتحول للشكل اللي بيتبعت للسيرفر */
interface PayloadRow {
  name: string;
  barcode: string;
  model: string;
  qty: string;
  product_id: string;
  create: boolean;
  skip: boolean;
}
/** قرار الأدمن على صف معيّن (مربوط بـ رقم الصف في الشيت عشان يفضل ثابت) */
interface Decision {
  product_id?: string;
  create?: boolean;
  skip?: boolean;
}

const EMPTY: Cols = { name: -1, qty: -1, barcode: -1, model: -1 };

// العناوين المقبولة في الشيت (عربي وإنجليزي) — أول عنوان بيتلاقى هو اللي بيتاخد
const ALIASES: Record<keyof Cols, string[]> = {
  name: ['اسم المنتج', 'اسم الصنف', 'المنتج', 'الصنف', 'الاسم', 'الوصف', 'name', 'item', 'product', 'description'],
  qty: ['الرصيد الحالي', 'الرصيد', 'الكمية', 'كمية', 'رصيد', 'العدد', 'qty', 'quantity', 'balance', 'stock', 'count'],
  barcode: ['الباركود', 'باركود', 'barcode', 'sku', 'code', 'رمز'],
  model: ['الموديل', 'موديل', 'الطراز', 'model'],
};

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

const statusMeta: Record<Status, { label: string; cls: string }> = {
  update: { label: t('هيتعدل', 'Change'), cls: 'bg-amber-400/15 text-amber-200' },
  create: { label: t('صنف جديد', 'New item'), cls: 'bg-brand/15 text-brand' },
  same: { label: t('زي ما هو', 'No change'), cls: 'bg-navy-700 text-fg/70' },
  invalid: { label: t('مشكلة', 'Problem'), cls: 'bg-red-500/15 text-red-200' },
  duplicate: { label: t('مكرر', 'Duplicate'), cls: 'bg-red-500/15 text-red-200' },
  unmatched: { label: t('محتاج قرار', 'Needs a decision'), cls: 'bg-amber-400/15 text-amber-200' },
  skipped: { label: t('مستبعد', 'Skipped'), cls: 'bg-navy-700 text-fg/50' },
};

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((x) => x.text ?? '').join('');
    if (o.result !== undefined && o.result !== null) return cellText(o.result);
    if (typeof o.text === 'string') return o.text;
  }
  return String(v);
}

/** CSV بسيط: فاصلة / فاصلة منقوطة / tab، مع علامات التنصيص */
function parseCsv(text: string): { n: number; cells: string[] }[] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const counts: [string, number][] = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]);
  counts.sort((a, b) => b[1] - a[1]);
  const delim = counts[0][0];

  const rows: { n: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cur = '';
  let quoted = false;
  let n = 1;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      cells.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      cells.push(cur);
      rows.push({ n, cells });
      n++;
      cells = [];
      cur = '';
    } else cur += ch;
  }
  if (cur.length || cells.length) {
    cells.push(cur);
    rows.push({ n, cells });
  }
  return rows;
}

async function parseFile(file: File): Promise<Grid[]> {
  const isCsv = /\.csv$/i.test(file.name) || file.type === 'text/csv';
  if (isCsv) return [{ name: t('الملف', 'File'), rows: parseCsv(await file.text()) }];

  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  // exceljs بياخد ArrayBuffer في المتصفح
  await wb.xlsx.load((await file.arrayBuffer()) as unknown as Parameters<typeof wb.xlsx.load>[0]);
  return wb.worksheets.map((ws) => {
    const rows: { n: number; cells: string[] }[] = [];
    for (let i = 1; i <= ws.rowCount; i++) {
      const row = ws.getRow(i);
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (c, col) => {
        cells[col - 1] = cellText(c.value);
      });
      rows.push({ n: i, cells });
    }
    return { name: ws.name, rows };
  });
}

/** أرقام عربية/فارسية → لاتينية، وناخد أول رقم في الخلية ("12 قطعة" → 12) */
function toQty(raw: string): string {
  const latin = raw
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[,\u066C\u060C]/g, '')
    .trim();
  const m = latin.match(/-?\d+(?:\.\d+)?/);
  return m ? m[0] : latin;
}

function detectCols(header: string[]): Cols {
  const h = header.map((x) => norm(x ?? ''));
  const pick = (aliases: string[]): number => {
    for (const a of aliases) {
      const i = h.findIndex((x) => x.length > 0 && (x === a || x.includes(a)));
      if (i >= 0) return i;
    }
    return -1;
  };
  return { name: pick(ALIASES.name), qty: pick(ALIASES.qty), barcode: pick(ALIASES.barcode), model: pick(ALIASES.model) };
}

/** أول صف فيه اسم + كمية هو صف العناوين */
function detectHeader(grid: Grid): number {
  let best = 0;
  let bestScore = -1;
  for (const r of grid.rows.slice(0, 15)) {
    const c = detectCols(r.cells);
    const score = (c.name >= 0 ? 2 : 0) + (c.qty >= 0 ? 2 : 0) + (c.barcode >= 0 ? 1 : 0) + (c.model >= 0 ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = r.n;
    }
  }
  return bestScore >= 4 ? best : grid.rows[0]?.n ?? 1;
}

export default function StockImport() {
  const { isStockManager } = useAuth();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [fileName, setFileName] = useState('');
  const [grids, setGrids] = useState<Grid[] | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [headerRow, setHeaderRow] = useState(1);
  const [cols, setCols] = useState<Cols>(EMPTY);
  const [note, setNote] = useState('');
  const [decisions, setDecisions] = useState<Record<number, Decision>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  // نفس الصفوف اللي عملت المعاينة الحالية (بترتيبها) — التطبيق بيبعت نفسها بالظبط
  const [sent, setSent] = useState<{ ids: number[]; rows: PayloadRow[] }>({ ids: [], rows: [] });
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [log, setLog] = useState<Adj[]>([]);

  const loadLog = useCallback(async () => {
    const { data } = await supabase.rpc('stock_adjustments_list');
    setLog((data ?? []) as Adj[]);
  }, []);
  useEffect(() => {
    loadLog();
  }, [loadLog]);

  const grid = grids?.[sheetIdx] ?? null;

  // أول ما الشيت يتقرأ: نحاول نلاقي صف العناوين والأعمدة لوحدنا
  useEffect(() => {
    if (!grid) return;
    const h = detectHeader(grid);
    setHeaderRow(h);
    const hr = grid.rows.find((r) => r.n === h);
    setCols(hr ? detectCols(hr.cells) : EMPTY);
    setPreview(null);
    setResult(null);
    setDecisions({});
  }, [grid]);

  const headerCells = useMemo(
    () => grid?.rows.find((r) => r.n === headerRow)?.cells ?? [],
    [grid, headerRow],
  );

  const dataRows = useMemo(() => {
    if (!grid) return [];
    return grid.rows.filter((r) => r.n > headerRow && r.cells.some((c) => (c ?? '').trim() !== ''));
  }, [grid, headerRow]);

  const rowById = useMemo(() => new Map(dataRows.map((r) => [r.n, r])), [dataRows]);

  const rowPayload = useCallback(
    (n: number, dec: Record<number, Decision>): PayloadRow => {
      const r = rowById.get(n);
      const d = dec[n] ?? {};
      return {
        name: r ? (r.cells[cols.name] ?? '').trim() : '',
        barcode: r && cols.barcode >= 0 ? (r.cells[cols.barcode] ?? '').trim() : '',
        model: r && cols.model >= 0 ? (r.cells[cols.model] ?? '').trim() : '',
        qty: r ? toQty(r.cells[cols.qty] ?? '') : '',
        product_id: d.product_id ?? '',
        create: !!d.create,
        skip: !!d.skip,
      };
    },
    [rowById, cols],
  );

  const buildRows = useCallback(
    (ids: number[], dec: Record<number, Decision>) => ids.map((n) => rowPayload(n, dec)),
    [rowPayload],
  );

  /** رقم صف الشيت اللي وراء سطر المعاينة (ثابت حتى لو استبعدنا صفوف) */
  const stableId = (line: number) => sent.ids[line - 1] ?? line;

  const pickFile = async (file: File | null) => {
    if (!file) return;
    setErr('');
    setMsg('');
    setResult(null);
    setPreview(null);
    setDecisions({});
    setBusy(true);
    try {
      const g = await parseFile(file);
      const withData = g.filter((x) => x.rows.some((r) => r.cells.some((c) => (c ?? '').trim() !== '')));
      if (!withData.length) {
        setErr(t('الملف فاضي — مفيش فيه أي بيانات.', 'The file is empty.'));
        setBusy(false);
        return;
      }
      setFileName(file.name);
      setSheetIdx(0);
      setGrids(withData);
    } catch (e) {
      setErr((e as Error).message || t('مش قدرت أقرا الملف', "Couldn't read the file"));
    }
    setBusy(false);
  };

  const runPreview = async (ids: number[], rows: PayloadRow[]) => {
    if (cols.name < 0 || cols.qty < 0) return setErr(t('حدد عمود الاسم وعمود الكمية الأول.', 'Pick the name and quantity columns first.'));
    if (!rows.length) return setErr(t('مفيش صفوف في الشيت بعد صف العناوين.', 'No rows under the header.'));
    setSent({ ids, rows });
    setBusy(true);
    setErr('');
    setMsg('');
    setResult(null);
    const { data, error } = await supabase.rpc('stock_import_preview', { p_rows: rows });
    setBusy(false);
    if (error) return setErr(error.message);
    setPreview(data as Preview);
  };

  /** قرار على صف → نعيد المعاينة على السيرفر عشان كل حاجة تتحسب من جديد */
  const decide = (id: number, d: Decision) => {
    const next = { ...decisions };
    if (!d.product_id && !d.create && !d.skip) delete next[id];
    else next[id] = d;
    setDecisions(next);
    const ids = sent.ids.length ? sent.ids : dataRows.map((r) => r.n);
    runPreview(ids, buildRows(ids, next));
  };

  const dropBad = () => {
    if (!preview) return;
    const bad = new Set(
      preview.rows
        .filter((r) => r.status === 'invalid' || r.status === 'duplicate')
        .map((r) => stableId(r.line)),
    );
    const next = { ...decisions };
    bad.forEach((id) => delete next[id]);
    setDecisions(next);
    const ids = (sent.ids.length ? sent.ids : dataRows.map((r) => r.n)).filter((n) => !bad.has(n));
    runPreview(ids, buildRows(ids, next));
  };

  /** قرار واحد لكل الصفوف اللي محتاجة قرار: اعتبرها أصناف جديدة */
  const markAllNew = () => {
    if (!preview) return;
    const next = { ...decisions };
    preview.rows
      .filter((r) => r.status === 'unmatched')
      .forEach((r) => {
        next[stableId(r.line)] = { create: true };
      });
    setDecisions(next);
    runPreview(sent.ids, buildRows(sent.ids, next));
  };

  const apply = async () => {
    if (!preview) return;
    const s = preview.summary;
    const problems = s.invalid + s.duplicate + s.unmatched;
    if (problems > 0) return setErr(t('فيه صفوف محتاجة قرار أو فيها مشكلة الأول.', 'Some rows need a decision or have problems.'));
    const ok = window.confirm(
      t(
        `هيتم تطبيق ${s.update} تعديل و${s.create} صنف جديد.\nالحركات: داخل ${s.net_in} · خارج ${s.net_out}.\nالرصيد الحالي في المخزن هو المرجع، والفرق بيتسجل كحركة باسمك.\n\nمتأكد؟`,
        `Apply ${s.update} changes and create ${s.create} new items?\nMovements: in ${s.net_in} · out ${s.net_out}.\nThe current balance is the reference and the difference is recorded under your name.\n\nConfirm?`,
      ),
    );
    if (!ok) return;
    setBusy(true);
    setErr('');
    const { data, error } = await supabase.rpc('stock_import_apply', {
      p_token: preview.token,
      p_file: fileName,
      p_note: note,
      p_rows: sent.rows,
    });
    setBusy(false);
    if (error) return setErr(error.message);
    setResult(data as ApplyResult);
    setPreview(null);
    setGrids(null);
    setDecisions({});
    setFileName('');
    setNote('');
    setMsg(t('تم التطبيق. الأرصدة اتظبطت والحركات اتسجلت.', 'Applied. Balances updated and movements recorded.'));
    loadLog();
  };

  if (!isStockManager) {
    return (
      <div className="space-y-3">
        <h1 className="text-xl font-bold">{t('استيراد أرصدة المخزن', 'Import stock balances')}</h1>
        <p className={card + ' text-sm text-fg/70'}>
          {t('الشاشة دي لمدير المخزن بس — هي اللي بتكتب أرصدة المخزن.', 'Only the stock manager can import balances.')}
        </p>
      </div>
    );
  }

  const s = preview?.summary;
  const problems = s ? s.invalid + s.duplicate + s.unmatched : 0;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold">{t('استيراد أرصدة المخزن', 'Import stock balances')}</h1>
        <p className="mt-1 text-sm text-fg/70">
          {t(
            'ارفع شيت Excel أو CSV فيه أعمدة: اسم الصنف، الكمية، والباركود (اختياري). الشاشة بتعرض الرصيد الحالي مقابل اللي في الشيت قبل أي تعديل، ومبتطبقش غير لما تأكد.',
            'Upload an Excel or CSV sheet with item name, quantity, and barcode (optional). You see the current balance vs the sheet before anything changes, and nothing is applied until you confirm.',
          )}
        </p>
      </div>

      <label className={card + ' flex cursor-pointer items-center gap-3'}>
        <Upload size={18} className="text-brand" />
        <span className="text-sm">{fileName || t('اختار ملف الشيت (.xlsx / .csv)', 'Choose the sheet file (.xlsx / .csv)')}</span>
        <input
          type="file"
          accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
        />
      </label>

      {grid && (
        <div className={card + ' space-y-3'}>
          <div className="flex items-center gap-2 text-sm">
            <FileSpreadsheet size={16} className="text-brand" />
            <b>{fileName}</b>
            <span className="text-fg/60">
              · {t('عدد الصفوف', 'Rows')}: {dataRows.length}
            </span>
          </div>

          {grids && grids.length > 1 && (
            <label className="block space-y-1 text-sm">
              <span className="text-fg/70">{t('الشيت', 'Sheet')}</span>
              <select className={inp} value={sheetIdx} onChange={(e) => setSheetIdx(Number(e.target.value))}>
                {grids.map((g, i) => (
                  <option key={g.name} value={i}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-3 text-sm">
            <label className="block space-y-1">
              <span className="text-fg/70">{t('صف العناوين', 'Header row')}</span>
              <input
                type="number"
                min={1}
                className={inp}
                value={headerRow}
                onChange={(e) => {
                  const n = Number(e.target.value) || 1;
                  setHeaderRow(n);
                  const hr = grid.rows.find((r) => r.n === n);
                  setCols(hr ? detectCols(hr.cells) : EMPTY);
                  setPreview(null);
                  setDecisions({});
                }}
              />
            </label>
            <div className="rounded-xl bg-navy-800 px-3 py-2 text-xs text-fg/60">
              {t('ممكن تظبط الأعمدة لو الشيت مختلف.', 'Adjust the columns if the sheet differs.')}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-sm">
            {(
              [
                ['name', t('عمود الاسم *', 'Name column *')],
                ['qty', t('عمود الكمية *', 'Quantity column *')],
                ['barcode', t('عمود الباركود', 'Barcode column')],
                ['model', t('عمود الموديل', 'Model column')],
              ] as [keyof Cols, string][]
            ).map(([k, label]) => (
              <label key={k} className="block space-y-1">
                <span className="text-fg/70">{label}</span>
                <select
                  className={inp}
                  value={cols[k]}
                  onChange={(e) => {
                    setCols({ ...cols, [k]: Number(e.target.value) });
                    setPreview(null);
                  }}
                >
                  <option value={-1}>—</option>
                  {headerCells.map((h, i) => (
                    <option key={i} value={i}>
                      {String.fromCharCode(65 + (i % 26))}: {h || t('بدون عنوان', '(empty)')}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {headerCells.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-fg/50">
                  <tr>
                    {headerCells.slice(0, 8).map((h, i) => (
                      <th key={i} className="whitespace-nowrap px-2 py-1 text-start font-normal">
                        {h || '—'}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dataRows.slice(0, 3).map((r) => (
                    <tr key={r.n}>
                      {headerCells.slice(0, 8).map((_, i) => (
                        <td key={i} className="whitespace-nowrap px-2 py-1 text-fg/70">
                          {(r.cells[i] ?? '').slice(0, 24) || '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <button disabled={busy} onClick={() => { const ids = dataRows.map((r) => r.n); runPreview(ids, buildRows(ids, decisions)); }} className={btn + ' w-full'}>
            {busy ? t('جاري الحساب...', 'Calculating...') : t('معاينة الفروق', 'Preview changes')}
          </button>
        </div>
      )}

      {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
      {msg && <p className="rounded-lg bg-brand/15 px-3 py-2 text-sm text-brand">{msg}</p>}

      {preview && s && (
        <div className={card + ' space-y-3'}>
          <div className="flex items-center justify-between">
            <b>{t('المعاينة — مفيش أي حاجة اتكتبت لسه', 'Preview — nothing written yet')}</b>
            <button onClick={() => runPreview(sent.ids, buildRows(sent.ids, decisions))} className="rounded-lg border border-navy-600 p-1.5" aria-label={t('تحديث', 'Refresh')}>
              <RefreshCw size={14} />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-sm">
            {[
              [t('هيتعدل', 'Change'), s.update, 'text-amber-200'],
              [t('جديد', 'New'), s.create, 'text-brand'],
              [t('مشكلة', 'Problems'), problems, problems ? 'text-red-200' : 'text-fg/70'],
            ].map(([label, val, cls]) => (
              <div key={String(label)} className="rounded-xl bg-navy-800 px-3 py-2 text-center">
                <div className="text-xs text-fg/50">{label}</div>
                <div className={`text-xl font-bold ${cls}`}>{Number(val)}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 text-xs text-fg/50">
            <span>
              {t('زي ما هو', 'No change')}: {s.same}
            </span>
            <span>
              {t('مستبعد', 'Skipped')}: {s.skipped}
            </span>
            <span>
              {t('إجمالي الصفوف', 'Total rows')}: {s.total}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm text-fg/70">
            <span>{t('الحركات اللي هتتسجل', 'Movements to record')}:</span>
            <span dir="ltr" className="font-bold text-brand">
              +{s.net_in}
            </span>
            <span className="text-fg/40">·</span>
            <span dir="ltr" className="font-bold text-red-200">
              -{s.net_out}
            </span>
          </div>

          <div className="max-h-96 space-y-1 overflow-auto">
            {preview.rows.map((r) => {
              const meta = statusMeta[r.status];
              const id = stableId(r.line);
              const dec = decisions[id];
              return (
                <div key={r.line} className="rounded-xl bg-navy-800 px-3 py-2 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <b>{r.name ?? r.product_name ?? '—'}</b>
                      {(r.model || r.barcode) && (
                        <span className="ms-2 text-xs text-fg/50" dir="ltr">
                          {[r.model, r.barcode].filter(Boolean).join(' · ')}
                        </span>
                      )}
                      {r.hidden ? <span className="ms-2 rounded-full bg-navy-700 px-2 text-[11px]">{t('مخفي', 'hidden')}</span> : null}
                      {r.product_name && r.product_name !== r.name ? (
                        <div className="text-xs text-fg/50">{t('في المخزن', 'In stock')}: {r.product_name}</div>
                      ) : null}
                    </div>
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] ${meta.cls}`}>{meta.label}</span>
                  </div>

                  {(r.status === 'update' || r.status === 'same') && (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-fg/70">
                      <span>{t('الرصيد', 'Balance')}:</span>
                      <span dir="ltr" className="font-bold">
                        {Number(r.old_balance)} → <span className="text-brand">{Number(r.new_balance)}</span>
                      </span>
                      {r.delta ? (
                        <span dir="ltr" className={Number(r.delta) > 0 ? 'text-brand' : 'text-red-200'}>
                          ({Number(r.delta) > 0 ? '+' : ''}
                          {Number(r.delta)})
                        </span>
                      ) : null}
                    </div>
                  )}
                  {r.status === 'create' && (
                    <div className="mt-1 text-xs text-fg/70">
                      {t('هيتضاف برصيد', 'Will be created with balance')}: <b className="text-brand">{Number(r.new_balance)}</b>
                    </div>
                  )}
                  {r.status === 'unmatched' && (
                    <div className="mt-2 space-y-1.5">
                      <div className="text-xs text-amber-200">
                        {t('مش لاقي صنف مطابق في المخزن. اربطه بصنف موجود أو اعتبره صنف جديد.', 'No matching item in stock. Link it to an existing item or keep it as new.')}
                      </div>
                      {r.suggestions && r.suggestions.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {r.suggestions.map((x) => (
                            <button
                              key={x.id}
                              onClick={() => decide(id, { product_id: x.id })}
                              className="rounded-lg border border-brand/60 px-2 py-1 text-xs text-brand"
                            >
                              {t('اربط', 'Link')}: {x.name} · {x.score}%
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="text-xs text-fg/50">{t('مفيش أصناف قريبة.', 'No close items.')}</div>
                      )}
                      <div className="flex flex-wrap gap-1">
                        <button onClick={() => decide(id, { create: true })} className="rounded-lg border border-navy-600 px-2 py-1 text-xs">
                          {t('صنف جديد', 'New item')}
                        </button>
                        <button onClick={() => decide(id, { skip: true })} className="rounded-lg border border-navy-600 px-2 py-1 text-xs text-fg/70">
                          {t('استبعد الصف', 'Skip row')}
                        </button>
                      </div>
                    </div>
                  )}
                  {r.reason && r.status !== 'unmatched' && <div className="mt-1 text-xs text-red-200">{r.reason}</div>}
                  {dec && (
                    <div className="mt-1 flex items-center gap-2 text-xs text-fg/50">
                      <span>
                        {t('قرارك', 'Your decision')}:{' '}
                        {dec.product_id
                          ? t('مربوط بصنف موجود', 'linked to an existing item')
                          : dec.create
                            ? t('صنف جديد', 'new item')
                            : t('مستبعد', 'skipped')}
                      </span>
                      <button onClick={() => decide(id, {})} className="underline">
                        {t('إلغاء', 'undo')}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {s.invalid + s.duplicate > 0 && (
            <div className="space-y-2 rounded-xl bg-red-500/10 px-3 py-2">
              <p className="flex items-center gap-2 text-sm text-red-200">
                <AlertTriangle size={16} />
                {t('فيه صفوف فيها مشكلة (ناقصة أو مكررة).', 'Some rows have problems (missing or duplicated).')}
              </p>
              <button onClick={dropBad} className="rounded-xl border border-red-300/50 px-3 py-1.5 text-sm text-red-200">
                {t('استبعد الصفوف دي وجرّب تاني', 'Drop those rows and preview again')}
              </button>
            </div>
          )}

          {s.unmatched > 0 && (
            <div className="space-y-2 rounded-xl bg-amber-400/10 px-3 py-2">
              <p className="text-sm text-amber-200">
                {t(
                  `فيه ${s.unmatched} صف محتاج قرار (اربطه أو صنف جديد أو استبعده) قبل التطبيق.`,
                  `${s.unmatched} rows need a decision (link, new item, or skip) before applying.`,
                )}
              </p>
              <button onClick={markAllNew} className="rounded-xl border border-amber-300/50 px-3 py-1.5 text-sm text-amber-200">
                {t('اعتبر الصفوف دي كلها «صنف جديد»', 'Treat all of these as new items')}
              </button>
            </div>
          )}

          <label className="block space-y-1 text-sm">
            <span className="text-fg/70">{t('ملاحظة (تتسجل مع التسوية)', 'Note (recorded with the adjustment)')}</span>
            <input className={inp} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('مثال: جرد أول الشهر', 'e.g. start-of-month count')} />
          </label>

          <button disabled={busy || problems > 0} onClick={apply} className={btn + ' w-full'}>
            {busy ? t('جاري التطبيق...', 'Applying...') : t('تأكيد وتطبيق الأرصدة', 'Confirm and apply')}
          </button>
          <p className="text-xs text-fg/50">
            {t(
              'لو أي رصيد اتغير في المخزن بعد المعاينة دي، التطبيق هيترفض ويطلب منك تعاين تاني.',
              'If any balance changed since this preview, applying is refused and you are asked to preview again.',
            )}
          </p>
        </div>
      )}

      {result && (
        <div className={card + ' space-y-2 text-sm'}>
          <b className="flex items-center gap-2 text-brand">
            <CheckCircle2 size={18} /> {t('تم التطبيق', 'Applied')}
          </b>
          <div>
            {t('أصناف جديدة', 'New items')}: <b>{result.created}</b> · {t('أصناف اتعدلت', 'Items changed')}: <b>{result.updated}</b>
          </div>
          <div>
            {t('داخل', 'In')}: <b className="text-brand">{Number(result.total_in)}</b> · {t('خارج', 'Out')}:{' '}
            <b className="text-red-200">{Number(result.total_out)}</b>
          </div>
          <div className="text-xs text-fg/50">
            {t('رقم التسوية', 'Adjustment')}: <span dir="ltr">{result.adjustment_id}</span>
          </div>
        </div>
      )}

      <div className={card + ' space-y-2 text-sm'}>
        <b>{t('آخر عمليات استيراد الأرصدة', 'Recent balance imports')}</b>
        {!log.length && <p className="text-fg/50">{t('مفيش عمليات لسه.', 'Nothing yet.')}</p>}
        {log.map((a) => (
          <div key={a.id} className="rounded-xl bg-navy-800 px-3 py-2">
            <div className="flex justify-between text-xs text-fg/60">
              <span>{fmt(a.at)}</span>
              <span>{a.by ?? ''}</span>
            </div>
            <div className="flex flex-wrap gap-x-3">
              <span>{a.file ?? t('بدون ملف', 'no file')}</span>
              <span className="text-fg/60">
                {t('أصناف', 'items')}: {a.items} ({t('جديد', 'new')} {a.created})
              </span>
              <span dir="ltr" className="text-brand">
                +{Number(a.in)}
              </span>
              <span dir="ltr" className="text-red-200">
                -{Number(a.out)}
              </span>
            </div>
            {a.note && <div className="text-xs text-amber-200">{a.note}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
