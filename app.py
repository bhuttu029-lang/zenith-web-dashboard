import os
import time
import secrets
from functools import wraps
from urllib.parse import urlencode

import requests
from dotenv import load_dotenv
from flask import (
    Flask,
    abort,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)

load_dotenv()

app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET_KEY", secrets.token_hex(32))

# ==========================================
# CONFIGURATION
# ==========================================
DISCORD_CLIENT_ID = os.getenv("DISCORD_CLIENT_ID", "")
DISCORD_CLIENT_SECRET = os.getenv("DISCORD_CLIENT_SECRET", "")
DISCORD_REDIRECT_URI = os.getenv("DISCORD_REDIRECT_URI", "http://localhost:5000/callback")
DISCORD_BOT_TOKEN = os.getenv("DISCORD_BOT_TOKEN", "")
DISCORD_API_BASE = "https://discord.com/api/v10"

OWNER_ID = str(os.getenv("OWNER_ID", "1304013684577665074"))
ADMIN_SECRET_KEY = os.getenv("ADMIN_SECRET_KEY", "zenith-master-key")

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")
supabase_client = None

if SUPABASE_URL and SUPABASE_KEY:
    try:
        from supabase import create_client
        supabase_client = create_client(SUPABASE_URL, SUPABASE_KEY)
        print("[WEB] Supabase connected successfully.")
    except Exception as e:
        print(f"[WEB] Supabase connection failed: {e}")

# In-memory fallback store when Supabase is not configured (e.g. local UI preview)
LOCAL_STORE = {
    "maintenance_mode": False,
    "custom_commands": {},
    "custom_responders": {},
    "antinuke_configs": {},
    "owners": [OWNER_ID],
    "blacklist": [],
    "ignored": {},
    "moods": {},
}


# ==========================================
# AUTHENTICATION HELPERS
# ==========================================
def login_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if "user" not in session:
            if request.path.startswith("/api/"):
                return jsonify({"error": "Unauthorized"}), 401
            return redirect(url_for("index"))
        return f(*args, **kwargs)
    return decorated


def owner_required(f):
    """Strictly gates the secret admin panel. Returns 404 to non-owners so it stays hidden."""
    @wraps(f)
    def decorated(*args, **kwargs):
        user = session.get("user")
        if not user or str(user.get("id")) != OWNER_ID:
            abort(404)
        return f(*args, **kwargs)
    return decorated


def user_can_manage_guild(guild_id: str) -> bool:
    user = session.get("user")
    if not user:
        return False
    if str(user.get("id")) == OWNER_ID:
        return True
    guilds = session.get("guilds", [])
    for g in guilds:
        if str(g.get("id")) == str(guild_id):
            perms = int(g.get("permissions", 0))
            # Administrator (0x8) or Manage Guild (0x20)
            if g.get("owner") or (perms & 0x8) or (perms & 0x20):
                return True
    return False


def get_bot_stats():
    """Fetch live bot profile and guild list using DISCORD_BOT_TOKEN."""
    if not DISCORD_BOT_TOKEN:
        return {"online": False, "username": "Zenith", "avatar_url": None, "guild_count": 0, "member_count": 0, "guild_ids": set()}
    headers = {"Authorization": f"Bot {DISCORD_BOT_TOKEN}"}
    try:
        me_resp = requests.get(f"{DISCORD_API_BASE}/users/@me", headers=headers, timeout=6)
        guilds_resp = requests.get(f"{DISCORD_API_BASE}/users/@me/guilds?with_counts=true", headers=headers, timeout=6)
        me = me_resp.json() if me_resp.status_code == 200 else {}
        bot_guilds = guilds_resp.json() if guilds_resp.status_code == 200 and isinstance(guilds_resp.json(), list) else []
        avatar_url = f"https://cdn.discordapp.com/avatars/{me['id']}/{me['avatar']}.png" if me.get("id") and me.get("avatar") else None
        total_members = sum(g.get("approximate_member_count", 0) for g in bot_guilds)
        return {
            "online": me_resp.status_code == 200,
            "username": me.get("username", "Zenith"),
            "avatar_url": avatar_url,
            "guild_count": len(bot_guilds),
            "member_count": total_members,
            "guild_ids": {str(g["id"]) for g in bot_guilds},
        }
    except Exception as e:
        print(f"[BOT STATS] Error: {e}")
        return {"online": False, "username": "Zenith", "avatar_url": None, "guild_count": 0, "member_count": 0, "guild_ids": set()}


