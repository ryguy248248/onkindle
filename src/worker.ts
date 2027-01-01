import { avatarPalette, avatarSize, blankAvatar, isAvatar, renderAvatar } from "../lib/avatar.js";
import { escapeHtml, notice, page, redirect } from "../lib/html.js";
import { renderMessage } from "../lib/render.js";
import {
  canModerate,
  isOwner,
  managedRoles,
  namedRoles,
  replaceManagedRoles,
  roleLabels,
  roleLevel,
  tempBanLimitMs,
} from "../lib/roles.js";
import { isValidUsername } from "../lib/username.js";

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

interface UserRow {
  id: string;
  username: string;
  roles: string[];
}

interface UpdateRow {
  id: number;
  title: string;
  body: string;
  created_at: number;
  updated_at: number;
}

const ONLINE_WINDOW_MS = 90 * 1000;
const BAN_DURATIONS: Record<string, number> = {
  hour: 60 * 60 * 1000,
  sixHours: 6 * 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  twoDays: 2 * 24 * 60 * 60 * 1000,
};

const NOTICES: Record<string, [string, "ok" | "error"]> = {
  "bad-login": ["Wrong username or password.", "error"],
  "bad-username": ["Usernames are 3–20 letters, numbers or underscores.", "error"],
  "short-password": ["Passwords need at least 6 characters.", "error"],
  "username-taken": ["That username is taken. Try another one.", "error"],
  "signup-failed": ["Could not create the account. Please try again.", "error"],
  "created": ["Account created. Log in with your username and password.", "ok"],
  "missing": ["Please fill in every field.", "error"],
  "forbidden": ["That request was blocked. Please try again from this page.", "error"],
  "empty": ["Type a message first.", "error"],
  "too-long": ["Messages can be up to 500 characters.", "error"],
  "slow-down": ["Slow down a little — wait a few seconds between messages.", "error"],
  "avatar-saved": ["Profile picture saved.", "ok"],
  "avatar-removed": ["Profile picture removed.", "ok"],
  "banned": ["This account is currently banned.", "error"],
};

function el(tag: string, attrs: string, inner: string): string {
  const lt = String.fromCharCode(60);
  const gt = String.fromCharCode(62);
  return lt + tag + (attrs ? " " + attrs : "") + gt + inner + lt + "/" + tag + gt;
}

function voidEl(tag: string, attrs: string): string {
  const lt = String.fromCharCode(60);
  const gt = String.fromCharCode(62);
  return lt + tag + (attrs ? " " + attrs : "") + gt;
}

function isSameOrigin(req: Request): boolean {
  const self = new URL(req.url).origin;
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") return origin === self;
  const referer = req.headers.get("referer");
  if (referer) {
    try { return new URL(referer).origin === self; } catch { return false; }
  }
  return false;
}

async function hashPassword(password: string): Promise<string> {
  const data = new TextEncoder().encode("onkindle-salt:" + password);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function getSessionToken(req: Request): string | null {
  const cookie = req.headers.get("cookie") || "";
  const match = cookie.match(/(?:^|;\s*)ok_session=([a-f0-9-]+)/);
  return match ? match[1] : null;
}

function normalizeIp(value: string | null): string | null {
  if (!value) return null;
  const ip = value.trim();
  const ipv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
  if (ipv4.test(ip)) return ip.split(".").map(Number).join(".");
  if (!ip.includes(":")) return null;
  try {
    return new URL("http://[" + ip + "]").hostname.slice(1, -1).toLowerCase();
  } catch {
    return null;
  }
}

async function activeBan(env: Env, kind: "account" | "ip", subject: string) {
  return env.DB.prepare(
    "SELECT id, kind, subject, reason, expires_at FROM bans WHERE kind = ? AND subject = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 1"
  ).bind(kind, subject, Date.now()).first<{ id: number; kind: string; subject: string; reason: string; expires_at: number | null }>();
}

async function recordUserIp(env: Env, userId: string, ip: string | null): Promise<void> {
  if (!ip) return;
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO user_ips (user_id, ip, last_seen) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ip = excluded.ip, last_seen = excluded.last_seen WHERE user_ips.ip != excluded.ip OR user_ips.last_seen < ?"
  ).bind(userId, ip, now, now - 60 * 1000).run();
}

async function getCurrentUser(req: Request, env: Env): Promise<UserRow | null> {
  const token = getSessionToken(req);
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.id, u.username, u.roles FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token = ? AND s.expires_at > ?"
  ).bind(token, Date.now()).first<{ id: string; username: string; roles: string }>();
  if (!row) return null;
  return { id: row.id, username: row.username, roles: JSON.parse(row.roles || "[]") };
}

async function createSessionCookie(userId: string, env: Env): Promise<string> {
  const token = crypto.randomUUID();
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").bind(token, userId, expiresAt).run();
  return "ok_session=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000";
}

function withCookie(res: Response, cookie: string): Response {
  const headers = new Headers(res.headers);
  headers.append("Set-Cookie", cookie);
  return new Response(res.body, { status: res.status, headers });
}

function noticeFor(url: URL): string {
  const entry = NOTICES[url.searchParams.get("n") || ""];
  return entry ? notice(entry[0], entry[1]) : "";
}

