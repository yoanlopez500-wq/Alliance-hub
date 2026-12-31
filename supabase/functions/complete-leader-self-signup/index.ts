// complete-leader-self-signup
// Public endpoint (verify_jwt=false): auto-registro de lider SIN solicitud
// ni invitacion (30 nov 2026). Reglas de Yoan: crear es libre; parecerse a
// una alianza verificada se avisa; duplicar a una verificada se impide;
// los permisos sensibles solo los da el admin al certificar.
// Crea alianza nueva o reclama una existente sin lider de panel activo,
// crea el usuario Auth + admin_users (role='alliance_leader',
// verification_status='unverified'), membresia de lider y players.
// Con compensacion (borra el Auth creado) si falla un paso posterior.
// La deteccion de duplicados vive aqui (servidor), no solo en el cliente.
//
// Requiere (migracion paralela, Fase 0): admin_users.verification_status,
// verified_by, verified_at; alliances.verification_status y slug;
// alliance_similarity_flags. La RLS real de lo blindado vive en Supabase;
// esta funcion solo crea cuentas sin certificar.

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

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ---- Normalizacion / similitud (espejo de web/src/lib/verification.ts) ----
function normalizeName(name: string): string {
  return (name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function slugify(name: string): string {
  return normalizeName(name).replace(/ /g, "-");
}
function dice(a: string, b: string): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const bg = (s: string) => {
    const out = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const ba = bg(na);
  const bb = bg(nb);
  if (ba.size === 0 || bb.size === 0) return 0;
  let inter = 0;
  ba.forEach((g) => { if (bb.has(g)) inter += 1; });
  return (2 * inter) / (ba.size + bb.size);
}

const VERIFIED_DUPLICATE_MSG =
  "Ya existe una alianza verificada con ese nombre/tag. Si eres el líder de esa alianza, reclama la alianza desde tu cuenta o contacta a un admin. Si es otra alianza, cambia el nombre o el tag.";

type AllianceRow = {
  id: string;
  name: string;
  tag: string | null;
  slug: string | null;
  verification_status: string | null;
};

Deno.serve(async (req: Request) => {
  const res = await (async (): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Método no permitido" }, 400);
  }

  let body: {
    email?: string;
    password?: string;
    displayName?: string;
    supremacyId?: number | string | null;
    discordUserId?: string;
    mode?: string;
    allianceName?: string;
    allianceTag?: string;
    allianceDescription?: string;
    discordHandle?: string;
    allianceId?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Body JSON inválido" }, 400);
  }

  // 1. Validacion de entrada
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  const displayName = (body.displayName ?? "").trim();
  const discordUserId = (body.discordUserId ?? "").trim();
  const mode = (body.mode ?? "create").trim();
  const allianceName = (body.allianceName ?? "").trim();
  const allianceTag = (body.allianceTag ?? "").trim().toUpperCase();
  const allianceDescription = (body.allianceDescription ?? "").trim();
  const discordHandle = (body.discordHandle ?? "").trim();
  const claimAllianceId = (body.allianceId ?? "").trim() || null;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ error: "Email inválido" }, 400);
  }
  if (password.length < 6) {
    return jsonResponse({ error: "La contraseña debe tener al menos 6 caracteres" }, 400);
  }
  if (!displayName || displayName.length > 50) {
    return jsonResponse({ error: "El nombre visible es obligatorio (máx. 50 caracteres)" }, 400);
  }
  if (discordUserId && !/^[0-9]{5,25}$/.test(discordUserId)) {
    return jsonResponse({ error: "ID de Discord inválido: solo números (5-25 dígitos)" }, 400);
  }
  if (mode !== "create" && mode !== "claim") {
    return jsonResponse({ error: "Modo inválido (create o claim)" }, 400);
  }
  if (mode === "create") {
    if (!allianceName || allianceName.length > 80) {
      return jsonResponse({ error: "El nombre de la alianza es obligatorio (máx. 80 caracteres)" }, 400);
    }
    if (!/^[A-Z0-9]{2,10}$/.test(allianceTag)) {
      return jsonResponse({ error: "El tag debe tener entre 2 y 10 caracteres (letras y números)" }, 400);
    }
  }
  if (mode === "claim" && !claimAllianceId) {
    return jsonResponse({ error: "Falta la alianza a reclamar" }, 400);
  }

  const supabaseAdmin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  // 2. Sesion de jugador (si la hay): el ID de Supremacy tiene que coincidir
  // con la sesion. H3 (3 dic 2026): si se declara un ID de Supremacy, la
  // sesion de jugador valida ES obligatoria — un ID declarado sin sesion ya
  // no vale para vincular la cuenta de lider. Sin ID declarado, el registro
  // sigue igual que antes (lider sin ID de juego).
  let supremacyId: number | null = null;
  if (body.supremacyId != null && body.supremacyId !== "") {
    const parsed = Number(body.supremacyId);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return jsonResponse({ error: "ID de jugador inválido. Debe ser un número positivo" }, 400);
    }
    supremacyId = parsed;
  }
  const playerAuth = req.headers.get("authorization") ?? "";
  const playerMatch = playerAuth.match(/^Player (\d+):(.+)$/);
  if (supremacyId != null && !playerMatch) {
    return jsonResponse({ error: "Para vincular un ID de Supremacy, inicia sesión como jugador con ese ID y vuelve a intentarlo." }, 401);
  }
  if (playerMatch) {
    const pid = Number(playerMatch[1]);
    const token = playerMatch[2];
    // La RPC verify_player_token es del v1 (sus nombres de argumento no
    // estan en las migraciones v2); si la llamada falla por eso, se
    // comprueba el token sellado directamente en player_tokens, que es
    // lo mismo que hacen las RPCs SQL del v2 antes de llamarla.
    let valid = false;
    const { data: rpcValid, error: validErr } = await supabaseAdmin.rpc("verify_player_token", {
      p_player_id: pid,
      p_token: token,
    });
    if (!validErr && rpcValid === true) {
      valid = true;
    } else {
      if (validErr) console.error("verify_player_token fallback (rpc error):", validErr);
      const { data: tok } = await supabaseAdmin
        .from("player_tokens")
        .select("player_id")
        .eq("token", token)
        .maybeSingle();
      valid = !!tok && Number((tok as { player_id: number }).player_id) === pid;
    }
    if (!valid) {
      return jsonResponse({ error: "Sesión de jugador inválida" }, 401);
    }
    if (supremacyId != null && supremacyId !== pid) {
      return jsonResponse({ error: "El ID de Supremacy no coincide con tu sesión de jugador" }, 403);
    }
    supremacyId = pid;
  }

  // 3. Anti-spam (no es bloqueo de creacion, es anti-basura):
  // 1 cuenta de lider por ID de Supremacy y 1 alianza por lider.
  if (supremacyId != null) {
    const { data: alreadyLeader, error: alErr } = await supabaseAdmin
      .from("admin_users")
      .select("id, alliance_id")
      .eq("supremacy_player_id", supremacyId)
      .eq("role", "alliance_leader")
      .eq("status", "active")
      .limit(1);
    if (alErr) {
      console.error("leader lookup error:", alErr);
      return jsonResponse({ error: "Error verificando cuentas de líder" }, 500);
    }
    if (alreadyLeader && alreadyLeader.length > 0) {
      return jsonResponse({ error: "Ese ID de jugador ya tiene una cuenta de líder activa" }, 409);
    }
  }
  // Email ya registrado (mismo barrido que complete-leader-signup).
  let page = 1;
  const perPage = 200;
  let emailExists = false;
  while (!emailExists) {
    const { data: usersPage, error: listError } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (listError) {
      console.error("listUsers error:", listError);
      return jsonResponse({ error: "Error verificando usuarios existentes" }, 500);
    }
    const users = usersPage?.users ?? [];
    if (users.some((u) => (u.email ?? "").toLowerCase() === email)) {
      emailExists = true;
    } else if (users.length < perPage) {
      break;
    } else {
      page += 1;
    }
  }
  if (emailExists) {
    return jsonResponse({ error: "email ya registrado" }, 409);
  }

  // 4. Deteccion de duplicados/parecidos (antes de crear).
  const { data: allAlliances, error: allErr } = await supabaseAdmin
    .from("alliances")
    .select("id, name, tag, slug, verification_status");
  if (allErr) {
    console.error("alliances lookup error:", allErr);
    return jsonResponse({ error: "Error consultando alianzas" }, 500);
  }
  const rows = (allAlliances as AllianceRow[]) ?? [];
  const normName = normalizeName(allianceName);
  const slug = slugify(allianceName);
  type Flag = { similarTo: string; level: string; reason: string };
  const flags: Flag[] = [];
  let hardDuplicate: AllianceRow | null = null;
  if (mode === "create") {
    for (const a of rows) {
      const aNorm = normalizeName(a.name);
      const aSlug = (a.slug || slugify(a.name)).toLowerCase();
      const aTag = (a.tag || "").trim().toUpperCase();
      const isVerified = a.verification_status === "verified";
      if ((normName && aNorm === normName) || (normName && aSlug === slug) || (allianceTag && aTag === allianceTag)) {
        if (isVerified) { hardDuplicate = a; break; }
        flags.push({ similarTo: a.id, level: "exact", reason: "Mismo nombre/tag que alianza no verificada" });
        continue;
      }
      if (normName && aNorm) {
        const sim = dice(normName, aNorm);
        const contains = aNorm.includes(normName) || normName.includes(aNorm);
        if (sim >= 0.85 || contains) {
          flags.push({ similarTo: a.id, level: "similar", reason: "Nombre muy parecido" });
        } else if (sim >= 0.7) {
          flags.push({ similarTo: a.id, level: "weak", reason: "Nombre parecido" });
        }
      }
    }
  }
  if (hardDuplicate) {
    console.log(`hard duplicate of verified alliance ${(hardDuplicate as AllianceRow).name}`);
    return jsonResponse({ error: VERIFIED_DUPLICATE_MSG }, 409);
  }

  // 5. Alianza destino: crear o reclamar.
  let allianceId: string;
  let allianceNameFinal = allianceName;
  if (mode === "claim") {
    const target = rows.find((a) => a.id === claimAllianceId);
    if (!target) {
      return jsonResponse({ error: "La alianza a reclamar no existe" }, 404);
    }
    const { data: panelLeader, error: plErr } = await supabaseAdmin
      .from("admin_users")
      .select("id")
      .eq("alliance_id", claimAllianceId)
      .eq("role", "alliance_leader")
      .eq("status", "active")
      .limit(1);
    if (plErr) {
      console.error("panel leader lookup error:", plErr);
      return jsonResponse({ error: "Error verificando el líder de panel" }, 500);
    }
    if (panelLeader && panelLeader.length > 0) {
      return jsonResponse({ error: "Esa alianza ya tiene un líder de panel activo. Si eres su líder, pide certificación desde tu cuenta o contacta a un admin." }, 409);
    }
    allianceId = claimAllianceId;
    allianceNameFinal = target.name;
  } else {
    const { data: created, error: createErr } = await supabaseAdmin
      .from("alliances")
      .insert({
        name: allianceName,
        tag: allianceTag,
        slug,
        description: allianceDescription || null,
        leader_id: supremacyId,
        status: "active",
        verification_status: "unverified",
      })
      .select("id")
      .single();
    if (createErr || !created) {
      console.error("alliance insert error:", createErr);
      if ((createErr as { code?: string })?.code === "23505") {
        return jsonResponse({ error: "Ese nombre o tag ya está en uso por otra alianza" }, 409);
      }
      return jsonResponse({ error: "Error creando la alianza" }, 500);
    }
    allianceId = (created as { id: string }).id;
    console.log(`alliance created: ${allianceId}`);
  }

  // 6. Asegurar fila de jugador si hay ID de Supremacy.
  if (supremacyId != null) {
    const { data: existingPlayer } = await supabaseAdmin
      .from("players")
      .select("id")
      .eq("id", supremacyId)
      .maybeSingle();
    if (!existingPlayer) {
      const { error: playerInsertError } = await supabaseAdmin
        .from("players")
        .insert({ id: supremacyId, current_username: displayName, status: "active" });
      if (playerInsertError) {
        console.error("player insert error:", playerInsertError);
        return jsonResponse({ error: "Error creando jugador" }, 500);
      }
    }
  }

  // 7. Crear usuario Auth.
  const { data: createdUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: false,
    user_metadata: { display_name: displayName },
  });
  if (createError || !createdUser?.user) {
    console.error("createUser error:", createError);
    // Si la alianza se creo en este mismo registro, se borra para no dejar
    // alianzas huerfanas sin lider (la puede volver a crear el usuario).
    if (mode === "create") {
      const { error: delErr } = await supabaseAdmin.from("alliances").delete().eq("id", allianceId);
      if (delErr) console.error("orphan alliance cleanup warning:", delErr);
    }
    const msg = (createError?.message ?? "").toLowerCase();
    if (msg.includes("already") || msg.includes("registered") || msg.includes("duplicate")) {
      return jsonResponse({ error: "email ya registrado" }, 409);
    }
    return jsonResponse({ error: "Error creando la cuenta" }, 500);
  }
  const userId = createdUser.user.id;
  console.log(`auth user created: ${userId}`);

  // Compensacion: borra el usuario Auth si falla un paso posterior.
  const compensate = async (step: string, stepError: unknown) => {
    console.error(`step '${step}' failed, rolling back user ${userId}:`, stepError);
    const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (deleteError) console.error("compensation deleteUser failed:", deleteError);
    return jsonResponse({ error: "Error completando el registro" }, 500);
  };

  // 8. Fila admin_users SIN certificar (approved_by NULL = auto-registro).
  const { error: adminInsertError } = await supabaseAdmin.from("admin_users").insert({
    id: userId,
    role: "alliance_leader",
    display_name: displayName,
    supremacy_player_id: supremacyId,
    alliance_id: allianceId,
    approved_by: null,
    approved_at: new Date().toISOString(),
    status: "active",
    verification_status: "unverified",
  });
  if (adminInsertError) {
    return await compensate("admin_users insert", adminInsertError);
  }

  // 8a. Discord opcional (mismo contrato que complete-leader-signup).
  if (discordUserId) {
    const { error: discordError } = await supabaseAdmin.from("staff_discord_links").upsert({
      admin_user_id: userId,
      discord_user_id: discordUserId,
      enabled: true,
      updated_at: new Date().toISOString(),
    }, { onConflict: "admin_user_id" });
    if (discordError) {
      return await compensate("staff_discord_links upsert", discordError);
    }
  }

  // 9. Membresia de lider + vinculo de jugador (idempotente).
  if (supremacyId != null) {
    const { error: membershipError } = await supabaseAdmin
      .from("alliance_memberships")
      .upsert(
        {
          player_id: supremacyId,
          alliance_id: allianceId,
          role: "leader",
          status: "approved",
          requested_by: "leader",
        },
        { onConflict: "player_id,alliance_id" },
      );
    if (membershipError) {
      return await compensate("membership upsert", membershipError);
    }
    const { error: linkError } = await supabaseAdmin
      .from("players")
      .update({ current_alliance_id: allianceId })
      .eq("id", supremacyId)
      .is("current_alliance_id", null);
    if (linkError) console.error("player link warning (non-fatal):", linkError);
  }

  // 10. Guardar avisos de parecido/duplicado no verificado para la cola del admin.
  // Best-effort: que falle un flag no tumbe un registro ya creado.
  for (const f of flags) {
    const { error: flagErr } = await supabaseAdmin.from("alliance_similarity_flags").insert({
      alliance_id: allianceId,
      similar_to_alliance_id: f.similarTo,
      level: f.level,
      reason: f.reason,
      status: "pending",
    });
    if (flagErr) console.error("similarity flag insert warning:", flagErr);
  }

  // 11. Auditoria (best-effort, no tumba el registro).
  try {
    await supabaseAdmin.from("admin_audit_log").insert({
      actor_id: userId,
      actor_name: displayName,
      action: "leader_self_signup",
      table_name: "alliances",
      row_id: allianceId,
      new_data: {
        mode,
        alliance_name: allianceNameFinal,
        supremacy_player_id: supremacyId,
        verification_status: "unverified",
        flags: flags.map((f) => ({ similar_to: f.similarTo, level: f.level })),
        discord_handle: discordHandle || null,
      },
    });
  } catch (e) {
    console.error("audit log warning:", e);
  }

  return jsonResponse({
    success: true,
    message: "Cuenta de líder creada. Tu alianza está sin verificar: puedes usar casi todo, pero los permisos sensibles se desbloquean cuando el admin te certifique.",
    alliance_id: allianceId,
    flags: flags.map((f) => f.level),
  }, 200);
  })();
  const origin = req.headers.get('origin');
  if (origin && ALLOWED_ORIGINS.includes(origin)) res.headers.set('Access-Control-Allow-Origin', origin);
  return res;
});