# ==========================================
# PUBLIC & OAUTH2 ROUTES
# ==========================================
@app.route("/")
def index():
    user = session.get("user")
    bot_stats = get_bot_stats()
    return render_template("index.html", user=user, bot_stats=bot_stats)


@app.route("/login")
def login():
    if not DISCORD_CLIENT_ID or not DISCORD_CLIENT_SECRET:
        return "Discord OAuth2 is not configured. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET.", 500
    state = secrets.token_urlsafe(16)
    session["oauth_state"] = state
    params = {
        "client_id": DISCORD_CLIENT_ID,
        "redirect_uri": DISCORD_REDIRECT_URI,
        "response_type": "code",
        "scope": "identify guilds",
        "state": state,
    }
    return redirect(f"https://discord.com/oauth2/authorize?{urlencode(params)}")


@app.route("/callback")
def callback():
    if request.args.get("state") != session.get("oauth_state"):
        return "Invalid OAuth state", 400

    code = request.args.get("code")
    if not code:
        return redirect(url_for("index"))

    token_resp = requests.post(
        f"{DISCORD_API_BASE}/oauth2/token",
        data={
            "client_id": DISCORD_CLIENT_ID,
            "client_secret": DISCORD_CLIENT_SECRET,
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": DISCORD_REDIRECT_URI,
        },
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        timeout=10,
    )
    if token_resp.status_code != 200:
        return f"Discord OAuth failed: {token_resp.text}", 400

    access_token = token_resp.json().get("access_token")
    auth_headers = {"Authorization": f"Bearer {access_token}"}

    user_resp = requests.get(f"{DISCORD_API_BASE}/users/@me", headers=auth_headers, timeout=10)
    guilds_resp = requests.get(f"{DISCORD_API_BASE}/users/@me/guilds", headers=auth_headers, timeout=10)

    if user_resp.status_code != 200:
        return "Failed to fetch Discord user profile", 400

    session["user"] = user_resp.json()
    session["guilds"] = guilds_resp.json() if guilds_resp.status_code == 200 else []
    return redirect(url_for("dashboard"))


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("index"))


@app.route("/privacy")
def privacy():
    return render_template("policy.html", page="privacy", user=session.get("user"))


@app.route("/policy")
def policy():
    return render_template("policy.html", page="system", user=session.get("user"))


# ==========================================
# USER DASHBOARD
# ==========================================
@app.route("/dashboard")
@login_required
def dashboard():
    user = session["user"]
    all_guilds = session.get("guilds", [])
    bot_stats = get_bot_stats()
    bot_guild_ids = bot_stats["guild_ids"]

    manageable_guilds = []
    for g in all_guilds:
        perms = int(g.get("permissions", 0))
        is_guild_owner = bool(g.get("owner"))
        is_admin = bool(perms & 0x8)
        is_manage_server = bool(perms & 0x20)
        if is_guild_owner or is_admin or is_manage_server:
            role_label = "Owner" if is_guild_owner else ("Administrator" if is_admin else "Manage Server")
            manageable_guilds.append({
                "id": g["id"],
                "name": g["name"],
                "icon": g.get("icon"),
                "role_label": role_label,
                "bot_present": (str(g["id"]) in bot_guild_ids) if DISCORD_BOT_TOKEN else True,
            })

    # Sort so servers where the bot is present appear first
    manageable_guilds.sort(key=lambda x: (not x["bot_present"], x["name"].lower()))
    is_owner = str(user.get("id")) == OWNER_ID
    return render_template(
        "dashboard.html",
        user=user,
        guilds=manageable_guilds,
        bot_stats=bot_stats,
        client_id=DISCORD_CLIENT_ID,
        is_owner=is_owner,
    )


