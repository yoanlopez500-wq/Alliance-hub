// officer-signup
// Alta de OFICIALES como usuarios Auth (decision del usuario): el lider genera
// un codigo de invitacion (admin_invites, role='officer', su alliance_id y
// player_id vinculados); el oficial entra con el codigo + email + password y
// esta funcion crea su cuenta auth y su fila en alliance_officers, vinculada
// por auth_user_id. Asi RLS (is_alliance_manager) lo reconoce sin backend propio.
// Con compensacion: si falla el insert, borra el usuario auth creado.
//
// Auto-registro (30 nov 2026): tambien acepta role='co_leader' en el codigo
// (antes lo rechazaba) y acepta un nombramiento directo sin codigo
// (nominationId): el lider nombra a un miembro ya aprobado desde su panel
// (alliance_officers con auth_user_id NULL, is_active=false) y el miembro lo
// acepta desde su cuenta; aqui se crea su Auth y se vincula auth_user_id.
// Sin auth_user_id no hay permisos: nombrar sin aceptar es solo un titulo.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://alliancehub.app',
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
// L2 (3 dic 2026): CORS ya no es '*'. Solo estos origenes; el resto recibe
// el origen por defecto (alliancehub.app) y el wrapper de Deno.serve lo ajusta
// al origen de la peticion cuando esta en la lista.
const ALLOWED_ORIGINS = [
  'https://alliancehub.app',
  'https://tactics.alliancehub.app',
  'http://localhost:5173',
  'http://localhost:3000',
];

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const DEFAULT_OFFICER_PERMS = {
  manage_members: true, create_matches: true, view_strikes: true, view_reports: true,
};

