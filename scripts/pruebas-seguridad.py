#!/usr/bin/env python3
"""Batería de regresión de seguridad AllianceHub (solo lectura, sin datos reales).
Uso: SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=<anon pública> python3 scripts/pruebas-seguridad.py
En CI usa los secretos VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY ya existentes.
No crea cuentas ni escribe nada. Falla (exit 1) si una tabla sensible devuelve filas,
una función admin deja de rechazar o una función revocada a anon vuelve a ser ejecutable.
"""
import json, os, subprocess, sys
BASE = (os.environ.get("SUPABASE_URL") or os.environ["VITE_SUPABASE_URL"]).rstrip("/")
ANON = os.environ.get("SUPABASE_ANON_KEY") or os.environ["VITE_SUPABASE_ANON_KEY"]
TOKENS = [("anon", ANON)] + ([("auth-sin-rol", os.environ["TEST_USER_TOKEN"])] if os.getenv("TEST_USER_TOKEN") else [])
SENSITIVE = ["admin_users","admin_invites","admin_audit_log","census_players","census_strikes",
 "census_form_submissions","census_invites","census_personal_links","matches","player_tokens",
 "push_subscriptions","discord_config","alliance_discord","notif_deliveries","direct_messages","chat_messages",
 "alliance_leader_requests","match_responsibles","discord_installations"]
FAKE = "00000000-0000-0000-0000-000000000001"
RPC_DENY = [("match_admin_credentials",{"p_match_id":FAKE}),("notif_admin_deliveries",{"p_limit":1}),
 ("discord_unlink",{"p_alliance_id":FAKE}),("census_upsert_campaign",{"p_id":FAKE,"p_section":FAKE,"p_message":"x","p_image_url":None,"p_is_active":False,"p_name":"x"})]
# Revocadas a anon el 31 dic 2026 (migración 20261231_auditoria_funciones_anon.sql):
# anon debe recibir permission denied (401/403), no un error de negocio.
RPC_REVOKED_ANON = [("rate_limit_check",{"p_key":"ci-probe","p_max":1,"p_window_seconds":60}),
 ("admin_create_case",{"p_match_id":FAKE,"p_accused_player_id":1,"p_conduct":"x","p_category":"x","p_rule_ref":"x","p_facts":"x","p_referee_name":"x","p_reporter_name":"x","p_confidential":False,"p_open_defense":False}),
 ("purge_expired_match_requests",{}),("ah_expire_sanctions",{})]
def req(method,path,token,body=None):
    cmd=["curl","-s","-w","\n%{http_code}","-X",method,BASE+path,"-H","apikey: "+ANON,"-H","Authorization: Bearer "+token]
    if body is not None:cmd+=["-H","Content-Type: application/json","-d",json.dumps(body)]
    out=subprocess.run(cmd,capture_output=True,text=True,timeout=60)
    raw,_,code=out.stdout.rpartition("\n")
    try:return int(code),json.loads(raw or "null")
    except:return int(code or 0),raw
fails=0
for who,token in TOKENS:
    for t in SENSITIVE:
        s,b=req("GET",f"/rest/v1/{t}?select=*&limit=1",token)
        ok = not (isinstance(b,list) and len(b)>0)
        print(("OK " if ok else "FALLO ")+f"{who} GET {t} -> {s} filas={len(b) if isinstance(b,list) else '-'}")
        fails+=0 if ok else 1
    for fn,body in RPC_DENY:
        s,b=req("POST",f"/rest/v1/rpc/{fn}",token,body)
        ok=s>=400
        print(("OK " if ok else "FALLO ")+f"{who} RPC {fn} -> {s}")
        fails+=0 if ok else 1
for fn,body in RPC_REVOKED_ANON:
    s,b=req("POST",f"/rest/v1/rpc/{fn}",ANON,body)
    ok=s in (401,403)
    print(("OK " if ok else "FALLO ")+f"anon RPC revocada {fn} -> {s}")
    fails+=0 if ok else 1
print("RESULTADO:", "TODO OK" if not fails else f"{fails} FALLOS")
sys.exit(1 if fails else 0)