function updateDate(timestamp: number): string {
  return new Date(timestamp).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function updateEntry(entry: UpdateRow, canEdit: boolean): string {
  const edited = entry.updated_at > entry.created_at
    ? ` · Edited ${escapeHtml(updateDate(entry.updated_at))}`
    : "";
  const editor = canEdit
    ? `<details class="update-edit">
<summary>Edit or delete</summary>
<form method="post" action="/updates">
<input type="hidden" name="action" value="save">
<input type="hidden" name="id" value="${entry.id}">
<label>Title <input name="title" type="text" maxlength="120" value="${escapeHtml(entry.title)}" required></label>
<label>Details <textarea name="body" maxlength="5000" rows="6" required>${escapeHtml(entry.body)}</textarea></label>
<button type="submit">Save changes</button>
</form>
<form method="post" action="/updates">
<input type="hidden" name="action" value="delete">
<input type="hidden" name="id" value="${entry.id}">
<button type="submit" class="secondary">Delete update</button>
</form>
</details>`
    : "";
  return `<li class="update-entry">
<article>
<h3>${escapeHtml(entry.title)}</h3>
<p class="update-body">${escapeHtml(entry.body)}</p>
<p class="hint">Posted ${escapeHtml(updateDate(entry.created_at))}${edited}</p>
</article>
${editor}
</li>`;
}

function loginPage(url: URL): Response {
  const body =
    el("p", 'class="lede"', "A live chat room made for the Kindle browser. Log in or create an account to join.") +
    el("p", 'class="hint"', el("a", 'href="/updates"', "Read site updates")) +
    noticeFor(url) +
    el("h2", "", "Log in") +
    el("form", 'method="post" action="/auth/login"',
      el("label", 'for="l-user"', "Username") +
      voidEl("input", 'id="l-user" name="username" type="text" autocomplete="username" autocapitalize="off" autocorrect="off" required') +
      el("label", 'for="l-pass"', "Password") +
      voidEl("input", 'id="l-pass" name="password" type="password" autocomplete="current-password" required') +
      el("button", 'type="submit"', "Log in")
    ) +
    voidEl("hr", "") +
    el("h2", "", "Create an account") +
    el("form", 'method="post" action="/auth/signup"',
      el("label", 'for="s-user"', "Username") +
      voidEl("input", 'id="s-user" name="username" type="text" minlength="3" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" autocomplete="username" autocapitalize="off" autocorrect="off" required') +
      el("p", 'class="hint"', "3–20 letters, numbers or underscores.") +
      el("label", 'for="s-pass"', "Password") +
      voidEl("input", 'id="s-pass" name="password" type="password" autocomplete="new-password" minlength="6" required') +
      el("p", 'class="hint"', "At least 6 characters.") +
      el("button", 'type="submit"', "Create account")
    );
  return page("onkindle chat", body);
}

async function recentMessages(env: Env, after = 0, currentUserId = "", currentUserIsOwner = false) {
  const { results } = await env.DB.prepare(
    "SELECT m.id, m.user_id, m.author, m.body, m.created_at, p.avatar, p.chat_font, p.chat_shade, u.roles FROM messages m LEFT JOIN profiles p ON m.user_id = p.user_id LEFT JOIN users u ON m.user_id = u.id WHERE m.id > ? ORDER BY m.id DESC LIMIT 50"
  ).bind(after).all<{ id: number; author: string; body: string; created_at: number; user_id: string; avatar: string | null; chat_font: string | null; chat_shade: string | null; roles: string | null }>();
  return results.map((r) => ({
    id: r.id,
    isMine: r.user_id === currentUserId,
    canOwnerEdit: currentUserIsOwner,
    author: r.author,
    body: r.body,
    createdAt: new Date(r.created_at),
    avatar: r.avatar ?? null,
    chatFont: r.chat_font ?? "georgia",
    chatShade: r.chat_shade ?? "ink",
    roles: JSON.parse(r.roles || "[]") as string[],
  })).reverse();
}

function drawingGrid(avatar: string): string {
  return Array.from({ length: avatarSize }, (_, row) => {
    const cells = Array.from({ length: avatarSize }, (_, column) => {
      const index = row * avatarSize + column;
      const shade = avatar[index];
      const attrs = 'type="button" class="pixel shade-' + shade + '" tabindex="' + (index === 0 ? 0 : -1) + '" aria-label="Row ' + (row + 1) + ', column ' + (column + 1) + ': ' + avatarPalette[Number(shade)] + '"';
      return el("button", attrs, "");
    });
    return el("div", 'class="pixel-row"', cells.join(""));
  }).join("");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const clientIp = normalizeIp(req.headers.get("cf-connecting-ip"));

    if (clientIp && await activeBan(env, "ip", clientIp)) {
      return new Response("This network address is banned from the chat.", { status: 403 });
    }

    if (path === "/chat.js" || path === "/profile.js" || path === "/style.css") {
      return env.ASSETS.fetch(req);
    }

    if (path === "/auth/login" || path === "/auth/signup" || path === "/auth/logout") {
      if (req.method !== "POST") return redirect("/");
      if (!isSameOrigin(req)) return redirect("/?n=forbidden");

      if (path === "/auth/logout") {
        const token = getSessionToken(req);
        if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
        return withCookie(redirect("/"), "ok_session=; Path=/; HttpOnly; Max-Age=0");
      }

      const form = await req.formData();
      const username = String(form.get("username") || "").trim();
      const password = String(form.get("password") || "");
      if (!username || !password) return redirect("/?n=missing");

      if (path === "/auth/login") {
        if (!isValidUsername(username)) return redirect("/?n=bad-login");
        const hash = await hashPassword(password);
        const user = await env.DB.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND password_hash = ?")
          .bind(username, hash).first<{ id: string }>();
        if (!user) return redirect("/?n=bad-login");
        if (await activeBan(env, "account", user.id)) return redirect("/?n=banned");
        await recordUserIp(env, user.id, clientIp);
        return withCookie(redirect("/"), await createSessionCookie(user.id, env));
      }

      if (path === "/auth/signup") {
        if (!isValidUsername(username)) return redirect("/?n=bad-username");
        if (password.length < 6) return redirect("/?n=short-password");
        const existing = await env.DB.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").bind(username).first();
        if (existing) return redirect("/?n=username-taken");

        const countRow = await env.DB.prepare("SELECT COUNT(*) as count FROM users").first<{ count: number }>();
        const roles = (countRow?.count ?? 0) === 0 ? JSON.stringify(["owner"]) : "[]";
        const id = crypto.randomUUID();
        const hash = await hashPassword(password);
        await env.DB.prepare("INSERT INTO users (id, username, password_hash, roles) VALUES (?, ?, ?, ?)")
          .bind(id, username, hash, roles).run();
        await recordUserIp(env, id, clientIp);
        return withCookie(redirect("/"), await createSessionCookie(id, env));
      }
    }

    const user = await getCurrentUser(req, env);
    if (user) {
      if (await activeBan(env, "account", user.id)) {
        return new Response("This account is currently banned.", { status: 403 });
      }
      await recordUserIp(env, user.id, clientIp);
    }

    if (path === "/notifications") {
      if (!user) return redirect("/?n=forbidden");
      if (req.method !== "GET" && req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      if (req.method === "POST") {
        if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
        const form = await req.formData();
        const action = String(form.get("action") || "");
        if (action === "mark-all") await env.DB.prepare("UPDATE notifications SET is_read = 1 WHERE recipient_id = ?").bind(user.id).run();
        else if (action === "mark-one") {
          const id = Number(form.get("id") || 0);
          if (Number.isSafeInteger(id) && id > 0) await env.DB.prepare("UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_id = ?").bind(id, user.id).run();
        }
        return redirect("/notifications");
      }
      const prefs = await env.DB.prepare("SELECT dms, neighborhood, guestbook, updates, follows, friends, mentions FROM notification_preferences WHERE user_id = ?")
        .bind(user.id).first<{ dms:number; neighborhood:number; guestbook:number; updates:number; follows:number; friends:number; mentions:number }>();
      const enabled = { dms:prefs?.dms !== 0, neighborhood:prefs?.neighborhood !== 0, guestbook:prefs?.guestbook !== 0, updates:prefs?.updates !== 0, follows:prefs?.follows !== 0, friends:prefs?.friends !== 0, mentions:prefs?.mentions !== 0 };
      // Legacy notification settings remain supported: enabled.neighborhood, enabled.guestbook, enabled.updates.
      const rows = await env.DB.prepare("SELECT id, actor_name, kind, detail, created_at, is_read FROM notifications WHERE recipient_id = ? ORDER BY created_at DESC, id DESC LIMIT 60").bind(user.id).all<{id:number;actor_name:string;kind:string;detail:string;created_at:number;is_read:number}>();
      const events = rows.results.filter(x => (x.kind === "dm" && enabled.dms) || (x.kind === "follow" && enabled.follows) || (x.kind === "friend" && enabled.friends) || (x.kind === "mention" && enabled.mentions));
      const unreadCount = events.filter(x => !x.is_read).length;
      const eventHtml = events.length ? '<ul class="update-list">' + events.map(item => {
        const link = item.kind === "dm" ? "/mail?with=" + encodeURIComponent(item.actor_name) : item.kind === "mention" ? "/chat" : "/u/" + encodeURIComponent(item.actor_name);
        const label = item.kind === "dm" ? "sent you a message" : item.kind === "follow" ? "started following you" : item.kind === "friend" ? "sent you a friend request" : "mentioned you in Global Chat";
        return '<li class="' + (item.is_read ? "" : "notification-unread") + '"><strong><a href="' + link + '">' + escapeHtml(item.actor_name) + '</a> ' + label + '</strong>' + (item.detail ? '<p>' + escapeHtml(item.detail.slice(0,180)) + '</p>' : '') + '<span class="hint">' + escapeHtml(updateDate(item.created_at)) + '</span>' + (!item.is_read ? '<form method="post" action="/notifications" class="inline"><input type="hidden" name="action" value="mark-one"><input type="hidden" name="id" value="' + item.id + '"><button type="submit" class="secondary">Mark read</button></form>' : '') + '</li>';
      }).join("") + '</ul>' : '<p class="hint">You are all caught up. New messages and activity will show up here.</p>';
      const html = el("p", 'class="hint"', '<a href="/">Back to dashboard</a> · <a href="/mail">Direct messages</a> · <a href="/friends">Friends</a> · <a href="/profile">Notification settings</a>') +
        el("div", 'class="notification-heading"', el("h2", "", "Notifications") + (unreadCount ? '<form method="post" action="/notifications"><input type="hidden" name="action" value="mark-all"><button type="submit">Mark all as read</button></form>' : "")) +
        el("p", 'class="lede"', unreadCount ? "You have " + unreadCount + " unread notifications." : "You're all caught up.") + el("p", 'class="hint"', "Disabled notification types are Hidden by your preferences.") + eventHtml;
      return page("Notifications · onkindle", html);
    }

    if (path === "/" || path === "/home") {
      if (!user) return loginPage(url);
      const [updates, suggestions, unreadNotifications] = await Promise.all([
        env.DB.prepare("SELECT id, title, body, created_at, updated_at FROM updates ORDER BY created_at DESC, id DESC LIMIT 3").all<UpdateRow>(),
        env.DB.prepare("SELECT s.id, s.title, s.body, s.status, s.created_at, (SELECT COUNT(*) FROM suggestion_votes v WHERE v.suggestion_id = s.id) AS vote_count FROM suggestions s ORDER BY vote_count DESC, s.created_at DESC LIMIT 3").all<{ id: number; title: string; body: string; status: string; created_at: number; vote_count: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM direct_messages WHERE recipient_id = ? AND is_read = 0").bind(user.id).first<{ count: number }>(),
      ]);
      const updateItems = updates.results.length ? updates.results.map((item) =>
        '<li class="home-feed-item"><a href="/updates"><strong>' + escapeHtml(item.title) + '</strong></a><p>' + escapeHtml(item.body.slice(0, 180)) + (item.body.length > 180 ? "…" : "") + '</p><span class="hint">' + escapeHtml(updateDate(item.created_at)) + '</span></li>'
      ).join("") : '<li class="home-feed-item">No updates posted yet.</li>';
      const suggestionItems = suggestions.results.length ? suggestions.results.map((item) =>
        '<li class="home-feed-item"><a href="/suggestions"><strong>' + escapeHtml(item.title) + '</strong></a><p>' + escapeHtml(item.body.slice(0, 140)) + (item.body.length > 140 ? "…" : "") + '</p><span class="hint">' + escapeHtml(item.status) + " · " + item.vote_count + " votes</span></li>"
      ).join("") : '<li class="home-feed-item">No suggestions yet. Add the first idea!</li>';
      const roleBadges = namedRoles(user.roles).map((role) => el("span", 'class="role-badge"', role)).join(" ");
      const notificationLabel = "Notifications" + ((unreadNotifications?.count || 0) > 0 ? " (" + unreadNotifications!.count + ")" : "");
      const homeHtml = el("main", 'class="home-page"',
        el("header", 'class="home-topbar"',
          el("div", "", el("p", 'class="home-eyebrow"', "WELCOME BACK") + el("h2", "", "Hey, " + escapeHtml(user.username))) +
          el("div", 'class="home-account"', el("a", 'href="/profile"', "Profile") + " · " + el("a", 'href="/notifications"', notificationLabel) + " · " + el("form", 'method="post" action="/auth/logout" class="inline"', el("button", 'type="submit" class="link"', "Log out")) + (roleBadges ? " " + roleBadges : ""))
        ) +
        '<section class="home-theme-settings" aria-label="Dashboard theme"><label for="home-theme">Dashboard theme</label><select id="home-theme"><option value="classic">Classic</option><option value="midnight">Midnight</option><option value="ocean">Ocean</option><option value="forest">Forest</option><option value="sunset">Sunset</option><option value="minimal">Minimal</option></select><span id="home-theme-status" class="hint" role="status">Saved on this device</span></section>' +
        el("section", 'class="home-feed-grid"',
          el("article", 'class="home-panel home-updates"',
            el("div", 'class="home-panel-heading"', el("h2", "", "Latest updates") + el("a", 'href="/updates"', "All updates →")) +
            '<ul class="home-feed-list">' + updateItems + "</ul>"
          ) +
          el("article", 'class="home-panel home-suggestions"',
            el("div", 'class="home-panel-heading"', el("h2", "", "Community ideas") + el("a", 'href="/suggestions"', "Suggestions →")) +
            '<ul class="home-feed-list">' + suggestionItems + "</ul>"
          )
        ) +
        el("section", 'class="home-section"',
          el("h2", "", "Jump back in") +
          el("div", 'class="home-action-grid"',
            el("a", 'class="home-action home-action-primary" href="/chat"', el("span", 'class="home-action-icon"', "↗") + el("strong", "", "Global chat") + el("span", "", "Talk with everyone")) +
            el("a", 'class="home-action" href="/arcade"', el("span", 'class="home-action-icon"', "🏆") + el("strong", "", "Kindle Arcade") + el("span", "", "XP, rewards and challenges")) +
            el("a", 'class="home-action" href="/neighborhood"', el("span", 'class="home-action-icon"', "⌂") + el("strong", "", "Neighborhood") + el("span", "", "Posts and conversations")) +
            el("a", 'class="home-action" href="/groups"', el("span", 'class="home-action-icon"', "👥") + el("strong", "", "Group chats") + el("span", "", "Chat with your people"))
          )
        ) +
        el("section", 'class="home-section"',
          el("h2", "", "Games") +
          el("div", 'class="home-action-grid home-game-grid"',
            el("a", 'class="home-action" href="/tic-tac-toe.html"', el("span", 'class="home-action-icon"', "×") + el("strong", "", "Tic Tac Toe") + el("span", "", "Play a quick match")) +
            el("a", 'class="home-action" href="/eink-life.html"', el("span", 'class="home-action-icon"', "✦") + el("strong", "", "Life Sim") + el("span", "", "Build your own life")) +
            el("a", 'class="home-action" href="/cookies"', el("span", 'class="home-action-icon"', "●") + el("strong", "", "Cookie Clicker") + el("span", "", "Bake and upgrade")) +
            el("a", 'class="home-action" href="/kindle_football.html"', el("span", 'class="home-action-icon"', "🏈") + el("strong", "", "Kindle Bowl") + el("span", "", "Make field goals and touchdowns")) +
            el("a", 'class="home-action" href="/kindle_e_ink_basketball.html"', el("span", 'class="home-action-icon"', "🏀") + el("strong", "", "Kindle Hoops") + el("span", "", "Shoot and pass the ball"))
          )
        ) +
        el("section", 'class="home-section home-more"',
          el("h2", "", "More on OnKindle") +
          el("div", 'class="home-more-links"', el("a", 'href="/mail"', "Mail") + el("a", 'href="/members"', "Members") + el("a", 'href="/friends"', "Friends") + el("a", 'href="/report"', "Report a problem") + (canModerate(user.roles) ? el("a", 'href="/moderation"', "Mod panel") : ""))
        )
      );
      const themeScript = `<script>
document.addEventListener("DOMContentLoaded", function () {
  var select = document.getElementById("home-theme");
  if (!select) return;
  var allowed = ["classic", "midnight", "ocean", "forest", "sunset", "minimal"];
  var saved = "classic";
  try { saved = localStorage.getItem("onkindle-dashboard-theme") || "classic"; } catch (e) {}
  if (allowed.indexOf(saved) === -1) saved = "classic";
  function apply(theme) {
    if (allowed.indexOf(theme) === -1) theme = "classic";
    document.documentElement.setAttribute("data-home-theme", theme);
    select.value = theme;
    try { localStorage.setItem("onkindle-dashboard-theme", theme); } catch (e) {}
  }
  apply(saved);
  select.addEventListener("change", function () { apply(select.value); });
});
</script>`;
      return page("Home · onkindle", homeHtml, themeScript, "home-wrap");
    }

    if (path === "/chat") {
      if (!user) return loginPage(url);
      const [recent, profileRow] = await Promise.all([
        recentMessages(env, 0, user.id, isOwner(user.roles)),
        env.DB.prepare("SELECT avatar, chat_font, chat_shade FROM profiles WHERE user_id = ?").bind(user.id).first<{ avatar: string; chat_font: string | null; chat_shade: string | null }>(),
      ]);    const unreadRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM direct_messages WHERE recipient_id = ? AND is_read = 0"
    )
      .bind(user.id)
      .first<{ cnt: number }>();
    const unreadCount = unreadRow?.cnt || 0;
    const mailLabel = unreadCount > 0 ? `Mail (${unreadCount})` : "Mail";
    const notificationLabel = unreadCount > 0 ? `Notifications (${unreadCount})` : "Notifications";

      const fontOptionsHtml = "<option value=\"georgia\" selected>Georgia</option><option value=\"arial\">Arial</option><option value=\"verdana\">Verdana</option><option value=\"times\">Times New Roman</option><option value=\"courier\">Courier New</option>".replace('value="georgia"', 'value="georgia"' + (profileRow?.chat_font === "georgia" || !profileRow?.chat_font ? ' selected' : '')).replace('value="arial"', 'value="arial"' + (profileRow?.chat_font === "arial" ? ' selected' : '')).replace('value="verdana"', 'value="verdana"' + (profileRow?.chat_font === "verdana" ? ' selected' : '')).replace('value="times"', 'value="times"' + (profileRow?.chat_font === "times" ? ' selected' : '')).replace('value="courier"', 'value="courier"' + (profileRow?.chat_font === "courier" ? ' selected' : ''));
      const shadeOptionsHtml = "<option value=\"ink\" selected>Ink</option><option value=\"charcoal\">Charcoal</option><option value=\"slate\">Slate</option><option value=\"gray\">Gray</option>".replace('value="ink"', 'value="ink"' + (profileRow?.chat_shade === "ink" || !profileRow?.chat_shade ? ' selected' : '')).replace('value="charcoal"', 'value="charcoal"' + (profileRow?.chat_shade === "charcoal" ? ' selected' : '')).replace('value="slate"', 'value="slate"' + (profileRow?.chat_shade === "slate" ? ' selected' : '')).replace('value="gray"', 'value="gray"' + (profileRow?.chat_shade === "gray" ? ' selected' : ''));
      const latestId = recent.length ? recent[recent.length - 1].id : 0;
      const roles = namedRoles(user.roles);
      const roleBadges = roles.map((role) => el("span", 'class="role-badge"', role)).join(" ");
      const modLink = canModerate(user.roles) ? el("a", 'class="mod-link" href="/moderation"', "Mod panel") : "";
      const listHtml = recent.length ? recent.map(renderMessage).join("\n") : el("li", 'class="empty" id="empty"', "No messages yet. Say hello!");
      const bannerRow = await env.DB.prepare("SELECT value, updated_by FROM site_settings WHERE key = 'announcement'").first<{ value: string; updated_by: string | null }>();
      const bannerHtml = bannerRow?.value
        ? `<div style="border:2px solid #000;padding:8px 10px;margin:8px 0;font-size:0.95em;"><strong>Pinned:</strong> ${escapeHtml(bannerRow.value)}${bannerRow.updated_by ? ` <span class="hint">— ${escapeHtml(bannerRow.updated_by)}</span>` : ""}</div>`
        : "";

      const html =
        el("main", 'class="chat-page"',
          el("header", 'class="chat-header"',
            el("div", 'class="bar"',
              el("span", "", el("a", 'href="/profile"', renderAvatar(profileRow?.avatar ?? null) + " Edit profile picture") + (roleBadges ? " " + roleBadges : "")) +

              el("form", 'method="post" action="/auth/logout" class="inline"', el("button", 'type="submit" class="link"', "Log out"))
            ) +
            el("p", 'class="chat-links"', el("a", 'href="/home"', "Home") + " · " + el("a", 'href="/notifications"', notificationLabel) + " · " + el("a", 'href="/mail"', mailLabel) + " · " + el("a", 'href="/members"', "Members") + " · " + el("a", 'href="/neighborhood"', "Neighborhood") + " · " + el("a", 'href="/eink-life.html"', "Life Sim") + " · " + el("a", 'href="/tic-tac-toe.html"', "Tic Tac Toe") + " · " + el("a", 'href="/cookies"', "Cookies") + " · " + el("a", 'href="/updates"', "Site updates") + " · " + el("a", 'href="/suggestions"', "Suggestions") + " · " + el("a", 'href="/report"', "Report") + (modLink ? " · " + modLink : "")) +
            el("details", 'class="chat-message-settings"',
            el("summary", "", "Customize my message style") +
            el("form", 'method="post" action="/api/chat-appearance"',
              el("label", 'for="chat-font"', "Font for your messages") +
              el("select", 'id="chat-font" name="font"', fontOptionsHtml) +
              el("label", 'for="chat-shade"', "Message shade") +
              el("select", 'id="chat-shade" name="shade"', shadeOptionsHtml) +
              el("button", 'type="submit"', "Save chat style")))


          

          ) +
          noticeFor(url) +     bannerHtml +

          el("div", 'class="chat-livebar"',
            el("p", 'class="status" id="status"', "Oldest messages at the top. New messages appear at the bottom. " + el("a", 'href="/chat"', "Refresh")) +
            el("p", 'class="status online-counter"', "Online now: " + el("span", 'id="online-count"', "…"))
          ) +
          el("p", 'class="status typing-status" id="global-typing" aria-live="polite"', "") +
          el("div", 'class="chat-scroll" id="chat-scroll"',
            el("ul", 'id="messages" class="messages" data-latest="' + latestId + '"', listHtml)
          ) +
          el("form", 'id="send" method="post" action="/api/messages" class="send chat-composer"',
            el("label", 'for="body" class="sr"', "Message") +
            el("div", 'class="send-controls"',
              voidEl("input", 'id="body" name="body" type="text" maxlength="500" autocomplete="off" placeholder="Say something…" required') +
              el("button", 'type="submit"', "Send")
            ) +
            el("p", 'class="composer-hint"', "Messages are limited to 500 characters.")
          )
        );
           const head = el("noscript", "", voidEl("meta", 'http-equiv="refresh" content="30"')) + el("script", 'src="/chat.js?v=global-typing-1" defer', "") + `<style>.send-controls{display:flex!important;align-items:stretch!important;gap:10px!important;width:100%;box-sizing:border-box;overflow:visible!important;}.send-controls input{display:block!important;flex:1 1 auto!important;min-width:0!important;width:100%!important;height:54px!important;box-sizing:border-box!important;margin:0!important;padding:12px 16px!important;font-size:19px!important;}.send-controls button{display:inline-flex!important;align-items:center;justify-content:center;width:auto!important;min-width:96px!important;min-height:54px!important;padding:10px 20px!important;margin:0!important;font-size:18px!important;overflow:visible!important;}@media(max-width:380px){.send-controls{gap:6px!important}.send-controls button{min-width:72px!important;padding:8px 10px!important}}</style>` +

                   `<script>
      (function() {
        var userScrolledUp = false;
        var msgBox = document.getElementById('messages');
        if (msgBox) {
          msgBox.addEventListener('scroll', function() {
            var distFromBottom = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight;
            userScrolledUp = distFromBottom > 60;
          });

          msgBox.addEventListener('click', function(e) {
            var btn = e.target;
            while (btn && btn !== msgBox && (!btn.className || btn.className.indexOf('reply-btn') === -1)) {
              btn = btn.parentNode;
            }
            if (!btn || btn === msgBox) return;

            userScrolledUp = false;
            var target = btn.getAttribute('data-reply-to') || '';
            var snip = btn.getAttribute('data-reply-snip') || '';
            var input = document.getElementById('body') || document.querySelector('input[name="body"], textarea[name="body"], form input[type="text"]');
            msgBox.scrollTop = msgBox.scrollHeight;
            if (input) {
              input.value = '@' + target + ' ("' + snip + '") → ';
              if (input.scrollIntoView) input.scrollIntoView(false);
              window.scrollTo(0, document.body.scrollHeight);
              input.focus();
              if (input.setSelectionRange) {
                input.setSelectionRange(input.value.length, input.value.length);
              }
            }
          });
        }

        function enhanceMessages() {
          var box = document.getElementById('messages');
          var savedTop = box ? box.scrollTop : 0;
          var rows = document.querySelectorAll('#messages li');

          for (var i = 0; i < rows.length; i++) {
            var li = rows[i];
            if (li.className.indexOf('empty') !== -1) continue;

            var whoEl = li.querySelector('.who');
            if (whoEl && !whoEl.querySelector('a')) {
              var name = (whoEl.textContent || '').replace(/:$/, '').trim();
              if (name) {
                whoEl.innerHTML = '<a href="/u/' + encodeURIComponent(name) + '">' + whoEl.innerHTML + '</a>';
              }
            }

            if (!li.querySelector('.reply-btn')) {
              var authorName = whoEl ? (whoEl.textContent || '').replace(/:$/, '').trim() : '';
              var bodyEl = li.querySelector('.body, p, div:last-child') || li;
              var rawText = (bodyEl.textContent || '').trim();
              if (authorName && rawText.indexOf(authorName) === 0) {
                rawText = rawText.slice(authorName.length).replace(/^[:\s]+/, '');
              }
              var snippet = rawText.slice(0, 45) + (rawText.length > 45 ? '...' : '');

              if (authorName) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'link reply-btn';
                btn.style.marginLeft = '8px';
                btn.style.fontSize = '0.85em';
                btn.textContent = 'Reply';
                btn.setAttribute('data-reply-to', authorName);
                btn.setAttribute('data-reply-snip', snippet);
                li.appendChild(btn);
              }
            }
          }

          if (box && userScrolledUp) {
            box.scrollTop = savedTop;
          }
        }
        enhanceMessages();
        setInterval(enhanceMessages, 800);
      })();
      </script>`;

      
      

     

return page("Chat · onkindle", html, head, "chat-wrap");
}
if (path === "/api/chat-appearance") {
  if (!user) return new Response("Unauthorized", { status: 401 });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const font = String(form.get("font") || "");
  const shade = String(form.get("shade") || "");
  if (["georgia", "arial", "verdana", "times", "courier"].indexOf(font) === -1 ||
      ["ink", "charcoal", "slate", "gray"].indexOf(shade) === -1) return redirect("/?n=forbidden");
  await env.DB.prepare(
    "INSERT INTO profiles (user_id, avatar, chat_font, chat_shade) VALUES (?, '', ?, ?) ON CONFLICT(user_id) DO UPDATE SET chat_font = excluded.chat_font, chat_shade = excluded.chat_shade"
  ).bind(user.id, font, shade).run();
  return redirect("/");
}
if (path === "/api/online") {
if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });

const now = Date.now();
await env.DB.prepare(
  "INSERT INTO online_users (user_id, last_seen) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_seen = excluded.last_seen"
).bind(user.id, now).run();
await env.DB.prepare("DELETE FROM online_users WHERE last_seen < ?").bind(now - ONLINE_WINDOW_MS).run();
const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM online_users WHERE last_seen >= ?")
  .bind(now - ONLINE_WINDOW_MS).first<{ count: number }>();
return Response.json(
  { online: count?.count ?? 0 },
  { headers: { "cache-control": "no-store" } },
);
}
if (path === "/api/typing") {
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (req.method !== "GET" && req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  const now = Date.now();
  if (req.method === "POST") {
    if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
    await env.DB.prepare("INSERT INTO dm_typing (user_id, partner_id, updated_at) VALUES (?, '__global__', ?) ON CONFLICT(user_id, partner_id) DO UPDATE SET updated_at = excluded.updated_at")
      .bind(user.id, now).run();
    await env.DB.prepare("DELETE FROM dm_typing WHERE partner_id = '__global__' AND updated_at < ?").bind(now - 10000).run();
    return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  }
  const { results } = await env.DB.prepare(
    "SELECT u.username FROM dm_typing t JOIN users u ON u.id = t.user_id WHERE t.partner_id = '__global__' AND t.user_id != ? AND t.updated_at > ? ORDER BY t.updated_at DESC LIMIT 8"
  ).bind(user.id, now - 7000).all<{ username: string }>();
  return Response.json({ typing: results.map((row) => row.username) }, { headers: { "cache-control": "no-store" } });
}
if (path === "/api/messages/edit") {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isSameOrigin(req)) return Response.json({ error: "forbidden" }, { status: 403 });
  const form = await req.formData();
  const id = Math.max(0, parseInt(String(form.get("id") || "0"), 10) || 0);
  const body = String(form.get("body") || "").replace(/\s+/g, " ").trim();
  if (!id || !body) return Response.json({ error: "empty" }, { status: 400 });
  if (body.length > 500) return Response.json({ error: "too-long" }, { status: 400 });
  const result = isOwner(user.roles)
    ? await env.DB.prepare("UPDATE messages SET body = ? WHERE id = ?").bind(body, id).run()
    : await env.DB.prepare("UPDATE messages SET body = ? WHERE id = ? AND user_id = ? AND created_at > ?").bind(body, id, user.id, Date.now() - 15 * 60 * 1000).run();
  if (!result.meta.changes) return Response.json({ error: "not-editable" }, { status: 403 });
  return Response.json({ ok: true });
}
if (path === "/api/messages") {
const wantsJson = (req.headers.get("accept") || "").includes("application/json");
const fail = (code: string, status: number) => wantsJson ? Response.json({ error: code }, { status }) : redirect("/?n=" + code);
if (!user) return fail("unauthorized", 401);
if (req.method === "GET") {
const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
const rows = await recentMessages(env, after, user.id, isOwner(user.roles));
return Response.json(
{ latest: rows.length ? rows[rows.length - 1].id : after, html: rows.map(renderMessage).join("") },
{ headers: { "cache-control": "no-store" } }
);
}
if (req.method === "POST") {
if (!isSameOrigin(req)) return fail("forbidden", 403);
const form = await req.formData();
const body = String(form.get("body") || "").replace(/\s+/g, " ").trim();
if (!body) return fail("empty", 400);
if (body.length > 500) return fail("too-long", 400);
const recent = await env.DB.prepare("SELECT id FROM messages WHERE user_id = ? AND created_at >= ? LIMIT 1")
.bind(user.id, Date.now() - 2000).first();
if (recent) return fail("slow-down", 429);
await env.DB.prepare("INSERT INTO messages (user_id, author, body, created_at) VALUES (?, ?, ?, ?)")
.bind(user.id, user.username, body, Date.now()).run();
const mentionMatches = body.match(/@[A-Za-z0-9_]{3,20}/g) || [];
for (const mention of [...new Set(mentionMatches)]) {
  const mentioned = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)").bind(mention.slice(1)).first<{id:string}>();
  if (mentioned && mentioned.id !== user.id) await env.DB.prepare("INSERT INTO notifications (recipient_id,actor_name,kind,detail,created_at) VALUES (?,?,'mention',?,?)").bind(mentioned.id,user.username,body.slice(0,180),Date.now()).run();
}
return wantsJson ? Response.json({ ok: true }, { status: 201 }) : redirect("/");
}
}

