// alliance-claims
// Public endpoint (verify_jwt=false) con auth propia: el llamante manda su
// JWT de Supabase Auth (Bearer) y aqui se valida con auth.getUser + la fila
// en admin_users. Acciones:
// - create_claim: lider (verificado o no) o staff reporta usurpacion /
//   duplicado de otra alianza. NO da permisos, solo abre el reclamo.
// - request_certification: lider no verificado pide certificacion con
//   evidencia. Subir evidencia NO desbloquea nada.
// - resolve_claim: staff resuelve un reclamo (approved/rejected/under_review).
//   Certificar es la unica via que pone verification_status='verified'.
// - certify_leader: staff certifica/rechaza directo a un lider (cola de
//   certificacion, sin reclamo previo).
// - review_flag: staff marca un parecido de alliance_similarity_flags como
//   revisado/descartado.
// Todo queda en admin_audit_log. Mientras hay un reclamo abierto, la
// certificacion y la transferencia de esa alianza quedan congeladas: eso lo
// refuerza el frontend y lo debe reforzar RLS (el coordinador de Supabase);
// esta funcion no certifica ni transfiere una alianza con reclamo abierto.
//
// Requiere (migracion paralela, Fase 0/3): alliance_claims,
// alliance_similarity_flags, admin_users.verification_status, verified_by,
// verified_at, alliances.verification_status.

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
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

type AdminRow = { id: string; role: string; alliance_id: string | null; status: string; display_name: string | null };

async function getCaller(supabaseAdmin: ReturnType<typeof createClient>, req: Request): Promise<{ userId: string; admin: AdminRow } | { error: Response }> {
  const auth = req.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer (.+)$/);
  if (!m) return { error: json({ error: "Falta sesión de admin" }, 401) };
  const { data: userData, error: userErr } = await supabaseAdmin.auth.getUser(m[1]);
  if (userErr || !userData?.user) {
    return { error: json({ error: "Sesión inválida" }, 401) };
  }
  const { data: admin, error: adminErr } = await supabaseAdmin
    .from("admin_users")
    .select("id, role, alliance_id, status, display_name")
    .eq("id", userData.user.id)
    .eq("status", "active")
    .maybeSingle();
  if (adminErr || !admin) {
    return { error: json({ error: "Sin cuenta de admin activa" }, 403) };
  }
  return { userId: userData.user.id, admin: admin as AdminRow };
}

function isStaff(admin: AdminRow): boolean {
  return admin.role === "superadmin" || admin.role === "event_admin";
}

async function audit(
  supabaseAdmin: ReturnType<typeof createClient>,
  entry: { actorId: string; actorName: string | null; action: string; table: string; rowId: string; oldData?: unknown; newData?: unknown },
) {
  try {
    await supabaseAdmin.from("admin_audit_log").insert({
      actor_id: entry.actorId,
      actor_name: entry.actorName,
      action: entry.action,
      table_name: entry.table,
      row_id: entry.rowId,
      old_data: entry.oldData ?? null,
      new_data: entry.newData ?? null,
    });
  } catch (e) {
    console.error("audit warning:", e);
  }
}