# ==========================================
# USER DASHBOARD API ENDPOINTS
# ==========================================
@app.route("/api/guild/<guild_id>/overview", methods=["GET"])
@login_required
def api_guild_overview(guild_id):
    if not user_can_manage_guild(guild_id):
        return jsonify({"error": "Forbidden"}), 403

    commands_count = 0
    responders_count = 0
    antinuke_enabled = False
    leaderboard = []

    if supabase_client:
        try:
            cmds = supabase_client.table("server_custom_commands").select("command_name").eq("guild_id", str(guild_id)).execute()
            commands_count = len(cmds.data or [])
            resps = supabase_client.table("server_custom_responders").select("keyword").eq("guild_id", str(guild_id)).execute()
            responders_count = len(resps.data or [])
            an = supabase_client.table("guild_configs").select("enabled").eq("guild_id", int(guild_id)).execute()
            if an.data:
                antinuke_enabled = an.data[0].get("enabled", False)
            lb = supabase_client.table("user_message_stats").select("user_id,total_messages,weekly_messages").eq("guild_id", str(guild_id)).order("total_messages", desc=True).limit(10).execute()
            leaderboard = lb.data or []
        except Exception as e:
            print(f"[API] Overview error: {e}")
    else:
        commands_count = len(LOCAL_STORE["custom_commands"].get(guild_id, []))
        responders_count = len(LOCAL_STORE["custom_responders"].get(guild_id, []))
        antinuke_enabled = LOCAL_STORE["antinuke_configs"].get(guild_id, {}).get("enabled", False)

    return jsonify({
        "commands_count": commands_count,
        "responders_count": responders_count,
        "antinuke_enabled": antinuke_enabled,
        "leaderboard": leaderboard,
        "maintenance_mode": LOCAL_STORE["maintenance_mode"],
    })


@app.route("/api/guild/<guild_id>/commands", methods=["GET", "POST", "DELETE"])
@login_required
def api_guild_commands(guild_id):
    if not user_can_manage_guild(guild_id):
        return jsonify({"error": "Forbidden"}), 403

    if request.method == "GET":
        if supabase_client:
            res = supabase_client.table("server_custom_commands").select("*").eq("guild_id", str(guild_id)).execute()
            return jsonify(res.data or [])
        return jsonify(LOCAL_STORE["custom_commands"].get(guild_id, []))

    data = request.get_json(force=True)
    if request.method == "POST":
        cmd_name = data.get("command_name", "").lower().strip()
        if not cmd_name:
            return jsonify({"error": "Command name is required"}), 400
        payload = {
            "guild_id": str(guild_id),
            "command_name": cmd_name,
            "use_prefix": bool(data.get("use_prefix", True)),
            "action_type": data.get("action_type", "reply"),
            "extra_val": data.get("extra_val", ""),
        }
        if supabase_client:
            supabase_client.table("server_custom_commands").upsert(payload, on_conflict="guild_id,command_name").execute()
        else:
            cmds = LOCAL_STORE["custom_commands"].setdefault(guild_id, [])
            cmds = [c for c in cmds if c["command_name"] != cmd_name]
            cmds.append(payload)
            LOCAL_STORE["custom_commands"][guild_id] = cmds
        return jsonify({"status": "saved", "command": payload})

    if request.method == "DELETE":
        cmd_name = data.get("command_name", "").lower().strip()
        if supabase_client:
            supabase_client.table("server_custom_commands").delete().eq("guild_id", str(guild_id)).eq("command_name", cmd_name).execute()
        else:
            cmds = LOCAL_STORE["custom_commands"].get(guild_id, [])
            LOCAL_STORE["custom_commands"][guild_id] = [c for c in cmds if c["command_name"] != cmd_name]
        return jsonify({"status": "deleted"})