Deno.serve(async (req: Request) => {
  const res = await (async (): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Metodo no permitido" }, 400);

  let body: { email?: string; password?: string; inviteCode?: string; displayName?: string; nominationId?: string };
  try { body = await req.json(); } catch { return json({ error: "Body JSON invalido" }, 400); }

  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  const displayName = (body.displayName ?? "").trim();
  const inviteCode = (body.inviteCode ?? "").trim().toUpperCase();
  const nominationId = (body.nominationId ?? "").trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Email invalido" }, 400);
  if (password.length < 6) return json({ error: "La contrasena debe tener al menos 6 caracteres" }, 400);
  // Nombre visible obligatorio: nunca se usa el email como nombre visible.
  if (!displayName) return json({ error: "El nombre visible es obligatorio" }, 400);
  if (!nominationId && !/^AH[A-Z0-9]{6,10}$/.test(inviteCode)) {
    return json({ error: "Formato de codigo de invitacion invalido" }, 400);
  }

  const supabaseAdmin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  // 1) Origen: codigo de invitacion (officer o co_leader) o nombramiento
  // directo del lider (sin codigo). En ambos casos queda alliance_id,
  // player_id y role fijados por el servidor, nunca por el cliente.
  let allianceId: string;
  let playerId: number;
  let role: "officer" | "co_leader";
  let inviteId: string | null = null;
  let isNomination = false;

  if (nominationId) {
    const { data: nom, error: nomErr } = await supabaseAdmin
      .from("alliance_officers")
      .select("id, alliance_id, player_id, role, auth_user_id, is_active")
      .eq("id", nominationId)
      .maybeSingle();
    if (nomErr) return json({ error: "Error consultando el nombramiento" }, 500);
    if (!nom) return json({ error: "Nombramiento no encontrado" }, 404);
    const n = nom as { id: string; alliance_id: string; player_id: number; role: string; auth_user_id: string | null; is_active: boolean };
    if (n.auth_user_id) return json({ error: "Ese nombramiento ya fue aceptado" }, 409);
    if (n.is_active) return json({ error: "Ese nombramiento ya no está pendiente" }, 409);
    if (n.role !== "officer" && n.role !== "co_leader") {
      return json({ error: "Rol de nombramiento inválido" }, 400);
    }
    allianceId = n.alliance_id;
    playerId = n.player_id;
    role = n.role as "officer" | "co_leader";
    isNomination = true;
  } else {
    const { data: invite, error: invErr } = await supabaseAdmin
      .from("admin_invites")
      .select("id, code, role, alliance_id, player_id, used, expires_at")
      .eq("code", inviteCode).eq("used", false).maybeSingle();
    if (invErr) return json({ error: "Error consultando la invitacion" }, 500);
    if (!invite) return json({ error: "Codigo de invitacion invalido o ya usado" }, 400);
    // Antes solo 'officer': el co_leader se rechazaba (bug). Ambos valen;
    // el rol de permisos lo fija el codigo, no el que se registra.
    if (invite.role !== "officer" && invite.role !== "co_leader") {
      return json({ error: "Este codigo no es de oficial o co-lider" }, 400);
    }
    if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
      return json({ error: "Codigo de invitacion expirado" }, 400);
    }
    if (!invite.alliance_id || !invite.player_id) {
      return json({ error: "Invitacion invalida: falta alianza o jugador vinculado" }, 400);
    }
    allianceId = invite.alliance_id;
    playerId = invite.player_id;
    role = invite.role as "officer" | "co_leader";
    inviteId = invite.id;
  }

  // H3 (3 dic 2026): si quien se registra trae sesion de jugador (header
  // Player pid:token), tiene que ser el jugador al que va dirigido el codigo
  // o el nombramiento. Sin sesion, el flujo sigue igual que antes: el codigo
  // del lider es la prueba. Nunca se pide contrasena ni se cambia el flujo.
  const officerPlayerAuth = req.headers.get("authorization") ?? "";
  const officerPlayerMatch = officerPlayerAuth.match(/^Player (\d+):(.+)$/);
  if (officerPlayerMatch) {
    const pid = Number(officerPlayerMatch[1]);
    const ptoken = officerPlayerMatch[2];
    const { data: tok } = await supabaseAdmin
      .from("player_tokens")
      .select("player_id")
      .eq("token", ptoken)
      .maybeSingle();
    if (!tok || Number((tok as { player_id: number }).player_id) !== pid || pid !== playerId) {
      return json({ error: "La sesión de jugador no coincide con el jugador de esta invitación" }, 403);
    }
  }

  // 2) Crear usuario auth (email_confirm: entra directo)
  const { data: created, error: userErr } = await supabaseAdmin.auth.admin.createUser({
    email, password, email_confirm: false,
    user_metadata: { display_name: displayName || email.split("@")[0] },
  });
  if (userErr || !created.user) {
    const msg = (userErr?.message ?? "").toLowerCase();
    if (msg.includes("already") || msg.includes("registered")) {
      return json({ error: "Ese email ya tiene cuenta, inicia sesion." }, 409);
    }
    return json({ error: userErr?.message ?? "Error creando la cuenta" }, 500);
  }
  const userId = created.user.id;

  const compensate = async (step: string, stepError: unknown) => {
    console.error(`step '${step}' failed, rolling back user ${userId}:`, stepError);
    await supabaseAdmin.auth.admin.deleteUser(userId);
  };

  // 3) Vincular: con nombramiento se actualiza la fila pendiente (titulo y
  // rol ya los puso el lider); con codigo se crea la fila.
  if (isNomination) {
    const { error: linkErr } = await supabaseAdmin.from("alliance_officers").update({
      auth_user_id: userId,
      is_active: true,
    }).eq("id", nominationId).is("auth_user_id", null);
    if (linkErr) {
      await compensate("nomination link", linkErr);
      return json({ error: linkErr.message }, 500);
    }
  } else {
    const { error: offErr } = await supabaseAdmin.from("alliance_officers").insert({
      alliance_id: allianceId,
      player_id: playerId,
      auth_user_id: userId,
      role,
      permissions: DEFAULT_OFFICER_PERMS,
      is_active: true,
    });
    if (offErr) {
      await compensate("officer insert", offErr);
      if (offErr.code === "23505") return json({ error: "Este jugador ya es oficial activo" }, 409);
      return json({ error: offErr.message }, 500);
    }
    // 4) Marcar invitacion usada
    await supabaseAdmin.from("admin_invites")
      .update({ used: true, used_at: new Date().toISOString() })
      .eq("id", inviteId);
  }

  // 5) Auditoria: el nombramiento/aceptacion queda registrado.
  try {
    await supabaseAdmin.from("admin_audit_log").insert({
      actor_id: userId,
      actor_name: displayName,
      action: isNomination ? "officer_nomination_accepted" : "officer_signup",
      table_name: "alliance_officers",
      row_id: String(playerId),
      new_data: { alliance_id: allianceId, player_id: playerId, role, via: isNomination ? "nomination" : "invite" },
    });
  } catch (e) { console.error("audit warning:", e); }

  return json({ ok: true, userId }, 200);
  })();
  const origin = req.headers.get('origin');
  if (origin && ALLOWED_ORIGINS.includes(origin)) res.headers.set('Access-Control-Allow-Origin', origin);
  return res;
});