if (path === "/arcade") {
  if (!user) return redirect("/");
  if (req.method !== "GET" && req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  const today = new Date().toISOString().slice(0, 10);
  const games = ["tic-tac-toe", "life-sim", "cookie-clicker"];
  const gameLabels: Record<string, string> = { "tic-tac-toe": "Tic Tac Toe", "life-sim": "Life Sim", "cookie-clicker": "Cookie Clicker" };
  if (req.method === "POST") {
    if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
    const form = await req.formData();
    const action = String(form.get("action") || "");
    if (action === "claim") {
      const already = await env.DB.prepare("SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?").bind(user.id, today).first();
      if (already) return redirect("/arcade?n=claimed");
      const history = await env.DB.prepare("SELECT claim_date FROM arcade_claims WHERE user_id = ? AND claim_date GLOB '????-??-??' ORDER BY claim_date DESC LIMIT 60").bind(user.id).all<{ claim_date: string }>();
      const claimedDates = new Set(history.results.map((row) => row.claim_date));
      let streak = 0;
      const checkDate = new Date(Date.now() - 86400000);
      while (claimedDates.has(checkDate.toISOString().slice(0, 10)) && streak < 30) {
        streak++;
        checkDate.setUTCDate(checkDate.getUTCDate() - 1);
      }
      const rewardXp = 25 + Math.min(25, streak * 5);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO arcade_claims (user_id, claim_date, xp, created_at) VALUES (?, ?, ?, ?)").bind(user.id, today, rewardXp, Date.now()),
        env.DB.prepare("INSERT INTO arcade_profiles (user_id, xp, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET xp = xp + excluded.xp, updated_at = excluded.updated_at").bind(user.id, rewardXp, Date.now())
      ]);
      return redirect("/arcade?n=reward-" + rewardXp);
    }
    if (action === "spin") {
      const spinDate = today + ":spin";
      const already = await env.DB.prepare("SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?").bind(user.id, spinDate).first();
      if (already) return redirect("/arcade?n=spin-used");
      const prize = 10 + Math.floor(Math.random() * 41);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO arcade_claims (user_id, claim_date, xp, created_at) VALUES (?, ?, ?, ?)").bind(user.id, spinDate, prize, Date.now()),
        env.DB.prepare("INSERT INTO arcade_profiles (user_id, xp, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET xp = xp + excluded.xp, updated_at = excluded.updated_at").bind(user.id, prize, Date.now())
      ]);
      return redirect("/arcade?n=spin-" + prize);
    }
    if (action === "quest") {
      const quest = String(form.get("quest") || "");
      const questChecks: Record<string, string> = {
        play: "SELECT 1 AS yes FROM arcade_scores WHERE user_id = ? AND score_date = ? LIMIT 1",
        reward: "SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?",
        challenge: "SELECT 1 AS yes FROM arcade_challenges WHERE challenged_id = ? AND status = 'completed' AND completed_score >= target_score AND date(completed_at / 1000, 'unixepoch') = ? LIMIT 1"
      };
      if (!questChecks[quest]) return redirect("/arcade?n=quest-invalid");
      const completed = await env.DB.prepare(questChecks[quest]).bind(user.id, today).first();
      if (!completed) return redirect("/arcade?n=quest-incomplete");
      const claimDate = today + ":quest:" + quest;
      const already = await env.DB.prepare("SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?").bind(user.id, claimDate).first();
      if (already) return redirect("/arcade?n=quest-claimed");
      await env.DB.batch([
        env.DB.prepare("INSERT INTO arcade_claims (user_id, claim_date, xp, created_at) VALUES (?, ?, 15, ?)").bind(user.id, claimDate, Date.now()),
        env.DB.prepare("INSERT INTO arcade_profiles (user_id, xp, updated_at) VALUES (?, 15, ?) ON CONFLICT(user_id) DO UPDATE SET xp = xp + 15, updated_at = excluded.updated_at").bind(user.id, Date.now())
      ]);
      return redirect("/arcade?n=quest-reward");
    }
    if (action === "score") {
      const game = String(form.get("game") || "");
      const score = Math.floor(Number(form.get("score")));
      if (!games.includes(game) || !Number.isFinite(score) || score < 0 || score > 100000) return redirect("/arcade?n=invalid");
      const prior = await env.DB.prepare("SELECT score FROM arcade_scores WHERE user_id = ? AND game = ? AND score_date = ?").bind(user.id, game, today).first<{ score: number }>();
      if (prior) return redirect("/arcade?n=score-once");
      const xp = Math.min(100, Math.max(5, Math.floor(score / 10)));
      await env.DB.batch([
        env.DB.prepare("INSERT INTO arcade_scores (user_id, game, score, score_date, created_at) VALUES (?, ?, ?, ?, ?)").bind(user.id, game, score, today, Date.now()),
        env.DB.prepare("INSERT INTO arcade_profiles (user_id, xp, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET xp = xp + excluded.xp, updated_at = excluded.updated_at").bind(user.id, xp, Date.now())
      ]);
      return redirect("/arcade?n=score-saved");
    }
    if (action === "challenge") {
      const friendName = String(form.get("friend") || "").trim();
      const game = String(form.get("game") || "");
      const targetScore = Math.floor(Number(form.get("target_score")));
      const friend = await env.DB.prepare("SELECT id, username FROM users WHERE lower(username) = lower(?)").bind(friendName).first<{ id: string; username: string }>();
      const isFriend = friend ? await env.DB.prepare("SELECT 1 AS yes FROM friendships WHERE user_id = ? AND friend_id = ?").bind(user.id, friend.id).first() : null;
      if (!friend || friend.id === user.id || !isFriend || !games.includes(game) || !Number.isFinite(targetScore) || targetScore < 1 || targetScore > 100000) return redirect("/arcade?n=challenge-invalid");
      await env.DB.prepare("INSERT INTO arcade_challenges (challenger_id, challenged_id, game, target_score, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)").bind(user.id, friend.id, game, targetScore, Date.now()).run();
      return redirect("/arcade?n=challenge-sent");
    }
    if (action === "complete-challenge") {
      const id = Number(form.get("challenge_id"));
      const score = Math.floor(Number(form.get("score")));
      const challenge = await env.DB.prepare("SELECT id, challenger_id, challenged_id, target_score, status FROM arcade_challenges WHERE id = ? AND challenged_id = ?").bind(id, user.id).first<{ id: number; challenger_id: string; challenged_id: string; target_score: number; status: string }>();
      if (!challenge || challenge.status !== "open" || !Number.isFinite(score) || score < 0 || score > 100000) return redirect("/arcade?n=challenge-invalid");
      await env.DB.prepare("UPDATE arcade_challenges SET status = 'completed', completed_score = ?, completed_at = ? WHERE id = ? AND status = 'open'").bind(score, Date.now(), id).run();
      return redirect("/arcade?n=challenge-done");
    }
    return redirect("/arcade");
  }
  const profile = await env.DB.prepare("SELECT xp FROM arcade_profiles WHERE user_id = ?").bind(user.id).first<{ xp: number }>();
  const xp = profile?.xp || 0;
  const level = Math.floor(xp / 100) + 1;
  const claimed = await env.DB.prepare("SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?").bind(user.id, today).first();
  const spinClaimed = await env.DB.prepare("SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?").bind(user.id, today + ":spin").first();
  const scores = await env.DB.prepare("SELECT game, score FROM arcade_scores WHERE user_id = ? AND score_date = ?").bind(user.id, today).all<{ game: string; score: number }>();
  const questChecks = await Promise.all([
    env.DB.prepare("SELECT 1 AS yes FROM arcade_scores WHERE user_id = ? AND score_date = ? LIMIT 1").bind(user.id, today).first(),
    Promise.resolve(claimed),
    env.DB.prepare("SELECT 1 AS yes FROM arcade_challenges WHERE challenged_id = ? AND status = 'completed' AND completed_score >= target_score AND date(completed_at / 1000, 'unixepoch') = ? LIMIT 1").bind(user.id, today).first()
  ]);
  const questIds = ["play", "reward", "challenge"];
  const questLabels = ["Play a game and submit a score", "Claim your daily reward", "Beat a friend's challenge"];
  const questDetails = questChecks.map((check, index) => ({ id: questIds[index], label: questLabels[index], complete: !!check }));
  const questClaims = await Promise.all(questIds.map((id) => env.DB.prepare("SELECT 1 AS yes FROM arcade_claims WHERE user_id = ? AND claim_date = ?").bind(user.id, today + ":quest:" + id).first()));
  const questsHtml = '<ul class="arcade-list">' + questDetails.map((quest, index) =>
    '<li><strong>' + (quest.complete ? '✓ ' : '○ ') + escapeHtml(quest.label) + '</strong><p>' +
    (quest.complete ? (questClaims[index] ? 'Reward claimed' : 'Complete · claim +15 XP') : 'Not completed yet') +
    '</p>' + (quest.complete && !questClaims[index] ? '<form method="post" action="/arcade"><input type="hidden" name="action" value="quest"><input type="hidden" name="quest" value="' + quest.id + '"><button type="submit">Claim 15 XP</button></form>' : '') + '</li>'
  ).join('') + '</ul>';
  const scoreMap: Record<string, number> = {};
  scores.results.forEach((r) => { scoreMap[r.game] = r.score; });
  const leaderboard = await env.DB.prepare("SELECT u.username, p.xp FROM arcade_profiles p JOIN users u ON u.id = p.user_id ORDER BY p.xp DESC, u.username ASC LIMIT 10").all<{ username: string; xp: number }>();
  const challenges = await env.DB.prepare("SELECT c.id, c.game, c.target_score, c.status, c.completed_score, a.username AS challenger, b.username AS challenged FROM arcade_challenges c JOIN users a ON a.id = c.challenger_id JOIN users b ON b.id = c.challenged_id WHERE c.challenger_id = ? OR c.challenged_id = ? ORDER BY c.created_at DESC LIMIT 20").bind(user.id, user.id).all<{ id: number; game: string; target_score: number; status: string; completed_score: number | null; challenger: string; challenged: string }>();
  const [scoreCount, claimCount, challengeCount] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count FROM arcade_scores WHERE user_id = ?").bind(user.id).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM arcade_claims WHERE user_id = ?").bind(user.id).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM arcade_challenges WHERE challenged_id = ? AND status = 'completed' AND completed_score >= target_score").bind(user.id).first<{ count: number }>()
  ]);
  const achievements = [
    { name: "First Steps", detail: "Submit your first game score", unlocked: (scoreCount?.count || 0) > 0 },
    { name: "Daily Player", detail: "Claim a daily reward", unlocked: (claimCount?.count || 0) > 0 },
    { name: "Challenge Accepted", detail: "Beat a friend's challenge", unlocked: (challengeCount?.count || 0) > 0 },
    { name: "Level 5", detail: "Reach level 5", unlocked: level >= 5 }
  ];
  const gameOptions = games.map((g) => el("option", 'value="' + g + '"', gameLabels[g])).join("");
  const leaderboardHtml = leaderboard.results.length ? el("ol", 'class="arcade-list"', leaderboard.results.map((r) => el("li", "", "<strong>" + escapeHtml(r.username) + "</strong> — " + r.xp + " XP")).join("")) : el("p", 'class="hint"', "Play a game to start the leaderboard.");
  const challengeHtml = challenges.results.length ? el("ul", 'class="arcade-list"', challenges.results.map((c) => {
    const incoming = c.challenged === user.username;
    return el("li", "", "<strong>" + escapeHtml(c.challenger) + " → " + escapeHtml(c.challenged) + "</strong><p>" + escapeHtml(gameLabels[c.game] || c.game) + " · Target: " + c.target_score + " · " + escapeHtml(c.status) + (c.completed_score !== null ? " · Score: " + c.completed_score : "") + "</p>" +
      (incoming && c.status === "open" ? '<form method="post" action="/arcade" class="arcade-inline"><input type="hidden" name="action" value="complete-challenge"><input type="hidden" name="challenge_id" value="' + c.id + '"><label>Your score <input type="number" name="score" min="0" max="100000" required></label><button type="submit">Submit result</button></form>' : ""));
  }).join("")) : el("p", 'class="hint"', "No friend challenges yet.");
  const n = url.searchParams.get("n") || "";
  const messages: Record<string, [string, "ok" | "error"]> = {
    claimed: ["You already claimed today's reward.", "error"],
    "score-saved": ["Score saved and XP added.", "ok"], "score-once": ["You already submitted a score for that game today.", "error"],
    invalid: ["That score or game was not valid.", "error"], "challenge-invalid": ["Choose an existing friend, game, and valid target score.", "error"],
    "challenge-sent": ["Friend challenge sent!", "ok"], "challenge-done": ["Challenge result submitted.", "ok"],
    "quest-reward": ["Daily quest reward claimed: +15 XP!", "ok"], "quest-claimed": ["You already claimed that quest reward.", "error"],
    "quest-incomplete": ["Finish the quest before claiming its reward.", "error"], "quest-invalid": ["That quest was not valid.", "error"],
    "spin-used": ["You already used today's XP spin.", "error"]
  };
  if (n.startsWith("reward-") && /^reward-\d+$/.test(n)) messages[n] = ["Daily reward claimed: +" + n.slice(7) + " XP!", "ok"];
  if (n.startsWith("spin-") && /^spin-\d+$/.test(n)) messages[n] = ["Your daily spin earned +" + n.slice(5) + " XP!", "ok"];
  const feedback = messages[n] ? notice(messages[n][0], messages[n][1]) : "";
  const html = el("p", 'class="hint"', '<a href="/">Back to dashboard</a> · <a href="/friends">Friends</a>') +
    el("h2", "", "Kindle Arcade") +
    el("p", 'class="lede"', "Play games, earn XP, unlock achievements, and challenge friends.") +
    feedback +
    '<section class="arcade-stats"><div><strong>Level ' + level + '</strong><span>' + xp + ' XP total</span></div><div><strong>' + (100 - (xp % 100)) + ' XP</strong><span>to next level</span></div></section>' +
    '<h3>Daily reward streak</h3><p>Claim daily to build a streak. Each consecutive day adds +5 XP, up to +50 XP per claim.</p>' +
    '<form method="post" action="/arcade"><input type="hidden" name="action" value="claim"><button type="submit"' + (claimed ? ' disabled' : '') + '>' + (claimed ? "Claimed today" : "Claim daily reward") + '</button></form>' +
    '<h3>Daily XP spin</h3><p class="hint">Spin once a day to win a random 10–50 XP bonus.</p>' +
    '<form method="post" action="/arcade"><input type="hidden" name="action" value="spin"><button type="submit"' + (spinClaimed ? ' disabled' : '') + '>' + (spinClaimed ? "Already spun today" : "🎲 Spin for XP") + '</button></form>' +
    '<h3>Daily challenge · ' + escapeHtml(today) + '</h3><p>Play any game and submit a score today to complete your daily challenge.</p>' +
    '<h3>Daily quests</h3><p class="hint">Complete quests to earn an extra 15 XP each.</p>' + questsHtml +
    '<h3>Submit a game score</h3><p class="hint">One score per game each day. Scores earn up to 100 XP.</p>' +
    '<form method="post" action="/arcade" class="arcade-form"><label>Game <select name="game" required>' + gameOptions + '</select></label><label>Score <input type="number" name="score" min="0" max="100000" required></label><button type="submit" name="action" value="score">Save score</button></form>' +
    '<h3>Challenge a friend</h3><form method="post" action="/arcade" class="arcade-form"><input type="hidden" name="action" value="challenge"><label>Friend username <input name="friend" maxlength="20" required></label><label>Game <select name="game">' + gameOptions + '</select></label><label>Target score <input type="number" name="target_score" min="1" max="100000" required></label><button type="submit">Send challenge</button></form>' +
    '<h3>Friend challenges</h3>' + challengeHtml +
    '<h3>Achievements</h3><ul class="arcade-list">' + achievements.map((a) => el("li", "", (a.unlocked ? "🏆 " : "🔒 ") + "<strong>" + a.name + "</strong><p>" + a.detail + "</p>")).join("") + '</ul>' +
    '<h3>XP leaderboard</h3>' + leaderboardHtml;
  return page("Kindle Arcade · OnKindle", html);
}