@app.route("/api/guild/<guild_id>/responders", methods=["GET", "POST", "DELETE"])
@login_required
def api_guild_responders(guild_id):
    if not user_can_manage_guild(guild_id):
        return jsonify({"error": "Forbidden"}), 403

    if request.method == "GET":
        if supabase_client:
            res = supabase_client.table("server_custom_responders").select("*").eq("guild_id", str(guild_id)).execute()
            return jsonify(res.data or [])
        return jsonify(LOCAL_STORE["custom_responders"].get(guild_id, []))

    data = request.get_json(force=True)
    if request.method == "POST":
        keyword = data.get("keyword", "").lower().strip()
        if not keyword:
            return jsonify({"error": "Keyword is required"}), 400
        payload = {
            "guild_id": str(guild_id),
            "keyword": keyword,
            "match_type": data.get("match_type", "anywhere"),
            "response": data.get("response", ""),
        }
        if supabase_client:
            supabase_client.table("server_custom_responders").upsert(payload, on_conflict="guild_id,keyword").execute()
        else:
            resps = LOCAL_STORE["custom_responders"].setdefault(guild_id, [])
            resps = [r for r in resps if r["keyword"] != keyword]
            resps.append(payload)
            LOCAL_STORE["custom_responders"][guild_id] = resps
        return jsonify({"status": "saved", "responder": payload})

    if request.method == "DELETE":
        keyword = data.get("keyword", "").lower().strip()
        if supabase_client:
            supabase_client.table("server_custom_responders").delete().eq("guild_id", str(guild_id)).eq("keyword", keyword).execute()
        else:
            resps = LOCAL_STORE["custom_responders"].get(guild_id, [])
            LOCAL_STORE["custom_responders"][guild_id] = [r for r in resps if r["keyword"] != keyword]
        return jsonify({"status": "deleted"})


@app.route("/api/guild/<guild_id>/antinuke", methods=["GET", "POST"])
@login_required
def api_guild_antinuke(guild_id):
    if not user_can_manage_guild(guild_id):
        return jsonify({"error": "Forbidden"}), 403

    default_cfg = {
        "guild_id": int(guild_id),
        "enabled": False,
        "punishment": "quarantine",
        "quarantine_role_id": None,
        "log_channel_id": None,
        "thresholds": {
            "ban": [3, 60],
            "kick": [3, 60],
            "channel_create": [3, 60],
            "channel_delete": [3, 60],
            "role_create": [3, 60],
            "role_delete": [3, 60],
            "webhook_create": [1, 60],
            "high_perm_update": [1, 60],
            "member_role_grant": [2, 60],
            "bot_add": [1, 60],
        },
    }

    if request.method == "GET":
        if supabase_client:
            res = supabase_client.table("guild_configs").select("*").eq("guild_id", int(guild_id)).execute()
            if res.data:
                return jsonify(res.data[0])
        return jsonify(LOCAL_STORE["antinuke_configs"].get(guild_id, default_cfg))

    data = request.get_json(force=True)
    if supabase_client:
        payload = {
            "guild_id": int(guild_id),
            "enabled": bool(data.get("enabled", False)),
            "punishment": data.get("punishment", "quarantine"),
            "quarantine_role_id": int(data["quarantine_role_id"]) if data.get("quarantine_role_id") else None,
            "log_channel_id": int(data["log_channel_id"]) if data.get("log_channel_id") else None,
            "thresholds": data.get("thresholds", default_cfg["thresholds"]),
        }
        supabase_client.table("guild_configs").upsert(payload).execute()
        return jsonify({"status": "saved", "config": payload})
    else:
        LOCAL_STORE["antinuke_configs"][guild_id] = data
        return jsonify({"status": "saved", "config": data})


# ==========================================
# SECRET HIDDEN OWNER ADMIN PANEL
# ==========================================
@app.route("/vault-1304013684577665074")
@owner_required
def secret_admin_panel():
    return render_template("admin_vault.html", user=session["user"], owner_id=OWNER_ID)


