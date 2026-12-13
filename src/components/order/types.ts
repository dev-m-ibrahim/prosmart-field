export interface Tech {
  id: string;
  full_name: string;
  role?: string;
}

export interface Share {
  user_id: string;
  note: string | null;
  profiles: { full_name: string } | null;
}

export interface Row {
  id: string;
  order_no: number;
  client_name: string;
  client_phone?: string | null;
  location_text: string;
  location_url?: string | null;
  details?: string | null;
  kind?: string;
  parent_order_id?: string | null;
  scheduled_at: string;
  status: string;
  archived_at?: string | null;
  team_leader_id: string | null;
  work_order_tasks: { id: string; title: string; assigned_to: string; bonus: number; status: string; tech_note: string | null }[];
  work_order_techs: {
    tech_id: string;
    arrived_at: string | null;
    acknowledged_at?: string | null;
    departed_at: string | null;
    profiles: { full_name: string } | null;
  }[];
  work_order_shares?: Share[];
}

/** رسالة أوضح لو الدالة/الجدول الجديد لسه ما اتعملش في Supabase */
export const sqlHint = (m: string, step = 'step19') =>
  /PGRST202|schema cache|Could not find the function|does not exist/i.test(m)
    ? `شغّل sql/${step}.sql في Supabase مرة واحدة وبعدين جرّب تاني.`
    : m;

export const dayStart = (d: string) => new Date(d + 'T00:00:00').getTime();
export const dayEnd = (d: string) => new Date(d + 'T23:59:59.999').getTime();