if (path === "/friends") {
  if (!user) return redirect("/");
  if (req.method !== "GET" && req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  if (req.method === "POST") {
    if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
    const form = await req.formData();
    const action = String(form.get("action") || "");
    const targetName = String(form.get("username") || "").trim();
    const target = targetName ? await env.DB.prepare("SELECT id, username FROM users WHERE lower(username) = lower(?)").bind(targetName).first<{ id: string; username: string }>() : null;
    if (!target || target.id === user.id) return redirect("/friends?n=missing");
    if (action === "follow") {
      const now = Date.now();
      const existed = await env.DB.prepare("SELECT 1 AS yes FROM user_follows WHERE follower_id = ? AND followed_id = ?").bind(user.id, target.id).first();
      await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(user.id, target.id, now).run();
      if (!existed) await env.DB.prepare("INSERT INTO notifications (recipient_id,actor_name,kind,detail,created_at) VALUES (?,?,'follow','',?)").bind(target.id,user.username,now).run();
      return redirect("/friends?n=followed");
    }
    if (action === "unfollow") {
      await env.DB.prepare("DELETE FROM user_follows WHERE follower_id = ? AND followed_id = ?").bind(user.id, target.id).run();
      return redirect("/friends?n=unfollowed");
    }
    if (action === "request") {
      const existing = await env.DB.prepare("SELECT 1 AS yes FROM friendships WHERE user_id = ? AND friend_id = ?").bind(user.id, target.id).first();
      const reciprocal = await env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(target.id, user.id).first();
      if (!existing && reciprocal) {
        const now = Date.now();
        await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(user.id, target.id, now).run();
        await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(target.id, user.id, now).run();
        await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(user.id, target.id, now).run();
        await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(target.id, user.id, now).run();
        await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(target.id, user.id).run();
        await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id, target.id).run();
        return redirect("/friends?n=accepted");
      }
      if (!existing) {
        const now = Date.now();
        const prior = await env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id,target.id).first();
        await env.DB.prepare("INSERT OR IGNORE INTO friend_requests (requester_id, recipient_id, created_at) VALUES (?, ?, ?)").bind(user.id, target.id, now).run();
        if (!prior) await env.DB.prepare("INSERT INTO notifications (recipient_id,actor_name,kind,detail,created_at) VALUES (?,?,'friend','',?)").bind(target.id,user.username,now).run();
      }
      return redirect("/friends?n=requested");
    }
    if (action === "cancel-request") {
      await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id, target.id).run();
      return redirect("/friends?n=cancelled");
    }
    if (action === "accept" || action === "decline") {
      const pending = await env.DB.prepare("SELECT requester_id FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(target.id, user.id).first();
      if (!pending) return redirect("/friends?n=missing");
      if (action === "accept") {
        await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(user.id, target.id, Date.now()).run();
        await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(target.id, user.id, Date.now()).run();
        await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(user.id, target.id, Date.now()).run();
        await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(target.id, user.id, Date.now()).run();
      }
      await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(target.id, user.id).run();
      return redirect(action === "accept" ? "/friends?n=accepted" : "/friends?n=declined");
    }
    if (action === "remove") {
      await env.DB.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?").bind(user.id, target.id).run();
      await env.DB.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?").bind(target.id, user.id).run();
      return redirect("/friends?n=removed");
    }
    return redirect("/friends?n=missing");
  }
  const n = url.searchParams.get("n");
  const feedback = n === "followed" ? notice("Now following that member.")
    : n === "unfollowed" ? notice("Unfollowed that member.")
    : n === "requested" ? notice("Friend request sent.")
    : n === "accepted" ? notice("Friend request accepted.")
    : n === "declined" ? notice("Friend request declined.")
    : n === "removed" ? notice("Friend removed.")
    : n === "cancelled" ? notice("Friend request cancelled.")
    : n === "missing" ? notice("That member could not be found, or the request is no longer available.", "error") : "";
  const [friends, following, followers, incoming, outgoing] = await Promise.all([
    env.DB.prepare("SELECT u.username FROM friendships f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY lower(u.username)").bind(user.id).all<{ username: string }>(),
    env.DB.prepare("SELECT u.username FROM user_follows f JOIN users u ON u.id = f.followed_id WHERE f.follower_id = ? ORDER BY lower(u.username)").bind(user.id).all<{ username: string }>(),
    env.DB.prepare("SELECT u.username FROM user_follows f JOIN users u ON u.id = f.follower_id WHERE f.followed_id = ? ORDER BY lower(u.username)").bind(user.id).all<{ username: string }>(),
    env.DB.prepare("SELECT u.username FROM friend_requests r JOIN users u ON u.id = r.requester_id WHERE r.recipient_id = ? ORDER BY r.created_at DESC").bind(user.id).all<{ username: string }>(),
    env.DB.prepare("SELECT u.username FROM friend_requests r JOIN users u ON u.id = r.recipient_id WHERE r.requester_id = ? ORDER BY r.created_at DESC").bind(user.id).all<{ username: string }>(),
  ]);
  const memberLinks = (rows: Array<{ username: string }>) => rows.length
    ? '<ul class="update-list">' + rows.map((row) => '<li><a href="/u/' + encodeURIComponent(row.username) + '">' + escapeHtml(row.username) + '</a></li>').join("") + '</ul>'
    : '<p class="hint">None yet.</p>';
  const friendsHtml = friends.results.length
    ? '<ul class="update-list">' + friends.results.map((row) => '<li><a href="/u/' + encodeURIComponent(row.username) + '">' + escapeHtml(row.username) + '</a><form method="post" action="/friends" class="inline"><input type="hidden" name="username" value="' + escapeHtml(row.username) + '"><button name="action" value="remove" type="submit" class="link">Remove</button></form></li>').join("") + '</ul>'
    : '<p class="hint">No friends yet. Send someone a friend request to get started.</p>';
  const incomingHtml = incoming.results.length
    ? '<ul class="update-list">' + incoming.results.map((row) => '<li><a href="/u/' + encodeURIComponent(row.username) + '">' + escapeHtml(row.username) + '</a><form method="post" action="/friends" class="inline"><input type="hidden" name="username" value="' + escapeHtml(row.username) + '"><button name="action" value="accept" type="submit">Accept</button> <button name="action" value="decline" type="submit" class="secondary">Decline</button></form></li>').join("") + '</ul>'
    : '<p class="hint">No new friend requests.</p>';
  const html =
    el("p", 'class="hint"', '<a href="/">Back to dashboard</a> · <a href="/members">Members</a>') +
    el("h2", "", "Friends & Following") +
    el("p", 'class="lede"', "Follow people to keep up with them, or send a friend request to connect both ways.") +
    feedback +
    '<form method="post" action="/friends" class="update-form"><label>Member username <input name="username" type="text" maxlength="20" placeholder="Enter a username" required></label><div class="pixel-actions"><button name="action" value="follow" type="submit">Follow</button><button name="action" value="request" type="submit" class="secondary">Add friend</button><button name="action" value="unfollow" type="submit" class="secondary">Unfollow</button></div></form>' +
    el("h3", 'class="role-directory"', "Friend requests") + incomingHtml +
    el("h3", 'class="role-directory"', "Sent requests") + (outgoing.results.length
      ? '<ul class="update-list">' + outgoing.results.map((row) => '<li><a href="/u/' + encodeURIComponent(row.username) + '">' + escapeHtml(row.username) + '</a><form method="post" action="/friends" class="inline"><input type="hidden" name="username" value="' + escapeHtml(row.username) + '"><button name="action" value="cancel-request" type="submit" class="link">Cancel request</button></form></li>').join("") + '</ul>'
      : '<p class="hint">No sent requests.</p>') +
    el("h3", 'class="role-directory"', "Friends (" + friends.results.length + ")") + friendsHtml +
    el("h3", 'class="role-directory"', "Following (" + following.results.length + ")") + memberLinks(following.results) +
    el("h3", 'class="role-directory"', "Followers (" + followers.results.length + ")") + memberLinks(followers.results);
  return page("Friends & Following · onkindle", html);
}

if (path === "/profile") {
if (!user) return redirect("/");
if (req.method === "POST") {
if (!isSameOrigin(req)) return new Response("Open the profile page and try again.", { status: 403 });
const form = await req.formData();
const action = form.get("action");
if (action === "remove") {
await env.DB.prepare("DELETE FROM profiles WHERE user_id = ?").bind(user.id).run();
return redirect("/?n=avatar-removed");
}
const avatar = form.get("avatar");
if (action !== "save" || !isAvatar(avatar)) return redirect("/profile?n=invalid-avatar");
await env.DB.prepare("INSERT INTO profiles (user_id, avatar) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET avatar = excluded.avatar")
.bind(user.id, avatar).run();
return redirect("/?n=avatar-saved");
}
const savedRow = await env.DB.prepare("SELECT avatar FROM profiles WHERE user_id = ?").bind(user.id).first<{ avatar: string }>();
const avatar = isAvatar(savedRow?.avatar) ? savedRow!.avatar : blankAvatar;
const invalid = url.searchParams.get("n") === "invalid-avatar";
const palette = avatarPalette.map((name, shade) => el("button", 'type="button" class="shade-' + shade + '" aria-pressed="' + (shade === 3) + '"', name)).join("");
const html =
el("p", 'class="hint"', el("a", 'href="/"', "Back to chat")) +
el("h2", "", "Profile picture") +
el("p", 'class="lede"', "Draw a 16 × 16 pixel picture for " + el("strong", "", escapeHtml(user.username)) + ".") +
(invalid ? notice("That picture couldn’t be saved. Try again.", "error") : "") +
el("noscript", "", el("p", 'class="notice"', "Turn on JavaScript to draw a profile picture.")) +
el("form", 'method="post" action="/profile" id="pixel-editor" class="pixel-editor" hidden',
voidEl("input", 'type="hidden" name="avatar" id="pixel-data" value="' + avatar + '"') +
el("div", 'id="pixel-palette" class="pixel-palette" role="group" aria-label="Pixel colors"', palette) +
el("p", 'id="pixel-help" class="hint"', "Pick a shade, then tap a square. White erases. With a keyboard, use arrows to move and Space to paint.") +
el("div", 'id="pixel-grid" class="pixel-grid" role="group" aria-label="16 by 16 drawing grid" aria-describedby="pixel-help"', drawingGrid(avatar)) +
el("div", 'class="pixel-actions"',
el("button", 'type="submit" name="action" value="save"', "Save picture") +
el("button", 'type="button" id="pixel-undo" disabled', "Undo") +
el("button", 'type="button" id="pixel-clear"', "Clear grid") +
el("button", 'type="submit" name="action" value="remove" class="secondary"', "Remove picture")
)
);
return page("Profile picture · onkindle", html, el("script", 'src="/profile.js" defer', ""));
}
if (path === "/suggestions") {
  if (req.method !== "GET" && req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  if (!user) return redirect("/?n=forbidden");

  if (req.method === "POST") {
    if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
      return new Response("Unsupported form type", { status: 415 });
    }
    const form = await req.formData();
    const action = String(form.get("action") || "");

    if (action === "create") {
      const titleValue = form.get("title");
      const bodyValue = form.get("body");
      if (typeof titleValue !== "string" || typeof bodyValue !== "string") {
        return redirect("/suggestions?n=invalid");
      }
      const title = titleValue.trim();
      const body = bodyValue.trim();
      if (!title || title.length > 100 || !body || body.length > 1200) {
        return redirect("/suggestions?n=invalid");
      }
      const recent = await env.DB.prepare(
        "SELECT id FROM suggestions WHERE user_id = ? AND created_at > ? LIMIT 1"
      ).bind(user.id, Date.now() - 30 * 1000).first<{ id: number }>();
      if (recent) return redirect("/suggestions?n=slow");
      const now = Date.now();
      await env.DB.prepare(
        "INSERT INTO suggestions (user_id, author, title, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Under review', ?, ?)"
      ).bind(user.id, user.username, title, body, now, now).run();
      return redirect("/suggestions?n=created");
    }

    if (action === "vote") {
      const idValue = String(form.get("id") || "");
      if (!/^[1-9]\d*$/.test(idValue) || !Number.isSafeInteger(Number(idValue))) {
        return redirect("/suggestions?n=invalid");
      }
      const suggestionId = Number(idValue);
      const exists = await env.DB.prepare("SELECT id FROM suggestions WHERE id = ?")
        .bind(suggestionId).first<{ id: number }>();
      if (!exists) return redirect("/suggestions?n=missing");
      const vote = await env.DB.prepare(
        "SELECT suggestion_id FROM suggestion_votes WHERE suggestion_id = ? AND user_id = ?"
      ).bind(suggestionId, user.id).first<{ suggestion_id: number }>();
      if (vote) {
        await env.DB.prepare("DELETE FROM suggestion_votes WHERE suggestion_id = ? AND user_id = ?")
          .bind(suggestionId, user.id).run();
      } else {
        await env.DB.prepare("INSERT INTO suggestion_votes (suggestion_id, user_id, created_at) VALUES (?, ?, ?)")
          .bind(suggestionId, user.id, Date.now()).run();
      }
      return redirect("/suggestions");
    }

    if (action === "status") {
      if (!isOwner(user.roles)) return new Response("Only the owner can update suggestion statuses.", { status: 403 });
      const idValue = String(form.get("id") || "");
      const status = String(form.get("status") || "");
      const allowed = ["Under review", "Planned", "In progress", "Completed", "Declined"];
      if (!/^[1-9]\d*$/.test(idValue) || !allowed.includes(status)) {
        return redirect("/suggestions?n=invalid");
      }
      await env.DB.prepare("UPDATE suggestions SET status = ?, updated_at = ? WHERE id = ?")
        .bind(status, Date.now(), Number(idValue)).run();
      return redirect("/suggestions?n=saved");
    }
    return redirect("/suggestions?n=invalid");
  }

  const n = url.searchParams.get("n");
  const feedback = n === "created" ? notice("Suggestion posted.")
    : n === "saved" ? notice("Suggestion status updated.")
    : n === "slow" ? notice("Please wait 30 seconds before posting another suggestion.", "error")
    : n === "missing" ? notice("That suggestion could not be found.", "error")
    : n === "invalid" ? notice("Check the title and details. Titles can be 100 characters; details can be 1,200.", "error")
    : "";
  const { results } = await env.DB.prepare(
    "SELECT s.id, s.user_id, s.author, s.title, s.body, s.status, s.created_at, s.updated_at, (SELECT COUNT(*) FROM suggestion_votes v WHERE v.suggestion_id = s.id) AS vote_count, EXISTS(SELECT 1 FROM suggestion_votes mine WHERE mine.suggestion_id = s.id AND mine.user_id = ?) AS voted FROM suggestions s ORDER BY vote_count DESC, s.created_at DESC LIMIT 100"
  ).bind(user.id).all<{
    id: number; user_id: string; author: string; title: string; body: string;
    status: string; created_at: number; updated_at: number; vote_count: number; voted: number;
  }>();

  const formHtml = `<h3 class="role-directory">Post an idea</h3>
<form method="post" action="/suggestions" class="update-form suggestion-form">
<input type="hidden" name="action" value="create">
<label>Idea title <input name="title" type="text" maxlength="100" placeholder="What should we add?" required></label>
<label>Explain your idea <textarea name="body" rows="4" maxlength="1200" placeholder="How would this improve OnKindle?" required></textarea></label>
<p class="hint">Keep it clear and helpful. One new suggestion every 30 seconds.</p>
<button type="submit">Post suggestion</button>
</form>`;
  const entries = results.map((entry) => {
    const voted = Number(entry.voted) === 1;
    const statusForm = isOwner(user.roles)
      ? `<form method="post" action="/suggestions" class="suggestion-status">
<input type="hidden" name="action" value="status"><input type="hidden" name="id" value="${entry.id}">
<label>Status <select name="status">
${["Under review", "Planned", "In progress", "Completed", "Declined"].map((status) => `<option value="${status}"${entry.status === status ? " selected" : ""}>${status}</option>`).join("")}
</select></label><button type="submit">Save</button></form>`
      : "";
    return `<li class="suggestion-entry">
<article>
<h3>${escapeHtml(entry.title)}</h3>
<p class="suggestion-body">${escapeHtml(entry.body)}</p>
<p class="hint">By <a href="/u/${encodeURIComponent(entry.author)}">${escapeHtml(entry.author)}</a> · ${escapeHtml(updateDate(entry.created_at))}</p>
<p class="suggestion-status-label">Status: <strong>${escapeHtml(entry.status)}</strong></p>
<form method="post" action="/suggestions" class="suggestion-vote">
<input type="hidden" name="action" value="vote"><input type="hidden" name="id" value="${entry.id}">
<button type="submit" class="suggestion-vote-button"${voted ? ' aria-pressed="true"' : ' aria-pressed="false"'}>${voted ? "Remove vote" : "Vote"} · ${entry.vote_count}</button>
</form>
${statusForm}
</article>
</li>`;
  }).join("");
  const html = el("p", 'class="hint"', el("a", 'href="/"', "Back to chat") + " · " + el("a", 'href="/updates"', "Site updates")) +
    el("h2", "", "Community suggestions") +
    el("p", 'class="lede"', "Share ideas for OnKindle and vote for the ones you want to see.") +
    feedback + formHtml +
    (entries ? `<ul class="suggestion-list">${entries}</ul>` : '<p class="hint">No suggestions yet. Be the first to post an idea!</p>');
  return page("Suggestions · onkindle", html);
}
if (path === "/updates") {
if (req.method !== "GET" && req.method !== "POST") {
return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
}
const canEdit = user !== null && isOwner(user.roles);
if (req.method === "POST") {
if (!canEdit) return new Response("Only the chat owner can manage updates.", { status: 403 });
if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
return new Response("Unsupported form type", { status: 415 });
}

const form = await req.formData();
const action = String(form.get("action") || "");
if (action === "delete") {
const idValue = String(form.get("id") || "");
if (!/^[1-9]\d*$/.test(idValue) || !Number.isSafeInteger(Number(idValue))) {
return redirect("/updates?n=invalid");
}
await env.DB.prepare("DELETE FROM updates WHERE id = ?").bind(Number(idValue)).run();
return redirect("/updates?n=deleted");
}

if (action === "create" || action === "save") {
const titleValue = form.get("title");
const bodyValue = form.get("body");
if (typeof titleValue !== "string" || typeof bodyValue !== "string") {
return redirect("/updates?n=invalid");
}
const title = titleValue.trim();
const body = bodyValue.trim();
if (!title || title.length > 120 || !body || body.length > 5000) {
return redirect("/updates?n=invalid");
}

if (action === "create") {
const now = Date.now();
await env.DB.prepare("INSERT INTO updates (title, body, created_at, updated_at) VALUES (?, ?, ?, ?)")
.bind(title, body, now, now).run();
return redirect("/updates?n=created");
}

const idValue = String(form.get("id") || "");
if (!/^[1-9]\d*$/.test(idValue) || !Number.isSafeInteger(Number(idValue))) {
return redirect("/updates?n=invalid");
}
await env.DB.prepare("UPDATE updates SET title = ?, body = ?, updated_at = ? WHERE id = ?")
.bind(title, body, Date.now(), Number(idValue)).run();
return redirect("/updates?n=saved");
}
return redirect("/updates?n=invalid");
}

const result = url.searchParams.get("n");
const feedback = result === "created" ? notice("Update published.")
  : result === "saved" ? notice("Update saved.")
  : result === "deleted" ? notice("Update deleted.")
  : result === "invalid" ? notice("Check the title and details, then try again.", "error")
  : "";
const createForm = canEdit
  ? `<h3 class="role-directory">Post an update</h3>
<form method="post" action="/updates" class="update-form">
<input type="hidden" name="action" value="create">
<label>Title <input name="title" type="text" maxlength="120" required></label>
<label>Details <textarea name="body" maxlength="5000" rows="6" required></textarea></label>
<p class="hint">Plain text only; up to 5,000 characters.</p>
<button type="submit">Publish update</button>
</form>`
  : "";
