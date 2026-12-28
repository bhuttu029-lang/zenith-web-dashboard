# Zenith Bot — Web Control Suite

A full-stack **Flask + Tailwind CSS + Supabase + Discord OAuth2** web dashboard for the Zenith Discord Bot.

## Features
- **Discord OAuth2 Login**: Users log in with Discord and only see servers where they have `Administrator` or `Manage Guild` permissions.
- **Custom Commands (`!custom`)**: Create/delete prefix or prefix-free commands (`reply`, `kick`, `ban`, `toggle_role`).
- **Auto-Responders**: Create/delete keyword triggers (`exact`, `start`, `anywhere`).
- **Antinuke Security (`!antinuke`)**: Toggle protection, punishment mode (`quarantine`, `ban`, `kick`), Isolation Role ID, and Log Channel ID.
- **Message Leaderboard (`!lbm`)**: Live server message activity stats from Supabase.
- **Secret Owner Admin Panel**: Hidden at `/vault-1304013684577665074` and strictly gated to `OWNER_ID` (returns `404` to anyone else).

## Setup
1. Copy `.env.example` to `.env` and fill in your `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, `SUPABASE_URL`, and `SUPABASE_KEY`.
2. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```
3. Run locally:
   ```bash
   python app.py
   ```
   Or deploy to Railway/Render using `Procfile` (`web: gunicorn app:app`).