@app.route("/api/admin/state", methods=["GET"])
@owner_required
def api_admin_state():
    owners = [OWNER_ID]
    blacklist = []
    moods = []

    if supabase_client:
        try:
            o_res = supabase_client.table("bot_owners").select("user_id").execute()
            owners = list({OWNER_ID} | {str(r["user_id"]) for r in (o_res.data or [])})
            b_res = supabase_client.table("blacklisted_users").select("user_id").execute()
            blacklist = [str(r["user_id"]) for r in (b_res.data or [])]
            m_res = supabase_client.table("session_moods").select("*").execute()
            moods = m_res.data or []
        except Exception as e:
            print(f"[ADMIN] State fetch error: {e}")
    else:
        owners = LOCAL_STORE["owners"]
        blacklist = LOCAL_STORE["blacklist"]
        moods = [{"user_id": k, "mood_description": v} for k, v in LOCAL_STORE["moods"].items()]

    return jsonify({
        "maintenance_mode": LOCAL_STORE["maintenance_mode"],
        "owners": owners,
        "blacklist": blacklist,
        "moods": moods,
    })


@app.route("/api/admin/maintenance", methods=["POST"])
@owner_required
def api_admin_maintenance():
    data = request.get_json(force=True)
    LOCAL_STORE["maintenance_mode"] = bool(data.get("enabled", False))
    return jsonify({"maintenance_mode": LOCAL_STORE["maintenance_mode"]})


@app.route("/api/admin/owners", methods=["POST", "DELETE"])
@owner_required
def api_admin_owners():
    data = request.get_json(force=True)
    uid = str(data.get("user_id", "")).strip()
    if not uid:
        return jsonify({"error": "User ID required"}), 400

    if request.method == "POST":
        if supabase_client:
            supabase_client.table("bot_owners").upsert({"user_id": uid}).execute()
        elif uid not in LOCAL_STORE["owners"]:
            LOCAL_STORE["owners"].append(uid)
        return jsonify({"status": "added", "user_id": uid})

    if uid == OWNER_ID:
        return jsonify({"error": "Cannot remove primary owner"}), 400
    if supabase_client:
        supabase_client.table("bot_owners").delete().eq("user_id", uid).execute()
    else:
        LOCAL_STORE["owners"] = [o for o in LOCAL_STORE["owners"] if o != uid]
    return jsonify({"status": "removed", "user_id": uid})


@app.route("/api/admin/blacklist", methods=["POST", "DELETE"])
@owner_required
def api_admin_blacklist():
    data = request.get_json(force=True)
    uid = str(data.get("user_id", "")).strip()
    if not uid:
        return jsonify({"error": "User ID required"}), 400

    if request.method == "POST":
        if supabase_client:
            supabase_client.table("blacklisted_users").upsert({"user_id": uid}).execute()
        elif uid not in LOCAL_STORE["blacklist"]:
            LOCAL_STORE["blacklist"].append(uid)
        return jsonify({"status": "blacklisted", "user_id": uid})

    if supabase_client:
        supabase_client.table("blacklisted_users").delete().eq("user_id", uid).execute()
    else:
        LOCAL_STORE["blacklist"] = [b for b in LOCAL_STORE["blacklist"] if b != uid]
    return jsonify({"status": "unblacklisted", "user_id": uid})


@app.route("/api/admin/moods", methods=["POST", "DELETE"])
@owner_required
def api_admin_moods():
    data = request.get_json(force=True)
    uid = str(data.get("user_id", "")).strip()
    if not uid:
        return jsonify({"error": "User ID required"}), 400

    if request.method == "POST":
        mood = data.get("mood_description", "").strip()
        if supabase_client:
            supabase_client.table("session_moods").upsert({"user_id": uid, "mood_description": mood}).execute()
        else:
            LOCAL_STORE["moods"][uid] = mood
        return jsonify({"status": "saved", "user_id": uid, "mood_description": mood})

    if supabase_client:
        supabase_client.table("session_moods").delete().eq("user_id", uid).execute()
    else:
        LOCAL_STORE["moods"].pop(uid, None)
    return jsonify({"status": "deleted", "user_id": uid})