const { results } = await env.DB.prepare(
  "SELECT id, title, body, created_at, updated_at FROM updates ORDER BY created_at DESC, id DESC LIMIT 100"
).all<UpdateRow>();
const entries = results.map((entry) => updateEntry(entry, canEdit)).join("");
const html =
el("p", 'class="hint"', el("a", 'href="/"', "Back to chat")) +
el("h2", "", "Site updates") +
el("p", 'class="lede"', "News and changes to onkindle.") +
feedback +
createForm +
(entries ? `<ul class="update-list">${entries}</ul>` : '<p class="hint">No updates have been posted yet.</p>');
return page("Site updates · onkindle", html);
}
    if (path === "/neighborhood") {
      if (req.method !== "GET" && req.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      }
      if (req.method === "POST") {
        if (!user) return redirect("/?n=forbidden");
        if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
        if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
          return new Response("Unsupported form type", { status: 415 });
        }

        const form = await req.formData();
        const action = String(form.get("action") || "");

        if (action === "delete") {
          const idValue = String(form.get("id") || "");
          if (!/^[1-9]\d*$/.test(idValue) || !Number.isSafeInteger(Number(idValue))) {
            return redirect("/neighborhood?n=invalid");
          }
          const postId = Number(idValue);
          if (canModerate(user.roles)) {
            await env.DB.prepare("DELETE FROM neighborhood_posts WHERE id = ?").bind(postId).run();
            await env.DB.prepare("DELETE FROM neighborhood_comments WHERE post_id = ?").bind(postId).run();
          } else {
            const deleted = await env.DB.prepare("DELETE FROM neighborhood_posts WHERE id = ? AND user_id = ?").bind(postId, user.id).run();
            if (deleted.meta.changes > 0) {
              await env.DB.prepare("DELETE FROM neighborhood_comments WHERE post_id = ?").bind(postId).run();
            }
          }
          return redirect("/neighborhood?n=deleted");
        }

        if (action === "delete-comment") {
          const idValue = String(form.get("id") || "");
          if (!/^[1-9]\d*$/.test(idValue) || !Number.isSafeInteger(Number(idValue))) {
            return redirect("/neighborhood?n=invalid");
          }
          const commentId = Number(idValue);
          if (canModerate(user.roles)) {
            await env.DB.prepare("DELETE FROM neighborhood_comments WHERE id = ?").bind(commentId).run();
          } else {
            await env.DB.prepare("DELETE FROM neighborhood_comments WHERE id = ? AND user_id = ?").bind(commentId, user.id).run();
          }
          return redirect("/neighborhood?n=comment-deleted");
        }

        if (action === "comment") {
          const postIdValue = String(form.get("post_id") || "");
          const bodyValue = form.get("body");
          if (!/^[1-9]\d*$/.test(postIdValue) || !Number.isSafeInteger(Number(postIdValue)) || typeof bodyValue !== "string") {
            return redirect("/neighborhood?n=invalid");
          }
          const body = bodyValue.trim();
          if (!body || body.length > 500) {
            return redirect("/neighborhood?n=invalid");
          }
          await env.DB.prepare(
            "INSERT INTO neighborhood_comments (post_id, user_id, author, body, created_at) VALUES (?, ?, ?, ?, ?)"
          )
            .bind(Number(postIdValue), user.id, user.username, body, Date.now())
            .run();
          return redirect("/neighborhood?n=commented");
        }

        if (action === "create") {
          const titleValue = form.get("title");
          const bodyValue = form.get("body");
          if (typeof titleValue !== "string" || typeof bodyValue !== "string") {
            return redirect("/neighborhood?n=invalid");
          }
          const title = titleValue.trim();
          const body = bodyValue.trim();
          if (!title || title.length > 120 || !body || body.length > 2000) {
            return redirect("/neighborhood?n=invalid");
          }
          await env.DB.prepare(
            "INSERT INTO neighborhood_posts (user_id, author, title, body, created_at) VALUES (?, ?, ?, ?, ?)"
          )
            .bind(user.id, user.username, title, body, Date.now())
            .run();
          return redirect("/neighborhood?n=created");
        }

        return redirect("/neighborhood?n=invalid");
      }

      const result = url.searchParams.get("n");
      const feedback = result === "created" ? notice("Post published to the neighborhood.")
        : result === "commented" ? notice("Reply added.")
        : result === "deleted" ? notice("Post deleted.")
        : result === "comment-deleted" ? notice("Reply deleted.")
        : result === "invalid" ? notice("Check your text and try again.", "error")
        : "";

      const createForm = user
        ? `<h3 class="role-directory">Post to the neighborhood</h3>
<form method="post" action="/neighborhood" class="update-form">
<input type="hidden" name="action" value="create">
<label>Title <input name="title" type="text" maxlength="120" required></label>
<label>Message <textarea name="body" maxlength="2000" rows="5" required></textarea></label>
<p class="hint">Posting as ${escapeHtml(user.username)}. Plain text only; up to 2,000 characters.</p>
<button type="submit">Publish post</button>
</form>`
        : `<p class="hint"><a href="/">Log in on the chat page</a> to post or reply in the neighborhood.</p>`;

      const { results: posts } = await env.DB.prepare(
        "SELECT id, user_id, author, title, body, created_at FROM neighborhood_posts ORDER BY created_at DESC, id DESC LIMIT 100"
      ).all<{ id: number; user_id: string; author: string; title: string; body: string; created_at: number }>();

      const { results: comments } = await env.DB.prepare(
        "SELECT id, post_id, user_id, author, body, created_at FROM neighborhood_comments ORDER BY created_at ASC, id ASC LIMIT 500"
      ).all<{ id: number; post_id: number; user_id: string; author: string; body: string; created_at: number }>();

      const commentsByPost = new Map<number, typeof comments>();
      for (const c of comments) {
        const list = commentsByPost.get(c.post_id) || [];
        list.push(c);
        commentsByPost.set(c.post_id, list);
      }

      const entries = posts.map((post) => {
        const canDeletePost = user !== null && (user.id === post.user_id || canModerate(user.roles));
        const deletePostBtn = canDeletePost
          ? `<form method="post" action="/neighborhood" style="margin-top:6px"><input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${post.id}"><button type="submit" class="secondary">Delete post</button></form>`
          : "";

        const postComments = commentsByPost.get(post.id) || [];
        const commentListHtml = postComments.length
          ? `<div style="margin-top:12px; padding-left:12px; border-left:2px solid #000;">` +
            postComments.map((c) => {
              const canDeleteComment = user !== null && (user.id === c.user_id || canModerate(user.roles));
              const delCommentBtn = canDeleteComment
                ? ` <form method="post" action="/neighborhood" class="inline"><input type="hidden" name="action" value="delete-comment"><input type="hidden" name="id" value="${c.id}"><button type="submit" class="link">Delete</button></form>`
                : "";
              return `<p style="margin:6px 0;"><strong>${escapeHtml(c.author)}:</strong> ${escapeHtml(c.body)}${delCommentBtn}</p>`;
            }).join("") +
            `</div>`
          : "";

        const replyFormHtml = user
          ? `<form method="post" action="/neighborhood" style="margin-top:10px; display:flex; gap:6px;"><input type="hidden" name="action" value="comment"><input type="hidden" name="post_id" value="${post.id}"><input name="body" type="text" maxlength="500" placeholder="Write a reply..." required style="flex:1;"><button type="submit">Reply</button></form>`
          : "";

        return `<li><h3>${escapeHtml(post.title)}</h3><p class="hint">Posted by ${escapeHtml(post.author)}</p><p>${escapeHtml(post.body)}</p>${deletePostBtn}${commentListHtml}${replyFormHtml}</li>`;
      }).join("");

      const html =
        el("p", 'class="hint"', el("a", 'href="/"', "Back to chat")) +
        el("h2", "", "Neighborhood") +
        el("p", 'class="lede"', "Community posts from around onkindle.") +
        feedback +
        createForm +
        (entries ? `<ul class="update-list">${entries}</ul>` : '<p class="hint">No neighborhood posts yet.</p>');
      return page("Neighborhood · onkindle", html);
    }

        if (path === "/cookies") {
      if (req.method !== "GET" && req.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      }
      if (!user) {
        return redirect("/?n=forbidden");
      }

      const now = Date.now();
      let row = await env.DB.prepare(
        "SELECT user_id, username, cookies, per_click, per_sec, last_tick FROM cookie_scores WHERE user_id = ?"
      )
        .bind(user.id)
        .first<{ user_id: string; username: string; cookies: number; per_click: number; per_sec: number; last_tick: number }>();

      if (!row) {
        row = { user_id: user.id, username: user.username, cookies: 0, per_click: 1, per_sec: 0, last_tick: now };
        await env.DB.prepare(
          "INSERT INTO cookie_scores (user_id, username, cookies, per_click, per_sec, last_tick) VALUES (?, ?, 0, 1, 0, ?)"
        )
          .bind(user.id, user.username, now)
          .run();
      }

      const elapsedSec = Math.min(86400, Math.max(0, Math.floor((now - row.last_tick) / 1000)));
      const passiveEarned = elapsedSec * row.per_sec;
      let cookies = row.cookies + passiveEarned;
      let perClick = row.per_click;
      let perSec = row.per_sec;

      if (req.method === "POST") {
        if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
        if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
          return new Response("Unsupported form type", { status: 415 });
        }

        const isAjax = req.headers.get("x-requested-with") === "XMLHttpRequest";
        const form = await req.formData();
        const action = String(form.get("action") || "");

        const clickCost = perClick * 15;
        const autoCost = (perSec + 1) * 25;

        if (action === "click") {
          cookies += perClick;
        } else if (action === "buy-click") {
          if (cookies < clickCost) {
            return isAjax
              ? Response.json({ ok: false, error: "Not enough cookies for that upgrade yet." })
              : redirect("/cookies?n=broke");
          }
          cookies -= clickCost;
          perClick += 1;
        } else if (action === "buy-auto") {
          if (cookies < autoCost) {
            return isAjax
              ? Response.json({ ok: false, error: "Not enough cookies for that upgrade yet." })
              : redirect("/cookies?n=broke");
          }
          cookies -= autoCost;
          perSec += 1;
        } else if (action === "buy-bakery" || action === "buy-farm" || action === "buy-factory") {
          const building = action === "buy-bakery"
            ? { cost: (perSec + 1) * 100, gain: 5 }
            : action === "buy-farm"
              ? { cost: (perSec + 1) * 500, gain: 20 }
              : { cost: (perSec + 1) * 2500, gain: 100 };
          if (cookies < building.cost) {
            return isAjax
              ? Response.json({ ok: false, error: "Not enough cookies for that building yet." })
              : redirect("/cookies?n=broke");
          }
          cookies -= building.cost;
          perSec += building.gain;
        } else if (action === "golden") {
          const bonus = Math.max(25, perClick * (25 + Math.floor(Math.random() * 76)));
          cookies += bonus;
        } else {
          return isAjax
            ? Response.json({ ok: false, error: "Invalid action." })
            : redirect("/cookies?n=invalid");
        }

        await env.DB.prepare(
          "UPDATE cookie_scores SET username = ?, cookies = ?, per_click = ?, per_sec = ?, last_tick = ? WHERE user_id = ?"
        )
          .bind(user.username, cookies, perClick, perSec, now, user.id)
          .run();

        if (isAjax) {
          return Response.json({
            ok: true,
            cookies,
            perClick,
            perSec,
            clickCost: perClick * 15,
            autoCost: (perSec + 1) * 25,
            bakeryCost: (perSec + 1) * 100,
            farmCost: (perSec + 1) * 500,
            factoryCost: (perSec + 1) * 2500,
          });
        }

        return redirect("/cookies");
      }

      if (passiveEarned > 0) {
        await env.DB.prepare(
          "UPDATE cookie_scores SET username = ?, cookies = ?, last_tick = ? WHERE user_id = ?"
        )
          .bind(user.username, cookies, now, user.id)
          .run();
      }

      const status = url.searchParams.get("n");
      const feedback = status === "broke" ? notice("Not enough cookies for that upgrade yet.", "error") : "";

      const clickCost = perClick * 15;
      const autoCost = (perSec + 1) * 25;

      const { results: leaders } = await env.DB.prepare(
        "SELECT username, cookies, per_click, per_sec FROM cookie_scores ORDER BY cookies DESC, username ASC LIMIT 15"
      ).all<{ username: string; cookies: number; per_click: number; per_sec: number }>();

      const leaderRows = leaders.length
        ? leaders
            .map(
              (l, idx) =>
                `<li><strong>#${idx + 1} ${escapeHtml(l.username)}</strong> — ${l.cookies.toLocaleString()} cookies <span class="hint">(${l.per_click}/click · ${l.per_sec}/sec)</span></li>`
            )
            .join("")
        : '<p class="hint">No bakers on the board yet.</p>';

      const html =
        el("p", 'class="hint"', el("a", 'href="/"', "Back to chat") + " · " + el("a", 'href="/neighborhood"', "Neighborhood")) +
        el("h2", "", "Cookie Clicker") +
        `<p class="lede">You have <strong id="ck-count">${cookies.toLocaleString()}</strong> cookies (<span id="ck-rate">${perClick}/click · ${perSec}/sec</span>).</p>` +
        `<div id="ck-msg">${feedback}</div>` +
        `<form method="post" action="/cookies" class="ck-form" style="margin:16px 0;">
          <input type="hidden" name="action" value="click">
          <button id="ck-bake-btn" type="submit" style="width:100%; padding:18px; font-size:20px; font-weight:bold; border:3px solid #000;">Bake +${perClick} Cookie${perClick === 1 ? "" : "s"}</button>
        </form>` +
        `<h3 class="role-directory">Upgrades</h3>` +
        `<div style="display:block; margin-bottom:20px;">
          <form method="post" action="/cookies" class="ck-form">
            <input type="hidden" name="action" value="buy-click">
            <button id="ck-up-click" type="submit" class="secondary" style="width:100%; padding:10px;">Upgrade Oven (+1/click) — Cost: ${clickCost.toLocaleString()} cookies</button>
          </form>
          <form method="post" action="/cookies" class="ck-form">
            <input type="hidden" name="action" value="buy-auto">
            <button id="ck-up-auto" type="submit" class="secondary" style="width:100%; padding:10px;">Hire Grandma (+1/sec passive) — Cost: ${autoCost.toLocaleString()} cookies</button>
          </form>
          <form method="post" action="/cookies" class="ck-form">
            <input type="hidden" name="action" value="buy-bakery">
            <button id="ck-up-bakery" type="submit" class="secondary" style="width:100%; padding:10px;">Open Bakery (+5/sec) — Cost: ${((perSec + 1) * 100).toLocaleString()} cookies</button>
          </form>
          <form method="post" action="/cookies" class="ck-form">
            <input type="hidden" name="action" value="buy-farm">
            <button id="ck-up-farm" type="submit" class="secondary" style="width:100%; padding:10px;">Start Cookie Farm (+20/sec) — Cost: ${((perSec + 1) * 500).toLocaleString()} cookies</button>
          </form>
          <form method="post" action="/cookies" class="ck-form">
            <input type="hidden" name="action" value="buy-factory">
            <button id="ck-up-factory" type="submit" class="secondary" style="width:100%; padding:10px;">Build Cookie Factory (+100/sec) — Cost: ${((perSec + 1) * 2500).toLocaleString()} cookies</button>
          </form>
          <form method="post" action="/cookies" class="ck-form">
            <input type="hidden" name="action" value="golden">
            <button id="ck-golden" type="submit" class="secondary" style="width:100%; padding:10px;">Tap Golden Cookie (bonus reward)</button>
          </form>
        </div>` +
        `<h3 class="role-directory">Cookie Milestones</h3><p id="ck-milestones" class="hint"></p>` +
        `<h3 class="role-directory">Top Bakers Leaderboard</h3>` +
        `<ul class="update-list">${leaderRows}</ul>` +
        `<script>
        (function() {
          var forms = document.querySelectorAll('.ck-form');
          var countEl = document.getElementById('ck-count');
          var rateEl = document.getElementById('ck-rate');
          var bakeBtn = document.getElementById('ck-bake-btn');
          var upClickBtn = document.getElementById('ck-up-click');
          var upAutoBtn = document.getElementById('ck-up-auto');
          var bakeryBtn = document.getElementById('ck-up-bakery');
          var farmBtn = document.getElementById('ck-up-farm');
          var factoryBtn = document.getElementById('ck-up-factory');
          var msgEl = document.getElementById('ck-msg');
          var currentCookies = ${cookies};
          var perClick = ${perClick};
          var perSec = ${perSec};
          var milestoneEl = document.getElementById('ck-milestones');

          function fmt(n) {
            return Number(n).toLocaleString();
          }
          function renderMilestones() {
            if (!milestoneEl) return;
            var earned = [];
            if (currentCookies >= 100) earned.push('First 100 cookies');
            if (currentCookies >= 1000) earned.push('1,000-cookie stash');
            if (currentCookies >= 10000) earned.push('10,000-cookie vault');
            if (perClick >= 5) earned.push('Power baker');
            if (perSec >= 10) earned.push('Cookie factory starter');
            milestoneEl.textContent = earned.length ? 'Unlocked: ' + earned.join(' · ') : 'Keep baking to unlock your first milestone!';
          }
          renderMilestones();

          if (perSec > 0) {
            setInterval(function() {
              currentCookies += perSec;
              if (countEl) countEl.textContent = fmt(currentCookies);
            }, 1000);
          }

          for (var i = 0; i < forms.length; i++) {
            forms[i].addEventListener('submit', function(e) {
              e.preventDefault();
              var input = this.querySelector('input[name="action"]');
              if (!input) return;
              var xhr = new XMLHttpRequest();
              xhr.open('POST', '/cookies', true);
              xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
              xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
              xhr.onreadystatechange = function() {
                if (xhr.readyState !== 4 || xhr.status !== 200) return;
                try {
                  var data = JSON.parse(xhr.responseText);
                  if (!data.ok) {
                    if (msgEl) msgEl.innerHTML = '<p class="notice error">' + (data.error || 'Error') + '</p>';
                    return;
                  }
                  if (msgEl) msgEl.innerHTML = '';
                  currentCookies = data.cookies;
                  perClick = data.perClick;
                  perSec = data.perSec;
                  renderMilestones();
                  if (countEl) countEl.textContent = fmt(data.cookies);
                  if (rateEl) rateEl.textContent = data.perClick + '/click · ' + data.perSec + '/sec';
                  if (bakeBtn) bakeBtn.textContent = 'Bake +' + data.perClick + ' Cookie' + (data.perClick === 1 ? '' : 's');
                  if (upClickBtn) upClickBtn.textContent = 'Upgrade Oven (+1/click) — Cost: ' + fmt(data.clickCost) + ' cookies';
                  if (upAutoBtn) upAutoBtn.textContent = 'Hire Grandma (+1/sec passive) — Cost: ' + fmt(data.autoCost) + ' cookies';
                  if (bakeryBtn) bakeryBtn.textContent = 'Open Bakery (+5/sec) — Cost: ' + fmt(data.bakeryCost) + ' cookies';
                  if (farmBtn) farmBtn.textContent = 'Start Cookie Farm (+20/sec) — Cost: ' + fmt(data.farmCost) + ' cookies';
                  if (factoryBtn) factoryBtn.textContent = 'Build Cookie Factory (+100/sec) — Cost: ' + fmt(data.factoryCost) + ' cookies';
                } catch (err) {}
              };
              xhr.send('action=' + encodeURIComponent(input.value));
            });
          }
        })();
        </script>`;

      return page("Cookie Clicker · onkindle", html);
    }

    if (path === "/members") {
      const { results: members } = await env.DB.prepare(
        `SELECT u.username, p.status, p.reading, COALESCE(c.cookies, 0) AS cookies
         FROM users u
         LEFT JOIN user_profiles p ON p.user_id = u.id
         LEFT JOIN cookie_scores c ON c.user_id = u.id
         ORDER BY u.username ASC LIMIT 200`
      ).all<{ username: string; status: string | null; reading: string | null; cookies: number }>();

      const listHtml = members.length
        ? members
            .map((m) => {
              const statusLine = m.status ? ` — <em>"${escapeHtml(m.status)}"</em>` : "";
              const readingLine = m.reading ? `<br><span class="hint">Reading: ${escapeHtml(m.reading)} · ${m.cookies.toLocaleString()} cookies</span>` : `<br><span class="hint">${m.cookies.toLocaleString()} cookies</span>`;
              return `<li><a href="/u/${encodeURIComponent(m.username)}"><strong>${escapeHtml(m.username)}</strong></a>${statusLine}${readingLine}</li>`;
            })
            .join("")
        : '<p class="hint">No members found.</p>';

      const myLink = user ? ` · <a href="/u/${encodeURIComponent(user.username)}">My Profile</a>` : "";
      const html =
        el("p", 'class="hint"', `<a href="/">Back to chat</a> · <a href="/friends">Friends & Following</a> · <a href="/neighborhood">Neighborhood</a> · <a href="/cookies">Cookies</a>${myLink}`) +
        el("h2", "", "Members Directory") +
        el("p", 'class="lede"', "Click any member to view their bio, stats, and guestbook.") +
        `<ul class="update-list">${listHtml}</ul>`;

      return page("Members · onkindle", html);
    }

    if (path.startsWith("/u/")) {
      const targetName = decodeURIComponent(path.slice(3)).trim();
      if (!targetName) return redirect("/members");

      const targetUser = await env.DB.prepare(
        "SELECT id, username FROM users WHERE lower(username) = lower(?)"
      )
        .bind(targetName)
        .first<{ id: string; username: string }>();

      if (!targetUser) {
        return page("User not found · onkindle", el("p", "", "That user does not exist.") + el("p", "", '<a href="/members">Back to Members</a>'));
      }

      const isOwner = user !== null && user.id === targetUser.id;
      const profileUrl = `/u/${encodeURIComponent(targetUser.username)}`;

      if (req.method === "POST") {
        if (!user) return redirect("/?n=forbidden");
        if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
        if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
          return new Response("Unsupported form type", { status: 415 });
        }

        const form = await req.formData();
        const action = String(form.get("action") || "");

        if (["follow-user", "unfollow-user", "friend-user", "accept-friend", "decline-friend", "remove-friend", "cancel-friend"].includes(action)) {
          if (isOwner) return redirect(profileUrl);
          const now = Date.now();
          if (action === "follow-user") {
            const existed = await env.DB.prepare("SELECT 1 AS yes FROM user_follows WHERE follower_id = ? AND followed_id = ?").bind(user.id,targetUser.id).first();
            await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(user.id, targetUser.id, now).run();
            if (!existed) await env.DB.prepare("INSERT INTO notifications (recipient_id,actor_name,kind,detail,created_at) VALUES (?,?,'follow','',?)").bind(targetUser.id,user.username,now).run();
          } else if (action === "unfollow-user") {
            await env.DB.prepare("DELETE FROM user_follows WHERE follower_id = ? AND followed_id = ?").bind(user.id, targetUser.id).run();
          } else if (action === "friend-user") {
            const alreadyFriends = await env.DB.prepare("SELECT 1 AS yes FROM friendships WHERE user_id = ? AND friend_id = ?").bind(user.id, targetUser.id).first();
            const reciprocal = await env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(targetUser.id, user.id).first();
            if (!alreadyFriends && reciprocal) {
              await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(user.id, targetUser.id, now).run();
              await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(targetUser.id, user.id, now).run();
              await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(user.id, targetUser.id, now).run();
              await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(targetUser.id, user.id, now).run();
              await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(targetUser.id, user.id).run();
              await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id, targetUser.id).run();
            } else if (!alreadyFriends) {
              const prior = await env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id,targetUser.id).first();
              await env.DB.prepare("INSERT OR IGNORE INTO friend_requests (requester_id, recipient_id, created_at) VALUES (?, ?, ?)").bind(user.id, targetUser.id, now).run();
              if (!prior) await env.DB.prepare("INSERT INTO notifications (recipient_id,actor_name,kind,detail,created_at) VALUES (?,?, 'friend','',?)").bind(targetUser.id,user.username,now).run();
            }
          } else if (action === "accept-friend" || action === "decline-friend") {
            const pending = await env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(targetUser.id, user.id).first();
            if (pending && action === "accept-friend") {
              await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(user.id, targetUser.id, now).run();
              await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(targetUser.id, user.id, now).run();
              await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(user.id, targetUser.id, now).run();
              await env.DB.prepare("INSERT OR IGNORE INTO user_follows (follower_id, followed_id, created_at) VALUES (?, ?, ?)").bind(targetUser.id, user.id, now).run();
            }
            if (pending) await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(targetUser.id, user.id).run();
          } else if (action === "cancel-friend") {
            await env.DB.prepare("DELETE FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id, targetUser.id).run();
          } else if (action === "remove-friend") {
            await env.DB.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?").bind(user.id, targetUser.id).run();
            await env.DB.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?").bind(targetUser.id, user.id).run();
          }
          return redirect(profileUrl);
        }

        if (action === "update-profile") {
          if (!isOwner) return new Response("Forbidden", { status: 403 });
          const bio = String(form.get("bio") || "").trim().slice(0, 500);
          const reading = String(form.get("reading") || "").trim().slice(0, 120);
          const status = String(form.get("status") || "").trim().slice(0, 100);
          const favQuote = String(form.get("fav_quote") || "").trim().slice(0, 200);
          const accent = ["classic","ocean","forest","sunset","midnight"].includes(String(form.get("accent") || "")) ? String(form.get("accent")) : "classic";
          const banner = String(form.get("banner") || "").trim().slice(0, 100);

          await env.DB.prepare(
            `INSERT INTO user_profiles (user_id, bio, reading, status, fav_quote, profile_accent, profile_banner, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio, reading=excluded.reading, status=excluded.status, fav_quote=excluded.fav_quote, profile_accent=excluded.profile_accent, profile_banner=excluded.profile_banner, updated_at=excluded.updated_at`
          )
            .bind(user.id, bio, reading, status, favQuote, accent, banner, Date.now())
            .run();

          return redirect(`${profileUrl}?n=saved`);
        }

        if (action === "save-notifications") {
          if (!isOwner) return new Response("Forbidden", {status:403});
          const enabled = (key: string) => form.get(key) === "on" ? 1 : 0;
          await env.DB.prepare("INSERT INTO notification_preferences (user_id,dms,neighborhood,guestbook,updates,follows,friends,mentions) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET dms=excluded.dms,neighborhood=excluded.neighborhood,guestbook=excluded.guestbook,updates=excluded.updates,follows=excluded.follows,friends=excluded.friends,mentions=excluded.mentions").bind(user.id,enabled("dms"),enabled("neighborhood"),enabled("guestbook"),enabled("updates"),enabled("follows"),enabled("friends"),enabled("mentions")).run();
          return redirect(profileUrl + "?n=saved");
        }

        if (action === "sign-guestbook") {
          const body = String(form.get("body") || "").trim();
          if (!body || body.length > 300) return redirect(`${profileUrl}?n=invalid`);
          await env.DB.prepare(
            "INSERT INTO profile_guestbook (profile_user_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)"
          )
            .bind(targetUser.id, user.id, user.username, body, Date.now())
            .run();
          return redirect(`${profileUrl}?n=signed`);
        }

        if (action === "delete-guestbook") {
          const idVal = String(form.get("id") || "");
          if (!/^[1-9]\d*$/.test(idVal)) return redirect(`${profileUrl}?n=invalid`);
          const noteId = Number(idVal);
          if (isOwner || canModerate(user.roles)) {
            await env.DB.prepare("DELETE FROM profile_guestbook WHERE id = ? AND profile_user_id = ?").bind(noteId, targetUser.id).run();
          } else {
            await env.DB.prepare("DELETE FROM profile_guestbook WHERE id = ? AND author_id = ?").bind(noteId, user.id).run();
          }
          return redirect(`${profileUrl}?n=deleted`);
        }
      }

      const prof = await env.DB.prepare(
        "SELECT bio, reading, status, fav_quote, profile_accent, profile_banner FROM user_profiles WHERE user_id = ?"
      )
        .bind(targetUser.id)
        .first<{ bio: string; reading: string; status: string; fav_quote: string; profile_accent: string; profile_banner: string }>();

      const notificationPrefs = isOwner ? await env.DB.prepare("SELECT dms, neighborhood, guestbook, updates, follows, friends, mentions FROM notification_preferences WHERE user_id = ?").bind(user.id).first<{dms:number;neighborhood:number;guestbook:number;updates:number;follows:number;friends:number;mentions:number}>() : null;

      const cookieRow = await env.DB.prepare(
        "SELECT cookies, per_click, per_sec FROM cookie_scores WHERE user_id = ?"
      )
        .bind(targetUser.id)
        .first<{ cookies: number; per_click: number; per_sec: number }>();

      const postCountRow = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM neighborhood_posts WHERE user_id = ?"
      )
        .bind(targetUser.id)
        .first<{ cnt: number }>();

      const { results: wallNotes } = await env.DB.prepare(
        "SELECT id, author_id, author_name, body FROM profile_guestbook WHERE profile_user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50"
      )
        .bind(targetUser.id)
        .all<{ id: number; author_id: string; author_name: string; body: string }>();

      const socialCounts = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM user_follows WHERE followed_id = ?").bind(targetUser.id).first<{ total: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM user_follows WHERE follower_id = ?").bind(targetUser.id).first<{ total: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM friendships WHERE user_id = ?").bind(targetUser.id).first<{ total: number }>(),
      ]);
      const [followState, friendState, sentRequest, receivedRequest] = user && !isOwner ? await Promise.all([
        env.DB.prepare("SELECT 1 AS yes FROM user_follows WHERE follower_id = ? AND followed_id = ?").bind(user.id, targetUser.id).first(),
        env.DB.prepare("SELECT 1 AS yes FROM friendships WHERE user_id = ? AND friend_id = ?").bind(user.id, targetUser.id).first(),
        env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(user.id, targetUser.id).first(),
        env.DB.prepare("SELECT 1 AS yes FROM friend_requests WHERE requester_id = ? AND recipient_id = ?").bind(targetUser.id, user.id).first(),
      ]) : [null, null, null, null];
      const socialActions = user && !isOwner
        ? '<div class="pixel-actions"><form method="post" action="' + profileUrl + '" class="inline"><button name="action" value="' + (followState ? "unfollow-user" : "follow-user") + '" type="submit">' + (followState ? "Unfollow" : "Follow") + '</button></form>' +
          (friendState ? '<form method="post" action="' + profileUrl + '" class="inline"><button name="action" value="remove-friend" type="submit" class="secondary">Remove friend</button></form>'
            : receivedRequest ? '<form method="post" action="' + profileUrl + '" class="inline"><button name="action" value="accept-friend" type="submit">Accept friend request</button><button name="action" value="decline-friend" type="submit" class="secondary">Decline</button></form>'
            : sentRequest ? '<form method="post" action="' + profileUrl + '" class="inline"><button name="action" value="cancel-friend" type="submit" class="secondary">Cancel request</button></form>'
            : '<form method="post" action="' + profileUrl + '" class="inline"><button name="action" value="friend-user" type="submit" class="secondary">Add friend</button></form>') + '</div>'
        : user ? '<p class="hint">This is your profile.</p>' : '<p class="hint"><a href="/">Log in</a> to follow or add friends.</p>';

      const nParam = url.searchParams.get("n");
      const feedback = nParam === "saved" ? notice("Profile updated!")
        : nParam === "signed" ? notice("Note added to guestbook!")
        : nParam === "deleted" ? notice("Note deleted.")
        : nParam === "invalid" ? notice("Check your text length and try again.", "error")
        : "";

      const bioText = prof?.bio ? escapeHtml(prof.bio) : '<span class="hint">No bio written yet.</span>';
      const statusText = prof?.status ? escapeHtml(prof.status) : "Chilling on Kindle";
      const readingText = prof?.reading ? escapeHtml(prof.reading) : "Nothing listed yet";
      const quoteText = prof?.fav_quote ? `<blockquote>"${escapeHtml(prof.fav_quote)}"</blockquote>` : "";
      const cookiesTotal = cookieRow ? cookieRow.cookies.toLocaleString() : "0";
      const postsTotal = postCountRow ? postCountRow.cnt : 0;

      const editSection = isOwner
        ? `<h3 class="role-directory">Edit Your Profile</h3>
<form method="post" action="${profileUrl}" class="update-form">
  <input type="hidden" name="action" value="update-profile">
  <label>Current Mood / Status <input name="status" type="text" maxlength="100" value="${escapeHtml(prof?.status || "")}" placeholder="e.g. Reading late at night"></label>
  <label>Currently Reading <input name="reading" type="text" maxlength="120" value="${escapeHtml(prof?.reading || "")}" placeholder="e.g. Dune by Frank Herbert"></label>
  <label>Bio <textarea name="bio" rows="4" maxlength="500" placeholder="Tell the neighborhood about yourself...">${escapeHtml(prof?.bio || "")}</textarea></label>
  <label>Favorite Quote <input name="fav_quote" type="text" maxlength="200" value="${escapeHtml(prof?.fav_quote || "")}" placeholder="Your favorite line from a book"></label>
  <label>Profile banner <input name="banner" type="text" maxlength="100" value="${escapeHtml(prof?.profile_banner || "")}" placeholder="Short banner text"></label>
  <label>Profile accent <select name="accent"><option value="classic" ${(prof?.profile_accent || "classic") === "classic" ? "selected" : ""}>Classic</option><option value="ocean" ${prof?.profile_accent === "ocean" ? "selected" : ""}>Ocean</option><option value="forest" ${prof?.profile_accent === "forest" ? "selected" : ""}>Forest</option><option value="sunset" ${prof?.profile_accent === "sunset" ? "selected" : ""}>Sunset</option><option value="midnight" ${prof?.profile_accent === "midnight" ? "selected" : ""}>Midnight</option></select></label>
  <button type="submit">Save Profile</button>
</form>`
        : "";

      const signForm = user
        ? `<form method="post" action="${profileUrl}" style="margin:12px 0; display:flex; gap:6px;">
  <input type="hidden" name="action" value="sign-guestbook">
  <input name="body" type="text" maxlength="300" placeholder="Leave a note on ${escapeHtml(targetUser.username)}'s wall..." required style="flex:1;">
  <button type="submit">Sign Wall</button>
</form>`
        : `<p class="hint"><a href="/">Log in</a> to sign ${escapeHtml(targetUser.username)}'s guestbook.</p>`;

      const wallHtml = wallNotes.length
        ? `<ul class="update-list">` +
          wallNotes
            .map((w) => {
              const canDel = user !== null && (isOwner || user.id === w.author_id || canModerate(user.roles));
              const delBtn = canDel
                ? ` <form method="post" action="${profileUrl}" class="inline"><input type="hidden" name="action" value="delete-guestbook"><input type="hidden" name="id" value="${w.id}"><button type="submit" class="link">Delete</button></form>`
                : "";
              return `<li><a href="/u/${encodeURIComponent(w.author_name)}"><strong>${escapeHtml(w.author_name)}</strong></a>: ${escapeHtml(w.body)}${delBtn}</li>`;
            })
            .join("") +
          `</ul>`
        : '<p class="hint">No guestbook notes yet. Be the first to say hi!</p>';

      const html =
        el("p", 'class="hint"', '<a href="/">Back to chat</a> · <a href="/members">All Members</a> · <a href="/neighborhood">Neighborhood</a>') +
        el("h2", "", `${escapeHtml(targetUser.username)}'s Profile`) +
        feedback +
        socialActions +
        `<div class="user-profile-card profile-accent-${escapeHtml(prof?.profile_accent || "classic")}">
          ${prof?.profile_banner ? '<p class="profile-banner">' + escapeHtml(prof.profile_banner) + '</p>' : ''}
          <p style="margin:4px 0;"><strong>Status:</strong> ${statusText}</p>
          <p style="margin:4px 0;"><strong>Currently Reading:</strong> ${readingText}</p>
          <p style="margin:4px 0;"><strong>Stats:</strong> ${cookiesTotal} cookies baked · ${postsTotal} neighborhood posts</p>
          <p style="margin:4px 0;"><strong>Social:</strong> ${socialCounts[0]?.total || 0} followers · ${socialCounts[1]?.total || 0} following · ${socialCounts[2]?.total || 0} friends</p>
          <hr style="border:1px solid #000; margin:10px 0;">
              <p style="margin:4px 0;"><strong>About ${escapeHtml(targetUser.username)}:</strong><br>${bioText}</p>
          ${quoteText}
        </div>` +
        editSection +
        (isOwner ? `<h3 class="role-directory">Notification Preferences</h3><form method="post" action="${profileUrl}" class="update-form"><input type="hidden" name="action" value="save-notifications"><label><input type="checkbox" name="dms" ${notificationPrefs?.dms !== 0 ? "checked" : ""}> Direct messages</label><label><input type="checkbox" name="neighborhood" ${notificationPrefs?.neighborhood !== 0 ? "checked" : ""}> Neighborhood replies</label><label><input type="checkbox" name="guestbook" ${notificationPrefs?.guestbook !== 0 ? "checked" : ""}> Guestbook notes</label><label><input type="checkbox" name="updates" ${notificationPrefs?.updates !== 0 ? "checked" : ""}> Site updates</label><label><input type="checkbox" name="follows" ${notificationPrefs?.follows !== 0 ? "checked" : ""}> New followers</label><label><input type="checkbox" name="friends" ${notificationPrefs?.friends !== 0 ? "checked" : ""}> Friend requests</label><label><input type="checkbox" name="mentions" ${notificationPrefs?.mentions !== 0 ? "checked" : ""}> Mentions</label><button type="submit">Save notification preferences</button></form>` : "") +
        `<h3 class="role-directory">${escapeHtml(targetUser.username)}'s Guestbook</h3>` +
        signForm +
        wallHtml;

      return page(`${targetUser.username} · onkindle`, html);
    }

        if (path === "/mail") {
      if (req.method !== "GET" && req.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      }
      if (!user) {
        return redirect("/?n=forbidden");
      }

      const withParam = (url.searchParams.get("with") || "").trim();

      if (req.method === "POST") {
        if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
        if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
          return new Response("Unsupported form type", { status: 415 });
        }

        const isAjax = req.headers.get("x-requested-with") === "XMLHttpRequest";
        const form = await req.formData();
        const action = String(form.get("action") || "");

        if (action === "pin-chat" || action === "unpin-chat") {
          const targetName = String(form.get("to") || "").trim();
          const target = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)").bind(targetName).first<{id:string}>();
          if (!target || target.id === user.id) return redirect("/mail?n=invalid");
          if (action === "pin-chat") await env.DB.prepare("INSERT INTO dm_pins (user_id, partner_id, created_at) VALUES (?,?,?) ON CONFLICT(user_id,partner_id) DO NOTHING").bind(user.id,target.id,Date.now()).run();
          else await env.DB.prepare("DELETE FROM dm_pins WHERE user_id = ? AND partner_id = ?").bind(user.id,target.id).run();
          return redirect("/mail");
        }

        if (action === "open-chat") {
          const targetName = String(form.get("to") || "").trim();
          if (!targetName) return redirect("/mail?n=invalid");
          const target = await env.DB.prepare(
            "SELECT id, username FROM users WHERE lower(username) = lower(?)"
          )
            .bind(targetName)
            .first<{ id: string; username: string }>();
          if (!target) return redirect("/mail?n=notfound");
          return redirect(`/mail?with=${encodeURIComponent(target.username)}`);
        }

        if (action === "typing" || action === "react-dm") {
          const targetName = String(form.get("to") || withParam).trim();
          const target = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)").bind(targetName).first<{id:string}>();
          if (!target || target.id === user.id) return Response.json({ok:false},{status:400});
          if (action === "typing") {
            await env.DB.prepare("INSERT INTO dm_typing (user_id, partner_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id, partner_id) DO UPDATE SET updated_at = excluded.updated_at").bind(user.id,target.id,Date.now()).run();
            return Response.json({ok:true});
          }
          const messageId = Number(form.get("message_id") || 0);
          const emoji = String(form.get("emoji") || "");
          if (!Number.isSafeInteger(messageId) || messageId < 1 || !["👍","❤️","😂","😭","🔥"].includes(emoji)) return Response.json({ok:false},{status:400});
          const message = await env.DB.prepare("SELECT id FROM direct_messages WHERE id = ? AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))").bind(messageId,user.id,target.id,target.id,user.id).first<{id:number}>();
          if (!message) return Response.json({ok:false},{status:404});
          const existing = await env.DB.prepare("SELECT emoji FROM dm_reactions WHERE message_id = ? AND user_id = ?").bind(messageId,user.id).first<{emoji:string}>();
          if (existing?.emoji === emoji) await env.DB.prepare("DELETE FROM dm_reactions WHERE message_id = ? AND user_id = ?").bind(messageId,user.id).run();
          else await env.DB.prepare("INSERT INTO dm_reactions (message_id,user_id,emoji,created_at) VALUES (?,?,?,?) ON CONFLICT(message_id,user_id) DO UPDATE SET emoji=excluded.emoji,created_at=excluded.created_at").bind(messageId,user.id,emoji,Date.now()).run();
          return Response.json({ok:true});
        }

        if (action === "send-dm") {
          const toName = String(form.get("to") || "").trim();
          const body = String(form.get("body") || "").trim();

          if (!toName || !body || body.length > 500) {
            return isAjax ? Response.json({ ok: false, error: "Message invalid or too long." }) : redirect("/mail?n=invalid");
          }

          const target = await env.DB.prepare(
            "SELECT id, username FROM users WHERE lower(username) = lower(?)"
          )
            .bind(toName)
            .first<{ id: string; username: string }>();

          if (!target) {
            return isAjax ? Response.json({ ok: false, error: "User not found." }) : redirect("/mail?n=notfound");
          }

          const now = Date.now();
          await env.DB.prepare(
            "INSERT INTO direct_messages (sender_id, sender_name, recipient_id, recipient_name, body, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
          )
            .bind(user.id, user.username, target.id, target.username, body, now)
            .run();
          await env.DB.prepare("INSERT INTO notifications (recipient_id,actor_name,kind,detail,created_at) VALUES (?,?,'dm',?,?)").bind(target.id,user.username,body.slice(0,180),now).run();

          if (isAjax) {
            return Response.json({ ok: true });
          }

          return redirect(`/mail?with=${encodeURIComponent(target.username)}`);
        }
      }

      if (withParam) {
        const partner = await env.DB.prepare(
          "SELECT id, username FROM users WHERE lower(username) = lower(?)"
        )
          .bind(withParam)
          .first<{ id: string; username: string }>();

        if (!partner) {
          return redirect("/mail?n=notfound");
        }

        await env.DB.prepare(
          "UPDATE direct_messages SET is_read = 1 WHERE sender_id = ? AND recipient_id = ? AND is_read = 0"
        )
          .bind(partner.id, user.id)
          .run();

        const { results: thread } = await env.DB.prepare(
          `SELECT id, sender_name, body, created_at
           FROM direct_messages
           WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
           ORDER BY id DESC LIMIT 60`
        )
          .bind(user.id, partner.id, partner.id, user.id)
          .all<{ id: number; sender_name: string; body: string; created_at: number }>();

        const ordered = thread.reverse();
        const { results: reactionRows } = await env.DB.prepare("SELECT r.message_id, r.emoji, r.user_id, u.username FROM dm_reactions r JOIN users u ON u.id = r.user_id JOIN direct_messages d ON d.id = r.message_id WHERE (d.sender_id = ? AND d.recipient_id = ?) OR (d.sender_id = ? AND d.recipient_id = ?)").bind(user.id, partner.id, partner.id, user.id).all<{message_id:number;emoji:string;user_id:string;username:string}>();
        const reactionsByMessage = new Map<number, Array<{emoji:string;username:string;mine:boolean}>>();
        for (const reaction of reactionRows) { const list = reactionsByMessage.get(reaction.message_id) || []; list.push({emoji:reaction.emoji,username:reaction.username,mine:reaction.user_id===user.id}); reactionsByMessage.set(reaction.message_id,list); }
        const { results: typingRows } = await env.DB.prepare("SELECT user_id FROM dm_typing WHERE user_id = ? AND partner_id = ? AND updated_at > ?").bind(partner.id,user.id,Date.now()-7000).all<{user_id:string}>();
        if (url.searchParams.get("json") === "1") {
          return Response.json({messages:ordered.map((m)=>({id:m.id,sender:m.sender_name,body:m.body,when:updateDate(m.created_at),reactions:reactionsByMessage.get(m.id)||[]})),typing:typingRows.length>0},{headers:{"cache-control":"no-store"}});
        }

        const msgListHtml = ordered.length
          ? ordered
              .map(
                (m) =>
                  `<li class="dm-bubble-row ${m.sender_name === user.username ? "dm-outgoing" : "dm-incoming"}" data-id="${m.id}"><div class="dm-bubble"><div class="dm-bubble-meta"><a href="/u/${encodeURIComponent(m.sender_name)}">${escapeHtml(m.sender_name)}</a><time>${escapeHtml(updateDate(m.created_at))}</time></div><div class="dm-bubble-text">${escapeHtml(m.body)}</div><div class="dm-reaction-bar">${["👍","❤️","😂","😭","🔥"].map((emoji) => '<button type="button" class="dm-react" data-message="' + m.id + '" data-emoji="' + emoji + '">' + emoji + '</button>').join("")}</div><div class="dm-reactions">${(reactionsByMessage.get(m.id)||[]).map((x)=>'<span class="dm-reaction" title="'+escapeHtml(x.username)+'">'+x.emoji+'</span>').join("")}</div></div></li>`
              )
              .join("")
          : '<li class="empty" id="dm-empty">No messages yet. Say hi!</li>';

        const partnerUrl = `/mail?with=${encodeURIComponent(partner.username)}`;

        const html =
          el("p", 'class="hint"', `<a href="/">Back to main chat</a> · <a href="/mail">All DMs</a> · <a href="/groups">Group Chats</a> · <a href="/u/${encodeURIComponent(partner.username)}">${escapeHtml(partner.username)}'s Profile</a>`) +
          el("h2", "", `DM Chat with ${escapeHtml(partner.username)}`) +
          `<div id="dm-scroll" class="dm-scroll">
            <ul id="dm-messages" class="dm-messages">${msgListHtml}</ul>
          </div>
          <p id="dm-typing" class="dm-typing" aria-live="polite"></p>` +
          `<form id="dm-form" method="post" action="${partnerUrl}" class="dm-composer">
            <input type="hidden" name="action" value="send-dm">
            <input type="hidden" name="to" value="${escapeHtml(partner.username)}">
            <input id="dm-body" name="body" type="text" maxlength="500" autocomplete="off" placeholder="iMessage..." required>
            <button type="submit" aria-label="Send message">↑</button>
          </form>` +
          `<script>
          (function() {
            var box = document.getElementById('dm-scroll');
            var list = document.getElementById('dm-messages');
            var form = document.getElementById('dm-form');
            var input = document.getElementById('dm-body');
            var typing = document.getElementById('dm-typing');
            var lastTyping = 0;
            if (box) box.scrollTop = box.scrollHeight;

            function esc(s) {
              return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
            }

            function poll() {
              var xhr = new XMLHttpRequest();
              xhr.open('GET', '${partnerUrl}&json=1&_=' + Date.now(), true);
              xhr.onreadystatechange = function() {
                if (xhr.readyState !== 4 || xhr.status !== 200) return;
                try {
                  var data = JSON.parse(xhr.responseText);
                  if (!data.messages || !list) return;
                  var wasBottom = box ? (box.scrollHeight - box.scrollTop - box.clientHeight < 40) : true;
                  if (data.messages.length === 0) return;
                  var out = '';
                  for (var i = 0; i < data.messages.length; i++) {
                    var m = data.messages[i];
                    var reacts = (m.reactions || []).map(function(r) { return '<span class="dm-reaction" title="' + esc(r.username) + '">' + esc(r.emoji) + '</span>'; }).join('');
                    out += '<li class="dm-bubble-row ' + (m.sender === '${user.username}' ? 'dm-outgoing' : 'dm-incoming') + '" data-id="' + m.id + '"><div class="dm-bubble"><div class="dm-bubble-meta"><a href="/u/' + encodeURIComponent(m.sender) + '">' + esc(m.sender) + '</a><time>' + esc(m.when) + '</time></div><div class="dm-bubble-text">' + esc(m.body) + '</div><div class="dm-reaction-bar">' + ['👍','❤️','😂','😭','🔥'].map(function(e) { return '<button type="button" class="dm-react" data-message="' + m.id + '" data-emoji="' + e + '">' + e + '</button>'; }).join('') + '</div><div class="dm-reactions">' + reacts + '</div></div></li>';
                  }
                  list.innerHTML = out;
                  if (typing) typing.textContent = data.typing ? '${partner.username} is typing…' : '';
                  if (box && wasBottom) box.scrollTop = box.scrollHeight;
                } catch (e) {}
              };
              xhr.send();
            }

            if (input) input.addEventListener('input', function() {
              if (!input.value.trim() || Date.now() - lastTyping < 1800) return;
              lastTyping = Date.now();
              var tx = new XMLHttpRequest();
              tx.open('POST', '${partnerUrl}', true);
              tx.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
              tx.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
              tx.send('action=typing&to=' + encodeURIComponent('${partner.username}'));
            });
            if (list) list.addEventListener('click', function(e) {
              var button = e.target.closest('.dm-react');
              if (!button) return;
              var rx = new XMLHttpRequest();
              rx.open('POST', '${partnerUrl}', true);
              rx.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
              rx.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
              rx.onreadystatechange = function() { if (rx.readyState === 4) poll(); };
              rx.send('action=react-dm&to=' + encodeURIComponent('${partner.username}') + '&message_id=' + encodeURIComponent(button.getAttribute('data-message')) + '&emoji=' + encodeURIComponent(button.getAttribute('data-emoji')));
            });
            if (form) {
              form.addEventListener('submit', function(e) {
                e.preventDefault();
                var text = (input.value || '').trim();
                if (!text) return;
                input.value = '';
                var xhr = new XMLHttpRequest();
                xhr.open('POST', '${partnerUrl}', true);
                xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
                xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
                xhr.onreadystatechange = function() {
                  if (xhr.readyState === 4) poll();
                };
                xhr.send('action=send-dm&to=' + encodeURIComponent('${partner.username}') + '&body=' + encodeURIComponent(text));
              });
            }

            setInterval(poll, 3000);
          })();
          </script>`;

        return page(`DM: ${partner.username} · onkindle`, html);
      }

      const { results: pinnedRows } = await env.DB.prepare("SELECT partner_id FROM dm_pins WHERE user_id = ?").bind(user.id).all<{partner_id:string}>();
      const pinnedIds = new Set(pinnedRows.map((row) => row.partner_id));
      const { results: recentDms } = await env.DB.prepare(
        `SELECT sender_id, sender_name, recipient_id, recipient_name, body, is_read, created_at
         FROM direct_messages
         WHERE sender_id = ? OR recipient_id = ?
         ORDER BY id DESC LIMIT 100`
      )
        .bind(user.id, user.id)
        .all<{ sender_id: string; sender_name: string; recipient_id: string; recipient_name: string; body: string; is_read: number; created_at: number }>();

      const convos = new Map<string, { otherName: string; lastBody: string; unread: boolean; when: number }>();
      for (const m of recentDms) {
        const isIncoming = m.recipient_id === user.id;
        const otherId = isIncoming ? m.sender_id : m.recipient_id;
        const otherName = isIncoming ? m.sender_name : m.recipient_name;
        if (!convos.has(otherId)) {
          convos.set(otherId, {
            otherName,
            lastBody: (isIncoming ? "" : "You: ") + m.body,
            unread: isIncoming && m.is_read === 0,
            when: m.created_at,
          });
        }
      }

      const nParam = url.searchParams.get("n");
      const feedback =
        nParam === "notfound"
          ? notice("No user found with that username.", "error")
          : nParam === "invalid"
          ? notice("Please enter a valid username.", "error")
          : "";

      const convoListHtml = convos.size
        ? `<ul class="update-list">` +
          Array.from(convos.entries()).sort((a,b) => Number(pinnedIds.has(b[0]))-Number(pinnedIds.has(a[0])) || b[1].when-a[1].when)
            .map(([id,c]) => `<li><a href="/mail?with=${encodeURIComponent(c.otherName)}"><strong>${pinnedIds.has(id) ? "📌 " : ""}${escapeHtml(c.otherName)}</strong></a>${c.unread ? ' <span class="role-badge">NEW</span>' : ""} <span class="hint">(${updateDate(c.when)})</span><br><span class="hint">${escapeHtml(c.lastBody.slice(0,80))}</span><form method="post" action="/mail" class="inline"><input type="hidden" name="to" value="${escapeHtml(c.otherName)}"><input type="hidden" name="action" value="${pinnedIds.has(id) ? "unpin-chat" : "pin-chat"}"><button class="link" type="submit">${pinnedIds.has(id) ? "Unpin" : "Pin"}</button></form></li>`).join("") + `</ul>`
        : '<p class="hint">No conversations yet. Type a username above to start chatting!</p>';

      const html =
        el("p", 'class="hint"', '<a href="/">Back to main chat</a> · <a href="/members">Members</a> · <a href="/neighborhood">Neighborhood</a>') +
        el("h2", "", "Direct Message Chats") +
        '<a class="home-action" href="/groups"><strong>👥 Group Chats</strong><span class="hint">Create a group, invite friends, and chat together →</span></a>' +
        el("p", 'class="lede"', "Type a member's username to open a live 1-on-1 chat.") +
        feedback +
        `<form method="post" action="/mail" style="display:flex; gap:6px; margin:12px 0;">
          <input type="hidden" name="action" value="open-chat">
          <input name="to" type="text" maxlength="30" placeholder="Enter exact username to chat..." required style="flex:1; padding:8px;">
          <button type="submit" style="padding:8px 14px;">Open Chat</button>
        </form>` +
        `<h3 class="role-directory">Your Conversations</h3>` +
        convoListHtml;

      return page("Direct Messages · onkindle", html);
    }
    if (path === "/report") {
      if (req.method !== "GET" && req.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      }
      if (!user) {
        return redirect("/?n=forbidden");
      }

      if (req.method === "POST") {
        if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
        if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
          return new Response("Unsupported form type", { status: 415 });
        }

        const form = await req.formData();
        const targetName = String(form.get("target") || "").trim();
        const reason = String(form.get("reason") || "").trim();

        if (!targetName || !reason || reason.length > 500) {
          return redirect("/report?n=invalid");
        }

        await env.DB.prepare(
          "INSERT INTO user_reports (reporter_id, reporter_name, reported_name, reason, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)"
        )
          .bind(user.id, user.username, targetName, reason, Date.now())
          .run();

        return redirect("/report?n=sent");
      }

      const prefillUser = (url.searchParams.get("user") || "").trim();
      const nParam = url.searchParams.get("n");
      const feedback =
        nParam === "sent"
          ? notice("Report submitted! A Mod, Dev, or Owner will review it shortly.")
          : nParam === "invalid"
          ? notice("Enter a username/subject and a reason under 500 characters.", "error")
          : "";

      const html =
        el("p", 'class="hint"', '<a href="/">Back to chat</a> · <a href="/members">Members</a>') +
        el("h2", "", "Submit a Report") +
        el("p", 'class="lede"', "Send a private report directly to Mods, Devs, and Owners.") +
        feedback +
        `<form method="post" action="/report" class="update-form">
          <label>Username or Message Info <input name="target" type="text" maxlength="60" value="${escapeHtml(prefillUser)}" placeholder="Who or what are you reporting?" required></label>
          <label>What happened? <textarea name="reason" rows="4" maxlength="500" placeholder="Describe the issue clearly..." required></textarea></label>
          <button type="submit">Send Report to Staff</button>
        </form>`;

      return page("Report · onkindle", html);
    }

