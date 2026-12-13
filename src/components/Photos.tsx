import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth';
import { shrinkImage } from '../lib/images';
import { t } from '../i18n';

interface Photo { path: string; url: string }

export default function Photos({ orderId }: { orderId: string }) {
  const { profile } = useAuth();
  const canDelete = profile?.role === 'admin';
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('work_order_photos')
      .select('storage_path')
      .eq('work_order_id', orderId)
      .order('created_at');
    const paths = (data ?? []).map((p) => p.storage_path as string);
    if (!paths.length) return setPhotos([]);
    const { data: s } = await supabase.storage.from('work-files').createSignedUrls(paths, 3600);
    const byPath = new Map((s ?? []).map((x) => [x.path, x.signedUrl]));
    setPhotos(paths.map((p) => ({ path: p, url: byPath.get(p) ?? '' })));
  }, [orderId]);
  useEffect(() => {
    load();
  }, [load]);

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    setBusy(true);
    setErr('');
    setNote(t('جاري تصغير الصور...', 'Shrinking photos...'));
    let before = 0;
    let after = 0;
    for (const f of files) {
      // التصغير قبل الرفع: بيوفر حوالي 80% من المساحة وبيرفع أسرع على نت ضعيف
      const small = await shrinkImage(f);
      before += f.size;
      after += small.size;
      const ext = small.name.split('.').pop()?.toLowerCase() || 'jpg';
      const path = `${orderId}/${crypto.randomUUID()}.${ext}`;
      setNote(t('جاري الرفع...', 'Uploading...'));
      const { error } = await supabase.storage.from('work-files').upload(path, small, { contentType: small.type });
      if (error) {
        setErr(error.message);
        break;
      }
      await supabase.from('work_order_photos').insert({ work_order_id: orderId, storage_path: path });
    }
    e.target.value = '';
    setBusy(false);
    if (before > after) {
      const mb = (n: number) => (n / 1048576).toFixed(1);
      setNote(`${t('تم تصغير الصور', 'Photos shrunk')}: ${mb(before)} ${t('ميجا', 'MB')} → ${mb(after)} ${t('ميجا', 'MB')} ✓`);
    } else {
      setNote('');
    }
    load();
  };

  const remove = async (p: Photo) => {
    if (!window.confirm(t('تحذف الصورة دي نهائيًا من الأمر؟', 'Delete this photo from the order for good?'))) return;
    setErr('');
    setBusy(true);
    const { error } = await supabase.from('work_order_photos').delete().eq('work_order_id', orderId).eq('storage_path', p.path);
    if (error) {
      setBusy(false);
      return setErr(error.message);
    }
    await supabase.storage.from('work-files').remove([p.path]);
    setBusy(false);
    load();
  };

  return (
    <div className="space-y-2">
      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((p) => (
            <div key={p.path} className="relative">
              <a href={p.url} target="_blank" rel="noreferrer">
                <img src={p.url} loading="lazy" className="aspect-square w-full rounded-lg object-cover" />
              </a>
              {canDelete && (
                <button onClick={() => remove(p)} disabled={busy} aria-label={t('حذف الصورة', 'Delete photo')}
                  className="absolute end-1 top-1 rounded-lg bg-navy-950/80 p-1 text-red-200 disabled:opacity-40">
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-brand/60 py-2.5 text-sm text-brand">
        <Camera size={18} />
        {busy ? t('جاري الرفع...', 'Uploading...') : t('إضافة صور', 'Add photos')}
        <input type="file" accept="image/*" multiple hidden disabled={busy} onChange={upload} />
      </label>
      {note && !err && <p className="text-xs text-brand">{note}</p>}
      {err && <p className="text-sm text-red-200">{err}</p>}
    </div>
  );
}