# ==========================================
# GLOBAL AI ASSISTANT (WITH STRICT BOUNDARIES)
# ==========================================
@app.route("/api/ai/assistant", methods=["POST"])
def api_ai_assistant():
    data = request.get_json(force=True)
    user_msg = (data.get("message") or "").strip()
    guild_id = str(data.get("guild_id") or "").strip()
    if not user_msg:
        return jsonify({"reply": "Ask me anything about Zenith Bot, or tell me what to configure!"}), 400

    user = session.get("user")
    is_logged_in = bool(user)
    can_manage = is_logged_in and guild_id and user_can_manage_guild(guild_id)

    # Hard boundary check: block secret/admin-vault probing
    lower = user_msg.lower()
    if any(k in lower for k in ["secret key", "api key", "supabase_key", "client_secret", "flask_secret"]):
        return jsonify({"reply": "For security reasons, I cannot access or reveal environment secrets or API keys.", "action_taken": None})

    if any(k in lower for k in ["owner vault", "admin vault", "blacklist", "bot_owners"]) and (not user or str(user.get("id")) != OWNER_ID):
        return jsonify({"reply": "Access denied: Owner-level controls are restricted to the primary bot owner.", "action_taken": None})

    action_taken = None
    # Execute deterministic dashboard actions if user is authorized for the selected guild
    if can_manage:
        if lower.startswith("enable antinuke") or lower.startswith("turn on antinuke"):
            cfg = LOCAL_STORE["antinuke_configs"].get(guild_id, {"enabled": False, "punishment": "quarantine"})
            cfg["enabled"] = True
            if supabase_client:
                supabase_client.table("guild_configs").upsert({"guild_id": int(guild_id), "enabled": True}).execute()
            else:
                LOCAL_STORE["antinuke_configs"][guild_id] = cfg
            action_taken = "Enabled Antinuke Protection"
            return jsonify({"reply": f"Done! I've **enabled Antinuke Protection** for server `{guild_id}`.", "action_taken": action_taken})

        if lower.startswith("disable antinuke") or lower.startswith("turn off antinuke"):
            cfg = LOCAL_STORE["antinuke_configs"].get(guild_id, {"enabled": False, "punishment": "quarantine"})
            cfg["enabled"] = False
            if supabase_client:
                supabase_client.table("guild_configs").upsert({"guild_id": int(guild_id), "enabled": False}).execute()
            else:
                LOCAL_STORE["antinuke_configs"][guild_id] = cfg
            action_taken = "Disabled Antinuke Protection"
            return jsonify({"reply": f"Done! I've **disabled Antinuke Protection** for server `{guild_id}`.", "action_taken": action_taken})

    # Optional Gemini AI response if GEMINI_API_KEY is configured
    gemini_key = os.getenv("GEMINI_API_KEY") or (os.getenv("GEMINI_API_KEYS", "").split(",")[0].strip())
    if gemini_key:
        try:
            resp = requests.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}",
                json={
                    "system_instruction": {"parts": [{"text": (
                        "You are Zenith AI Assistant embedded in the Zenith Discord Bot Web Dashboard. "
                        "Help users understand commands (!antinuke, !custom, /build, /giveaway create, !requestloan, !join, !dm, !m, !lbm, !marry, 25+ arcade games). "
                        "Boundaries: Never reveal secrets/tokens/keys. Never claim to bypass permissions. Keep replies concise and helpful."
                    )}]},
                    "contents": [{"parts": [{"text": user_msg}]}],
                },
                timeout=12,
            )
            if resp.status_code == 200:
                text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
                return jsonify({"reply": text, "action_taken": action_taken})
        except Exception as e:
            print(f"[AI Assistant] Gemini fallback: {e}")

    # Smart built-in fallback
    if not is_logged_in:
        return jsonify({"reply": "I can explain any Zenith feature (Antinuke, Custom Commands, AI Architect `/build`, P2P Loans, Arcade Games). **Log in with Discord** so I can also make live changes to your server!", "action_taken": None})
    return jsonify({"reply": "I'm ready to help! You can ask me about any Zenith command, or tell me to **enable antinuke** / **disable antinuke** for your selected server.", "action_taken": None})


if __name__ == "__main__":
    port = int(os.getenv("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=True)