if (path === "/moderation") {
if (!user) return redirect("/");
if (!canModerate(user.roles)) return new Response("Only chat staff can open this page.", { status: 403 });
if (req.method === "POST") {
if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
const form = await req.formData();
const action = String(form.get("action") || "");        if (action === "resolve-report") {
          const repId = Number(form.get("id") || 0);
          if (repId > 0) {
            await env.DB.prepare("UPDATE user_reports SET status = 'resolved' WHERE id = ?").bind(repId).run();
          }
          return redirect("/moderation?n=saved");
        }
        if (action === "pin-banner") {
          const bannerText = String(form.get("banner") || "").trim().slice(0, 220);
          if (bannerText) {
            await env.DB.prepare(
              "INSERT INTO site_settings (key, value, updated_by, updated_at) VALUES ('announcement', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at"
            )
              .bind(bannerText, user.username, Date.now())
              .run();
          } else {
            await env.DB.prepare("DELETE FROM site_settings WHERE key = 'announcement'").run();
          }
          return redirect("/moderation?n=saved");
        }

if (action === "roles") {
if (!isOwner(user.roles)) return new Response("Only the owner can manage roles.", { status: 403 });
const targetId = String(form.get("account") || "");
const target = await env.DB.prepare("SELECT id, roles FROM users WHERE id = ?").bind(targetId).first<{ id: string; roles: string }>();
if (!target || target.id === user.id) return redirect("/moderation?n=locked");
const targetRoles: string[] = JSON.parse(target.roles || "[]");
const updatedRoles = replaceManagedRoles(targetRoles, form.getAll("role").filter((role) => role !== ""));
if (!updatedRoles) return redirect("/moderation?n=invalid");
const customLabel = String(form.get("custom_role") || "").trim().replace(/\s+/g, " ").slice(0, 24);
if (/[<>]/.test(customLabel)) return redirect("/moderation?n=invalid");
const preserved = updatedRoles.filter((role) => !role.startsWith("custom:"));
if (customLabel) preserved.push("custom:" + customLabel);
await env.DB.prepare("UPDATE users SET roles = ? WHERE id = ?").bind(JSON.stringify(preserved), target.id).run();
return redirect("/moderation?n=saved");
}

if (action === "temp-ban") {
const targetId = String(form.get("account") || "");
const duration = BAN_DURATIONS[String(form.get("duration") || "")];
const reason = String(form.get("reason") || "").trim();
if (!duration || duration > tempBanLimitMs(user.roles) || reason.length > 200) {
return redirect("/moderation?n=invalid");
}
const target = await env.DB.prepare("SELECT id, roles FROM users WHERE id = ?").bind(targetId).first<{ id: string; roles: string }>();
const targetRoles = target ? JSON.parse(target.roles || "[]") as string[] : [];
if (!target || target.id === user.id || roleLevel(user.roles) <= roleLevel(targetRoles)) {
return redirect("/moderation?n=locked");
}
const now = Date.now();
await env.DB.prepare("DELETE FROM bans WHERE kind = 'account' AND subject = ?").bind(target.id).run();
await env.DB.prepare("INSERT INTO bans (kind, subject, reason, created_by, created_at, expires_at) VALUES ('account', ?, ?, ?, ?, ?)")
.bind(target.id, reason || "Temporary moderation ban", user.id, now, now + duration).run();
return redirect("/moderation?n=ban-saved");
}

if (action === "ip-ban") {
if (!isOwner(user.roles)) return new Response("Only the owner can ban IP addresses.", { status: 403 });
const targetUserId = String(form.get("user_id") || "").trim();
const reason = String(form.get("reason") || "").trim();
if (!targetUserId || reason.length > 200) return redirect("/moderation?n=invalid");
const target = await env.DB.prepare(
  "SELECT u.id, u.username, i.ip FROM users u JOIN user_ips i ON i.user_id = u.id WHERE u.id = ?"
).bind(targetUserId).first<{ id: string; username: string; ip: string }>();
if (!target) return redirect("/moderation?n=ip-unavailable");
const targetIp = normalizeIp(target.ip);
if (!targetIp) return redirect("/moderation?n=ip-unavailable");
if (target.id === user.id || targetIp === clientIp) return redirect("/moderation?n=locked");
if (await activeBan(env, "ip", targetIp)) return redirect("/moderation?n=ban-exists");
await env.DB.prepare("INSERT INTO bans (kind, subject, reason, created_by, created_at, expires_at) VALUES ('ip', ?, ?, ?, ?, NULL)")
.bind(targetIp, reason || "IP moderation ban for " + target.username, user.id, Date.now()).run();
return redirect("/moderation?n=ban-saved");
}

if (action === "unban") {
const banIdValue = String(form.get("ban") || "");
if (!/^[1-9]\d*$/.test(banIdValue) || !Number.isSafeInteger(Number(banIdValue))) {
return redirect("/moderation?n=invalid");
}
const ban = await env.DB.prepare("SELECT id, kind, subject FROM bans WHERE id = ?")
.bind(Number(banIdValue)).first<{ id: number; kind: string; subject: string }>();
if (!ban) return redirect("/moderation?n=invalid");
if (ban.kind === "ip" && !isOwner(user.roles)) return new Response("Only the owner can remove IP bans.", { status: 403 });
if (ban.kind === "account" && !isOwner(user.roles)) {
const target = await env.DB.prepare("SELECT roles FROM users WHERE id = ?").bind(ban.subject).first<{ roles: string }>();
const targetRoles = target ? JSON.parse(target.roles || "[]") as string[] : [];
if (!target || roleLevel(user.roles) <= roleLevel(targetRoles)) return redirect("/moderation?n=locked");
}
await env.DB.prepare("DELETE FROM bans WHERE id = ?").bind(ban.id).run();
return redirect("/moderation?n=unbanned");
}
return redirect("/moderation?n=invalid");
}
      const { results: openReports } = await env.DB.prepare(
        "SELECT id, reporter_name, reported_name, reason, created_at FROM user_reports WHERE status = 'open' ORDER BY id DESC LIMIT 50"
      ).all<{ id: number; reporter_name: string; reported_name: string; reason: string; created_at: number }>();

      const reportsHtml = openReports.length
        ? `<ul class="update-list">` +
          openReports
            .map(
              (r) =>
                `<li><strong>${escapeHtml(r.reported_name)}</strong> <span class="hint">(reported by <a href="/u/${encodeURIComponent(r.reporter_name)}">${escapeHtml(r.reporter_name)}</a> · ${updateDate(r.created_at)})</span><br>${escapeHtml(r.reason)} <form method="post" action="/moderation" class="inline"><input type="hidden" name="action" value="resolve-report"><input type="hidden" name="id" value="${r.id}"><button type="submit" class="link">Resolve</button></form></li>`
            )
            .join("") +
          `</ul>`
        : '<p class="hint">No open reports right now.</p>';

const accounts = isOwner(user.roles)
  ? await env.DB.prepare("SELECT u.id, u.username, u.roles, i.ip AS last_ip FROM users u LEFT JOIN user_ips i ON i.user_id = u.id ORDER BY u.username ASC").all<{ id: string; username: string; roles: string; last_ip: string | null }>()
  : await env.DB.prepare("SELECT id, username, roles, NULL AS last_ip FROM users ORDER BY username ASC").all<{ id: string; username: string; roles: string; last_ip: string | null }>();
const rows = accounts.results.map((acc) => {
const accRoles: string[] = JSON.parse(acc.roles || "[]");
const heading = el("strong", 'class="role-account"', escapeHtml(acc.username));
const badges = namedRoles(accRoles).map((r) => el("span", 'class="role-badge"', r)).join(" ");
if (acc.id === user.id) return el("li", "", heading + badges + " " + el("span", 'class="hint"', "Your own roles are locked."));
const canBanTarget = roleLevel(user.roles) > roleLevel(accRoles);
if (!isOwner(user.roles) && !canBanTarget) {
return el("li", "", heading + badges + " " + el("span", 'class="hint"', "Higher-ranking staff are protected."));
}
let roleForm = "";
if (isOwner(user.roles)) {
const customRole = accRoles.find((role) => role.startsWith("custom:"))?.slice(7) || "";
const builtInRoles = accRoles.filter((role) => !role.startsWith("custom:"));
const roleOptions = [el("option", 'value=""' + (builtInRoles.length === 0 ? " selected" : ""), "Member")].concat(
managedRoles.map((role) => el("option", 'value="' + role + '"' + (builtInRoles.includes(role) ? " selected" : ""), roleLabels[role]))
).join("");
roleForm = el("form", 'method="post" action="/moderation" class="role-form"',
voidEl("input", 'type="hidden" name="action" value="roles"') +
voidEl("input", 'type="hidden" name="account" value="' + escapeHtml(acc.id) + '"') +
el("label", "", "Staff role " + el("select", 'name="role"', roleOptions)) +
el("label", "", "Custom role " + voidEl("input", 'type="text" name="custom_role" maxlength="24" value="' + escapeHtml(customRole) + '" placeholder="e.g. VIP, Artist, Tester"')) +
el("button", 'type="submit"', "Save roles")
);
}
const maxDuration = canBanTarget ? tempBanLimitMs(user.roles) : 0;
const durationOptions = [["hour", "1 hour"], ["sixHours", "6 hours"], ["day", "1 day"], ["twoDays", "2 days"]]
  .filter(([key]) => BAN_DURATIONS[key] <= maxDuration)
  .map(([key, label]) => el("option", 'value="' + key + '"', label))
  .join("");
const banForm = maxDuration
? el("form", 'method="post" action="/moderation" class="role-form ban-form"',
voidEl("input", 'type="hidden" name="action" value="temp-ban"') +
voidEl("input", 'type="hidden" name="account" value="' + escapeHtml(acc.id) + '"') +
el("label", "", "Temporary ban " + el("select", 'name="duration" required', durationOptions)) +
el("label", "", "Reason " + voidEl("input", 'type="text" name="reason" maxlength="200"')) +
el("button", 'type="submit"', "Ban account")
)
: "";
const ipBanForm = isOwner(user.roles) && acc.last_ip
? el("form", 'method="post" action="/moderation" class="role-form ban-form"',
voidEl("input", 'type="hidden" name="action" value="ip-ban"') +
voidEl("input", 'type="hidden" name="user_id" value="' + escapeHtml(acc.id) + '"') +
el("label", "", "Reason " + voidEl("input", 'type="text" name="reason" maxlength="200"')) +
el("button", 'type="submit"', "Ban this user's IP")
)
: "";
return el("li", "", heading + (badges || el("span", 'class="hint"', "Member")) + roleForm + banForm + ipBanForm);
}).join("");
const result = url.searchParams.get("n");
let feedback = "";
if (result === "saved") feedback = notice("Roles saved.");
else if (result === "locked") feedback = notice("That account’s roles can’t be edited here.", "error");
else if (result === "invalid") feedback = notice("That change was not valid.", "error");
else if (result === "ban-saved") feedback = notice("Ban saved.");
else if (result === "unbanned") feedback = notice("Ban removed.");
else if (result === "ban-exists") feedback = notice("That IP already has an active ban.", "error");
else if (result === "ip-unavailable") feedback = notice("That user has no saved IP address to ban.", "error");
const listSection = accounts.results.length ? el("ul", 'class="role-list"', rows) : el("p", 'class="hint"', "No chat accounts yet.");

let ipBanSection = "";
if (isOwner(user.roles)) {
const ipBanOptions = accounts.results
  .filter((acc) => acc.last_ip && acc.id !== user.id)
  .map((acc) => el("option", 'value="' + escapeHtml(acc.id) + '"', escapeHtml(acc.username)))
  .join("");
ipBanSection =
el("h3", 'class="role-directory"', "Ban a user's IP address") +
(ipBanOptions
? el("form", 'method="post" action="/moderation" class="role-form ban-form"',
voidEl("input", 'type="hidden" name="action" value="ip-ban"') +
el("label", "", "User " + el("select", 'name="user_id" required',
el("option", 'value="" selected disabled', "Select a user") + ipBanOptions)) +
el("label", "", "Reason " + voidEl("input", 'type="text" name="reason" maxlength="200"')) +
el("button", 'type="submit"', "Ban user's IP")
)
: el("p", 'class="hint"', "No users have a saved IP address yet."));
}

const { results: activeBans } = await env.DB.prepare(
"SELECT b.id, b.kind, b.subject, b.reason, b.expires_at, u.username FROM bans b LEFT JOIN users u ON b.kind = 'account' AND b.subject = u.id WHERE b.expires_at IS NULL OR b.expires_at > ? ORDER BY b.created_at DESC LIMIT 100"
).bind(Date.now()).all<{ id: number; kind: string; subject: string; reason: string; expires_at: number | null; username: string | null }>();
const banRows = activeBans
  .filter((ban) => ban.kind !== "ip" || isOwner(user.roles))
  .map((ban) => {
    const subject = ban.kind === "ip" ? ban.subject : ban.username || "Account";
    const expiry = ban.expires_at === null ? "Permanent" : new Date(ban.expires_at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
    return el("li", "", el("strong", "", escapeHtml(subject)) + " — " + escapeHtml(ban.reason) +
      " <span class=\"hint\">Until " + escapeHtml(expiry) + "</span> " +
      el("form", 'method="post" action="/moderation" class="inline"',
        voidEl("input", 'type="hidden" name="action" value="unban"') +
        voidEl("input", 'type="hidden" name="ban" value="' + ban.id + '"') +
        el("button", 'type="submit" class="link"', "Remove ban")
      )
    );
  }).join("");
const banList = el("h3", 'class="role-directory"', "Active bans") +
  (banRows ? el("ul", 'class="role-list"', banRows) : el("p", 'class="hint"', "No active bans."));

const html =
el("p", 'class="hint"', el("a", 'href="/"', "Back to chat")) +
el("h2", "", "Mod panel " + el("span", 'class="role-badge"', isOwner(user.roles) ? "Owner" : namedRoles(user.roles).join(" / "))) +
el("p", 'class="lede"', isOwner(user.roles)
  ? "Assign staff roles, temp-ban accounts for up to 2 days, and permanently IP-ban users."
  : user.roles.includes("dev")
    ? "Temp-ban lower-ranking accounts for up to 2 days."
    : "Temp-ban member accounts for up to 1 day.") +
        feedback +
      el("h3", 'class="role-directory"', `Open Reports (${openReports.length})`) +
      reportsHtml +
      
        el("h3", 'class="role-directory"', "Pinned Chat Announcement") +
        `<form method="post" action="/moderation" class="role-form ban-form">
          <input type="hidden" name="action" value="pin-banner">
          <label>Banner message (leave blank and save to clear) <input type="text" name="banner" maxlength="220" placeholder="e.g. Welcome to onkindle! Check out /updates for new features."></label>
          <button type="submit">Update Banner</button>
        </form>` +
      

ipBanSection +
el("h3", 'class="role-directory"', "Chat accounts") +
listSection;
return page("Mod panel · onkindle", html + banList);
}

if (path === "/groups") {
  if (!user) return redirect("/");
  if (req.method !== "GET" && req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });

  // Keep this feature self-initializing so it works on the existing D1 database
  // without requiring a separate manual SQL step.
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_group_members (group_id INTEGER NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', joined_at INTEGER NOT NULL, PRIMARY KEY (group_id, user_id))").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_group_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, user_id TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_chat_group_messages_group ON chat_group_messages (group_id, id)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_chat_group_members_user ON chat_group_members (user_id, group_id)").run();

  if (req.method === "POST") {
    if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
    const form = await req.formData();
    const action = String(form.get("action") || "");
    const groupId = Number(form.get("group_id") || 0);
    if (action === "create") {
      const name = String(form.get("name") || "").trim().replace(/\s+/g, " ");
      if (name.length < 2 || name.length > 40) return redirect("/groups?n=invalid");
      const now = Date.now();
      const result = await env.DB.prepare("INSERT INTO chat_groups (name, created_by, created_at) VALUES (?, ?, ?)").bind(name, user.id, now).run();
      const newId = Number(result.meta?.last_row_id || 0);
      if (!newId) return redirect("/groups?n=invalid");
      await env.DB.prepare("INSERT INTO chat_group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(newId, user.id, now).run();
      return redirect("/groups?id=" + newId);
    }
    const membership = Number.isSafeInteger(groupId) && groupId > 0
      ? await env.DB.prepare("SELECT role FROM chat_group_members WHERE group_id = ? AND user_id = ?").bind(groupId, user.id).first<{ role: string }>()
      : null;
    if (!membership) return redirect("/groups?n=denied");
    if (action === "send") {
      const body = String(form.get("body") || "").trim();
      if (!body || body.length > 500) return redirect("/groups?id=" + groupId + "&n=invalid");
      const recent = await env.DB.prepare("SELECT id FROM chat_group_messages WHERE group_id = ? AND user_id = ? AND created_at > ? LIMIT 1").bind(groupId, user.id, Date.now() - 1800).first();
      if (recent) return redirect("/groups?id=" + groupId + "&n=slow");
      await env.DB.prepare("INSERT INTO chat_group_messages (group_id, user_id, author, body, created_at) VALUES (?, ?, ?, ?, ?)").bind(groupId, user.id, user.username, body, Date.now()).run();
      return redirect("/groups?id=" + groupId);
    }
    if (action === "invite") {
      if (membership.role !== "owner" && membership.role !== "admin") return new Response("Only group admins can invite members.", { status: 403 });
      const name = String(form.get("username") || "").trim();
      const target = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)").bind(name).first<{ id: string }>();
      if (!target) return redirect("/groups?id=" + groupId + "&n=missing");
      await env.DB.prepare("INSERT OR IGNORE INTO chat_group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(groupId, target.id, Date.now()).run();
      return redirect("/groups?id=" + groupId + "&n=invited");
    }
    if (action === "leave") {
      if (membership.role === "owner") return redirect("/groups?id=" + groupId + "&n=owner");
      await env.DB.prepare("DELETE FROM chat_group_members WHERE group_id = ? AND user_id = ?").bind(groupId, user.id).run();
      return redirect("/groups?n=left");
    }
    if (action === "delete") {
      if (membership.role !== "owner") return new Response("Only the group owner can delete this group.", { status: 403 });
      await env.DB.batch([
        env.DB.prepare("DELETE FROM chat_group_messages WHERE group_id = ?").bind(groupId),
        env.DB.prepare("DELETE FROM chat_group_members WHERE group_id = ?").bind(groupId),
        env.DB.prepare("DELETE FROM chat_groups WHERE id = ? AND created_by = ?").bind(groupId, user.id)
      ]);
      return redirect("/groups?n=deleted");
    }
    return redirect("/groups?id=" + groupId);
  }

  const n = url.searchParams.get("n") || "";
  const feedback = n === "invalid" ? notice("Use a group name and message within the character limits.", "error")
    : n === "slow" ? notice("Please wait a moment before sending another message.", "error")
    : n === "missing" ? notice("That username was not found.", "error")
    : n === "invited" ? notice("Member added to the group.")
    : n === "left" ? notice("You left the group.")
    : n === "deleted" ? notice("Group deleted.")
    : n === "owner" ? notice("The owner must delete the group or transfer ownership first.", "error")
    : n === "denied" ? notice("You are not a member of that group.", "error") : "";
  const selectedId = Number(url.searchParams.get("id") || 0);
  const selected = Number.isSafeInteger(selectedId) && selectedId > 0
    ? await env.DB.prepare("SELECT id, name, created_by FROM chat_groups WHERE id = ?").bind(selectedId).first<{ id: number; name: string; created_by: string }>()
    : null;
  if (selected) {
    const membership = await env.DB.prepare("SELECT role FROM chat_group_members WHERE group_id = ? AND user_id = ?").bind(selected.id, user.id).first<{ role: string }>();
    if (!membership) return redirect("/groups?n=denied");
    const [members, messages] = await Promise.all([
      env.DB.prepare("SELECT u.username, m.role FROM chat_group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lower(u.username)").bind(selected.id).all<{ username: string; role: string }>(),
      env.DB.prepare("SELECT author, body, created_at FROM chat_group_messages WHERE group_id = ? ORDER BY id DESC LIMIT 100").bind(selected.id).all<{ author: string; body: string; created_at: number }>()
    ]);
    const memberHtml = members.results.map((m) => "<li><strong>" + escapeHtml(m.username) + "</strong> <span class=\"hint\">" + escapeHtml(m.role) + "</span></li>").join("");
    const messageHtml = messages.results.slice().reverse().map((m) => '<li class="group-message"><strong>' + escapeHtml(m.author) + '</strong><p>' + escapeHtml(m.body) + '</p><span class="hint">' + escapeHtml(updateDate(m.created_at)) + '</span></li>').join("");
    const ownerControls = membership.role === "owner" || membership.role === "admin"
      ? '<form method="post" action="/groups" class="role-form"><input type="hidden" name="group_id" value="' + selected.id + '"><input type="hidden" name="action" value="invite"><label>Add member by username <input name="username" maxlength="20" required></label><button type="submit">Add member</button></form>'
      : "";
    const deleteControl = membership.role === "owner"
      ? '<form method="post" action="/groups" class="inline" onsubmit="return confirm(\'Delete this group and its messages?\')"><input type="hidden" name="group_id" value="' + selected.id + '"><button class="secondary" name="action" value="delete" type="submit">Delete group</button></form>'
      : '<form method="post" action="/groups" class="inline"><input type="hidden" name="group_id" value="' + selected.id + '"><button class="secondary" name="action" value="leave" type="submit">Leave group</button></form>';
    const html = el("p", 'class="hint"', '<a href="/">Dashboard</a> · <a href="/groups">All group chats</a> · <a href="/mail">Direct messages</a>') +
      el("h2", "", escapeHtml(selected.name)) + feedback +
      '<section class="group-chat-layout"><div><h3>Messages</h3><ul class="group-message-list">' + (messageHtml || '<li class="hint">No messages yet. Start the conversation!</li>') + '</ul>' +
      '<form method="post" action="/groups" class="update-form"><input type="hidden" name="group_id" value="' + selected.id + '"><input type="hidden" name="action" value="send"><label>Message <textarea name="body" rows="3" maxlength="500" required placeholder="Write to the group..."></textarea></label><button type="submit">Send message</button></form></div>' +
      '<aside><h3>Members (' + members.results.length + ')</h3><ul class="role-list">' + memberHtml + '</ul>' + ownerControls + deleteControl + '</aside></section>';
    return page(escapeHtml(selected.name) + " · Group chat · onkindle", html);
  }
  if (selectedId) return redirect("/groups?n=missing");
  const groups = await env.DB.prepare("SELECT g.id, g.name, g.created_at, (SELECT COUNT(*) FROM chat_group_members m WHERE m.group_id = g.id) AS member_count, (SELECT COUNT(*) FROM chat_group_messages x WHERE x.group_id = g.id) AS message_count FROM chat_groups g JOIN chat_group_members mine ON mine.group_id = g.id WHERE mine.user_id = ? ORDER BY g.created_at DESC LIMIT 100").bind(user.id).all<{ id: number; name: string; created_at: number; member_count: number; message_count: number }>();
  const cards = groups.results.map((g) => '<li class="group-card"><a href="/groups?id=' + g.id + '"><strong>' + escapeHtml(g.name) + '</strong></a><p class="hint">' + g.member_count + ' members · ' + g.message_count + ' messages · Created ' + escapeHtml(updateDate(g.created_at)) + '</p></li>').join("");
  const html = el("p", 'class="hint"', '<a href="/">Back to dashboard</a> · <a href="/mail">Direct messages</a> · <a href="/friends">Friends</a>') +
    el("h2", "", "Group chats") +
    el("p", 'class="lede"', "Make a space for your friends, invite members, and keep the conversation together.") +
    feedback +
    '<form method="post" action="/groups" class="update-form"><input type="hidden" name="action" value="create"><label>Group name <input name="name" type="text" maxlength="40" minlength="2" placeholder="e.g. The crew" required></label><button type="submit">Create group</button></form>' +
    '<h3 class="role-directory">Your groups</h3>' + (cards ? '<ul class="group-list">' + cards + '</ul>' : '<p class="hint">You are not in any groups yet. Create one above to get started.</p>');
  return page("Group chats · onkindle", html);
}

return new Response("Not found", { status: 404 });
},
};