Deno.serve(async (req: Request) => {
  const res = await (async (): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 400);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Body JSON inválido" }, 400);
  }
  const action = String(body.action ?? "");

  const supabaseAdmin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  const caller = await getCaller(supabaseAdmin, req);
  if ("error" in caller) return caller.error;
  const { userId, admin } = caller;

  // ---- create_claim: reportar usurpacion / duplicado ----
  if (action === "create_claim") {
    const type = String(body.type ?? "");
    const targetAllianceId = String(body.target_alliance_id ?? "");
    const notes = String(body.notes ?? "").trim();
    const evidenceUrls = Array.isArray(body.evidence_urls)
      ? (body.evidence_urls as unknown[]).map(String).filter((u) => u.startsWith("https://")).slice(0, 8)
      : [];
    if (type !== "usurpation" && type !== "duplicate") {
      return json({ error: "Tipo de reclamo inválido" }, 400);
    }
    if (!targetAllianceId) return json({ error: "Falta la alianza reclamada" }, 400);
    // El reclamante tiene que ser lider de su alianza (o staff). Un lider
    // solo puede reclamar en nombre de SU alianza.
    const claimantAllianceId = isStaff(admin)
      ? String(body.claimant_alliance_id ?? admin.alliance_id ?? "")
      : (admin.alliance_id ?? "");
    if (!claimantAllianceId) return json({ error: "Tu cuenta no tiene alianza asociada" }, 403);
    if (claimantAllianceId === targetAllianceId) {
      return json({ error: "No puedes reclamar tu propia alianza" }, 400);
    }
    const { data: target, error: targetErr } = await supabaseAdmin
      .from("alliances").select("id").eq("id", targetAllianceId).maybeSingle();
    if (targetErr || !target) return json({ error: "La alianza reclamada no existe" }, 404);
    // Un reclamo abierto igual no se duplica.
    const { data: existing } = await supabaseAdmin
      .from("alliance_claims")
      .select("id")
      .eq("claimant_alliance_id", claimantAllianceId)
      .eq("target_alliance_id", targetAllianceId)
      .eq("type", type)
      .in("status", ["open", "under_review"])
      .limit(1);
    if (existing && existing.length > 0) {
      return json({ error: "Ya hay un reclamo abierto por esto" }, 409);
    }
    const { data: claim, error: insErr } = await supabaseAdmin
      .from("alliance_claims")
      .insert({
        claimant_alliance_id: claimantAllianceId,
        target_alliance_id: targetAllianceId,
        claimant_user_id: userId,
        type,
        status: "open",
        evidence_urls: evidenceUrls,
        notes: notes || null,
      })
      .select("id")
      .single();
    if (insErr || !claim) {
      console.error("claim insert error:", insErr);
      return json({ error: "Error creando el reclamo" }, 500);
    }
    await audit(supabaseAdmin, {
      actorId: userId, actorName: admin.display_name, action: "alliance_claim_created",
      table: "alliance_claims", rowId: (claim as { id: string }).id,
      newData: { type, claimant_alliance_id: claimantAllianceId, target_alliance_id: targetAllianceId },
    });
    return json({ success: true, claim_id: (claim as { id: string }).id }, 200);
  }

  // ---- request_certification: pedir certificacion con evidencia ----
  if (action === "request_certification") {
    if (admin.role !== "alliance_leader" || !admin.alliance_id) {
      return json({ error: "Solo un líder de alianza puede pedir certificación" }, 403);
    }
    const notes = String(body.notes ?? "").trim();
    const evidenceUrls = Array.isArray(body.evidence_urls)
      ? (body.evidence_urls as unknown[]).map(String).filter((u) => u.startsWith("https://")).slice(0, 8)
      : [];
    const { data: existing } = await supabaseAdmin
      .from("alliance_claims")
      .select("id")
      .eq("claimant_alliance_id", admin.alliance_id)
      .eq("type", "certification")
      .in("status", ["open", "under_review"])
      .limit(1);
    if (existing && existing.length > 0) {
      return json({ error: "Ya tienes una solicitud de certificación abierta" }, 409);
    }
    const { data: claim, error: insErr } = await supabaseAdmin
      .from("alliance_claims")
      .insert({
        claimant_alliance_id: admin.alliance_id,
        target_alliance_id: admin.alliance_id,
        claimant_user_id: userId,
        type: "certification",
        status: "open",
        evidence_urls: evidenceUrls,
        notes: notes || null,
      })
      .select("id")
      .single();
    if (insErr || !claim) {
      console.error("certification claim insert error:", insErr);
      return json({ error: "Error creando la solicitud de certificación" }, 500);
    }
    await audit(supabaseAdmin, {
      actorId: userId, actorName: admin.display_name, action: "certification_requested",
      table: "alliance_claims", rowId: (claim as { id: string }).id,
      newData: { alliance_id: admin.alliance_id, evidence_count: evidenceUrls.length },
    });
    return json({ success: true, claim_id: (claim as { id: string }).id }, 200);
  }

  // ---- resolve_claim: staff resuelve un reclamo ----
  if (action === "resolve_claim") {
    if (!isStaff(admin)) return json({ error: "Solo staff puede resolver reclamos" }, 403);
    const claimId = String(body.claim_id ?? "");
    const decision = String(body.decision ?? "");
    const resolution = String(body.resolution ?? "").trim();
    if (!claimId) return json({ error: "Falta el reclamo" }, 400);
    if (decision !== "approved" && decision !== "rejected" && decision !== "under_review") {
      return json({ error: "Decisión inválida" }, 400);
    }
    const { data: claim, error: claimErr } = await supabaseAdmin
      .from("alliance_claims")
      .select("id, claimant_alliance_id, target_alliance_id, claimant_user_id, type, status")
      .eq("id", claimId)
      .maybeSingle();
    if (claimErr || !claim) return json({ error: "Reclamo no encontrado" }, 404);
    const c = claim as { id: string; claimant_alliance_id: string; target_alliance_id: string; claimant_user_id: string; type: string; status: string };
    if (c.status !== "open" && c.status !== "under_review") {
      return json({ error: "Ese reclamo ya está resuelto" }, 409);
    }
    const newStatus = decision === "under_review" ? "under_review" : decision === "approved" ? "approved" : "rejected";
    const { error: updErr } = await supabaseAdmin
      .from("alliance_claims")
      .update({ status: newStatus, reviewed_by: userId, reviewed_at: new Date().toISOString(), resolution: resolution || null })
      .eq("id", claimId);
    if (updErr) {
      console.error("claim resolve error:", updErr);
      return json({ error: "Error resolviendo el reclamo" }, 500);
    }
    // Efecto de certificar: solo cuando el reclamo ES de certificacion y se
    // aprueba. Un reclamo de usurpacion aprobado NO da permisos ni suspende
    // solo: el admin actua aparte (suspender cuenta, renombrar, avisar).
    if (c.type === "certification" && decision === "approved") {
      // Congelado si hay reclamo abierto contra esa alianza: no se certifica
      // mientras otra disputa siga abierta.
      const { data: openClaims } = await supabaseAdmin
        .from("alliance_claims")
        .select("id")
        .eq("target_alliance_id", c.target_alliance_id)
        .neq("id", claimId)
        .in("status", ["open", "under_review"])
        .limit(1);
      if (openClaims && openClaims.length > 0) {
        return json({ error: "Hay otro reclamo abierto contra esa alianza: resuélvelo antes de certificar" }, 409);
      }
      const { error: certErr } = await supabaseAdmin
        .from("admin_users")
        .update({ verification_status: "verified", verified_by: userId, verified_at: new Date().toISOString() })
        .eq("id", c.claimant_user_id);
      if (certErr) {
        console.error("certify error:", certErr);
        return json({ error: "Error certificando al líder" }, 500);
      }
      const { error: allErr } = await supabaseAdmin
        .from("alliances")
        .update({ verification_status: "verified" })
        .eq("id", c.target_alliance_id);
      if (allErr) console.error("alliance verify warning:", allErr);
    }
    if (c.type === "certification" && decision === "rejected") {
      const { error: rejErr } = await supabaseAdmin
        .from("admin_users")
        .update({ verification_status: "rejected" })
        .eq("id", c.claimant_user_id);
      if (rejErr) console.error("certification reject warning:", rejErr);
    }
    // Si se resuelve un parecido, marcar sus flags como revisados.
    if (c.type === "usurpation" || c.type === "duplicate") {
      await supabaseAdmin
        .from("alliance_similarity_flags")
        .update({ status: "reviewed", reviewed_by: userId, reviewed_at: new Date().toISOString() })
        .eq("alliance_id", c.target_alliance_id)
        .eq("similar_to_alliance_id", c.claimant_alliance_id)
        .eq("status", "pending");
      await supabaseAdmin
        .from("alliance_similarity_flags")
        .update({ status: "reviewed", reviewed_by: userId, reviewed_at: new Date().toISOString() })
        .eq("alliance_id", c.claimant_alliance_id)
        .eq("similar_to_alliance_id", c.target_alliance_id)
        .eq("status", "pending");
    }
    await audit(supabaseAdmin, {
      actorId: userId, actorName: admin.display_name, action: "alliance_claim_resolved",
      table: "alliance_claims", rowId: claimId,
      oldData: { type: c.type, status: c.status },
      newData: { decision, resolution: resolution || null },
    });
    return json({ success: true, status: newStatus }, 200);
  }

  // ---- certify_leader: staff certifica/rechaza directo (sin reclamo) ----
  if (action === "certify_leader") {
    if (!isStaff(admin)) return json({ error: "Solo staff puede certificar" }, 403);
    const allianceId = String(body.alliance_id ?? "");
    const targetUserId = String(body.admin_user_id ?? "");
    const decision = String(body.decision ?? "");
    const notes = String(body.notes ?? "").trim();
    if (!allianceId || !targetUserId) return json({ error: "Faltan alianza o líder" }, 400);
    if (decision !== "verified" && decision !== "rejected") {
      return json({ error: "Decisión inválida" }, 400);
    }
    const { data: target, error: targetErr } = await supabaseAdmin
      .from("admin_users")
      .select("id, verification_status")
      .eq("id", targetUserId)
      .eq("alliance_id", allianceId)
      .eq("role", "alliance_leader")
      .maybeSingle();
    if (targetErr || !target) return json({ error: "Líder no encontrado en esa alianza" }, 404);
    if (decision === "verified") {
      const { data: openClaims } = await supabaseAdmin
        .from("alliance_claims")
        .select("id")
        .eq("target_alliance_id", allianceId)
        .in("status", ["open", "under_review"])
        .limit(1);
      if (openClaims && openClaims.length > 0) {
        return json({ error: "Hay un reclamo abierto contra esa alianza: resuélvelo antes de certificar" }, 409);
      }
    }
    const { error: updErr } = await supabaseAdmin
      .from("admin_users")
      .update({
        verification_status: decision,
        verified_by: decision === "verified" ? userId : null,
        verified_at: decision === "verified" ? new Date().toISOString() : null,
      })
      .eq("id", targetUserId);
    if (updErr) {
      console.error("certify_leader error:", updErr);
      return json({ error: "Error actualizando la certificación" }, 500);
    }
    if (decision === "verified") {
      const { error: allErr } = await supabaseAdmin
        .from("alliances")
        .update({ verification_status: "verified" })
        .eq("id", allianceId);
      if (allErr) console.error("alliance verify warning:", allErr);
    }
    await audit(supabaseAdmin, {
      actorId: userId, actorName: admin.display_name, action: "leader_certification",
      table: "admin_users", rowId: targetUserId,
      oldData: { verification_status: (target as { verification_status: string }).verification_status },
      newData: { verification_status: decision, alliance_id: allianceId, notes: notes || null },
    });
    return json({ success: true, verification_status: decision }, 200);
  }

  // ---- review_flag: staff revisa/descarta un parecido ----
  if (action === "review_flag") {
    if (!isStaff(admin)) return json({ error: "Solo staff puede revisar parecidos" }, 403);
    const flagId = String(body.flag_id ?? "");
    const decision = String(body.decision ?? "");
    if (!flagId) return json({ error: "Falta el parecido" }, 400);
    if (decision !== "reviewed" && decision !== "dismissed") {
      return json({ error: "Decisión inválida" }, 400);
    }
    const { error: updErr } = await supabaseAdmin
      .from("alliance_similarity_flags")
      .update({ status: decision, reviewed_by: userId, reviewed_at: new Date().toISOString() })
      .eq("id", flagId);
    if (updErr) {
      console.error("review_flag error:", updErr);
      return json({ error: "Error revisando el parecido" }, 500);
    }
    await audit(supabaseAdmin, {
      actorId: userId, actorName: admin.display_name, action: "similarity_flag_reviewed",
      table: "alliance_similarity_flags", rowId: flagId,
      newData: { status: decision },
    });
    return json({ success: true }, 200);
  }

  return json({ error: "Acción no reconocida" }, 400);
  })();
  const origin = req.headers.get('origin');
  if (origin && ALLOWED_ORIGINS.includes(origin)) res.headers.set('Access-Control-Allow-Origin', origin);
  return res;
});
