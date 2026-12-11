import { avatarPalette, avatarSize, blankAvatar, isAvatar, renderAvatar } from "../lib/avatar.js";
import { escapeHtml, notice, page, redirect } from "../lib/html.js";
import { renderMessage } from "../lib/render.js";
import { canModerate, isOwner, managedRoles, namedRoles, replaceManagedRoles, roleLabels, staffRoles } from "../lib/roles.js";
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

const BAN_DURATIONS: Record<string, number> = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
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
    const hostname = new URL("http://[" + ip + "]").hostname;
    return hostname.slice(1, -1).toLowerCase();
  } catch {
    return null;
  }
}

async function activeBan(env: Env, kind: "account" | "ip", subject: string) {
  return env.DB.prepare(
    "SELECT id, kind, subject, reason, expires_at FROM bans WHERE kind = ? AND subject = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 1"
  ).bind(kind, subject, Date.now()).first<{ id: number; kind: string; subject: string; reason: string; expires_at: number | null }>();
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

function loginPage(url: URL): Response {
  const body =
    el("p", 'class="lede"', "A live chat room made for the Kindle browser. Log in or create an account to join.") +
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

async function recentMessages(env: Env, after = 0) {
  const { results } = await env.DB.prepare(
    "SELECT m.id, m.author, m.body, m.created_at, p.avatar FROM messages m LEFT JOIN profiles p ON m.user_id = p.user_id WHERE m.id > ? ORDER BY m.id DESC LIMIT 50"
  ).bind(after).all<{ id: number; author: string; body: string; created_at: number; avatar: string | null }>();
  return results.map((r) => ({
    id: r.id,
    author: r.author,
    body: r.body,
    createdAt: new Date(r.created_at),
    avatar: r.avatar ?? null,
  }));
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
        const ban = await activeBan(env, "account", user.id);
        if (ban) return redirect("/?n=banned");
        if (clientIp) await env.DB.prepare("UPDATE users SET last_ip = ? WHERE id = ?").bind(clientIp, user.id).run();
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
        await env.DB.prepare("INSERT INTO users (id, username, password_hash, roles, last_ip) VALUES (?, ?, ?, ?, ?)")
          .bind(id, username, hash, roles, clientIp).run();
        return withCookie(redirect("/"), await createSessionCookie(id, env));
      }
    }

    const user = await getCurrentUser(req, env);
    if (user) {
      if (clientIp) await env.DB.prepare("UPDATE users SET last_ip = ? WHERE id = ? AND (last_ip IS NULL OR last_ip != ?)")
        .bind(clientIp, user.id, clientIp).run();
      if (await activeBan(env, "account", user.id)) {
        return new Response("This account is currently banned.", { status: 403 });
      }
    }

    if (path === "/") {
      if (!user) return loginPage(url);
      const [recent, profileRow] = await Promise.all([
        recentMessages(env),
        env.DB.prepare("SELECT avatar FROM profiles WHERE user_id = ?").bind(user.id).first<{ avatar: string }>(),
      ]);
      const latestId = recent.length ? recent[0].id : 0;
      const roles = namedRoles(user.roles);
      const roleBadges = roles.map((role) => el("span", 'class="role-badge"', role)).join(" ");
      const modLink = canModerate(user.roles) ? el("a", 'class="mod-link" href="/moderation"', "Mod panel") : "";
      const listHtml = recent.length ? recent.map(renderMessage).join("\n") : el("li", 'class="empty" id="empty"', "No messages yet. Say hello!");

      const html =
        el("div", 'class="bar"',
          el("span", "", el("a", 'href="/profile"', renderAvatar(profileRow?.avatar ?? null) + " Edit profile picture")) +
           
el("form", 'method="post" action="/auth/logout" class="inline"', el("button", 'type="submit" class="link"', "Log out"))
) +
el("p", 'class="hint"', "Chatting as " + el("strong", "", escapeHtml(user.username)) + " " + roleBadges + " " + modLink) +
noticeFor(url) +
el("form", 'id="send" method="post" action="/api/messages" class="send"',
el("label", 'for="body" class="sr"', "Message") +
voidEl("input", 'id="body" name="body" type="text" maxlength="500" autocomplete="off" placeholder="Say something…" required') +
el("button", 'type="submit"', "Send")
) +
el("p", 'class="status" id="status"', "Newest messages are at the top. " + el("a", 'href="/"', "Refresh")) +
el("ul", 'id="messages" class="messages" data-latest="' + latestId + '"', listHtml);
const head = el("noscript", "", voidEl("meta", 'http-equiv="refresh" content="30"')) + el("script", 'src="/chat.js" defer', "");
return page("Chat · onkindle", html, head);
}
if (path === "/api/messages") {
const wantsJson = (req.headers.get("accept") || "").includes("application/json");
const fail = (code: string, status: number) => wantsJson ? Response.json({ error: code }, { status }) : redirect("/?n=" + code);
if (!user) return fail("unauthorized", 401);
if (req.method === "GET") {
const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
const rows = await recentMessages(env, after);
return Response.json(
{ latest: rows.length ? rows[0].id : after, html: rows.map(renderMessage).join("") },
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
return wantsJson ? Response.json({ ok: true }, { status: 201 }) : redirect("/");
}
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
el("button", 'type="submit" name="action" value="remove" class="secondary"', "Remove picture")
)
);
return page("Profile picture · onkindle", html, el("script", 'src="/profile.js" defer', ""));
}
if (path === "/moderation") {
if (!user) return redirect("/");
if (!canModerate(user.roles)) return new Response("Only chat moderators can open this page.", { status: 403 });
if (req.method === "POST") {
if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
const form = await req.formData();
const action = String(form.get("action") || "");
if (action === "roles") {
if (!isOwner(user.roles)) return new Response("Only the chat owner can manage roles.", { status: 403 });
const targetId = String(form.get("account") || "");
const requested = form.getAll("role");
const target = await env.DB.prepare("SELECT id, roles FROM users WHERE id = ?").bind(targetId).first<{ id: string; roles: string }>();
if (!target || target.id === user.id) return redirect("/moderation?n=locked");
const targetRoles: string[] = JSON.parse(target.roles || "[]");
const updatedRoles = replaceManagedRoles(targetRoles, requested);
if (!updatedRoles) return redirect("/moderation?n=invalid");
await env.DB.prepare("UPDATE users SET roles = ? WHERE id = ?").bind(JSON.stringify(updatedRoles), target.id).run();
return redirect("/moderation?n=saved");
}

if (action === "temp-ban") {
const targetId = String(form.get("account") || "");
const duration = BAN_DURATIONS[String(form.get("duration") || "")];
const reason = String(form.get("reason") || "").trim();
if (!duration || reason.length > 200) return redirect("/moderation?n=invalid");
const target = await env.DB.prepare("SELECT id, roles FROM users WHERE id = ?").bind(targetId).first<{ id: string; roles: string }>();
if (!target || target.id === user.id) return redirect("/moderation?n=locked");
const targetRoles: string[] = JSON.parse(target.roles || "[]");
if (isOwner(targetRoles) || (!isOwner(user.roles) && targetRoles.some((role) => staffRoles.some((staff) => staff === role)))) {
return redirect("/moderation?n=locked");
}
const now = Date.now();
await env.DB.prepare("INSERT INTO bans (kind, subject, reason, created_by, created_at, expires_at) VALUES ('account', ?, ?, ?, ?, ?)")
.bind(target.id, reason || "Temporary moderation ban", user.id, now, now + duration).run();
return redirect("/moderation?n=ban-saved");
}

if (action === "ip-ban") {
if (!isOwner(user.roles)) return new Response("Only the chat owner can ban IP addresses.", { status: 403 });
const targetIp = normalizeIp(String(form.get("ip") || ""));
const reason = String(form.get("reason") || "").trim();
if (!targetIp || reason.length > 200) return redirect("/moderation?n=invalid");
if (targetIp === clientIp) return redirect("/moderation?n=locked");
if (await activeBan(env, "ip", targetIp)) return redirect("/moderation?n=ban-exists");
await env.DB.prepare("INSERT INTO bans (kind, subject, reason, created_by, created_at, expires_at) VALUES ('ip', ?, ?, ?, ?, NULL)")
.bind(targetIp, reason || "IP moderation ban", user.id, Date.now()).run();
return redirect("/moderation?n=ban-saved");
}

if (action === "unban") {
const banId = Number(form.get("ban"));
if (!Number.isSafeInteger(banId) || banId < 1) return redirect("/moderation?n=invalid");
const ban = await env.DB.prepare("SELECT id, kind FROM bans WHERE id = ?").bind(banId).first<{ id: number; kind: string }>();
if (!ban) return redirect("/moderation?n=invalid");
if (ban.kind === "ip" && !isOwner(user.roles)) return new Response("Only the chat owner can remove IP bans.", { status: 403 });
await env.DB.prepare("DELETE FROM bans WHERE id = ?").bind(ban.id).run();
return redirect("/moderation?n=unbanned");
}
return redirect("/moderation?n=invalid");
}
const { results } = await env.DB.prepare("SELECT id, username, roles, last_ip FROM users ORDER BY username ASC").all<{ id: string; username: string; roles: string; last_ip: string | null }>();
const rows = results.map((acc) => {
const accRoles: string[] = JSON.parse(acc.roles || "[]");
const heading = el("strong", 'class="role-account"', escapeHtml(acc.username));
const badges = namedRoles(accRoles).map((r) => el("span", 'class="role-badge"', r)).join(" ");
if (acc.id === user.id) return el("li", "", heading + badges + " " + el("span", 'class="hint"', "Your own roles are locked."));
if (!isOwner(user.roles) && (isOwner(accRoles) || accRoles.some((role) => staffRoles.some((staff) => staff === role)))) {
return el("li", "", heading + badges + " " + el("span", 'class="hint"', "Staff accounts are owner-managed."));
}
let roleForm = "";
if (isOwner(user.roles)) {
const controls = managedRoles.map((role) =>
el("label", "", voidEl("input", 'type="checkbox" name="role" value="' + role + '"' + (accRoles.includes(role) ? " checked" : "")) + " " + roleLabels[role])
).join("");
roleForm = el("form", 'method="post" action="/moderation" class="role-form"',
voidEl("input", 'type="hidden" name="action" value="roles"') +
voidEl("input", 'type="hidden" name="account" value="' + escapeHtml(acc.id) + '"') +
controls +
el("button", 'type="submit"', "Save roles")
);
}
const banForm = isOwner(accRoles) ? "" :
el("form", 'method="post" action="/moderation" class="ban-form"',
voidEl("input", 'type="hidden" name="action" value="temp-ban"') +
voidEl("input", 'type="hidden" name="account" value="' + escapeHtml(acc.id) + '"') +
el("label", "", "Temporary ban " +
el("select", 'name="duration" required',
el("option", 'value="hour"', "1 hour") +
el("option", 'value="day"', "1 day") +
el("option", 'value="week"', "7 days")
)) +
el("label", "", "Reason " + voidEl("input", 'type="text" name="reason" maxlength="200"')) +
el("button", 'type="submit"', "Ban account")
);
const ipBanForm = isOwner(user.roles) && acc.last_ip
? el("form", 'method="post" action="/moderation" class="ban-form"',
voidEl("input", 'type="hidden" name="action" value="ip-ban"') +
voidEl("input", 'type="hidden" name="ip" value="' + escapeHtml(acc.last_ip) + '"') +
el("span", 'class="hint"', "Last seen IP: " + escapeHtml(acc.last_ip) + " ") +
el("label", "", "Reason " + voidEl("input", 'type="text" name="reason" maxlength="200"')) +
el("button", 'type="submit"', "Ban this IP")
)
: "";
return el("li", "", heading + (badges || el("span", 'class="hint"', "Member")) + roleForm + banForm + ipBanForm);
}).join("");
const result = url.searchParams.get("n");
let feedback = "";
if (result === "saved") feedback = notice("Roles saved.");
else if (result === "locked") feedback = notice("That account’s roles can’t be edited here.", "error");
else if (result === "invalid") feedback = notice("That role change was not valid.", "error");
else if (result === "ban-saved") feedback = notice("Ban saved.");
else if (result === "unbanned") feedback = notice("Ban removed.");
else if (result === "ban-exists") feedback = notice("That IP already has an active ban.", "error");
const listSection = rows ? el("ul", 'class="role-list"', rows) : el("p", 'class="hint"', "No chat accounts yet.");

let ipBanSection = "";
if (isOwner(user.roles)) {
ipBanSection =
el("h3", 'class="role-directory"', "Ban an IP address") +
el("form", 'method="post" action="/moderation" class="ban-form"',
voidEl("input", 'type="hidden" name="action" value="ip-ban"') +
el("label", "", "IP address " + voidEl("input", 'type="text" name="ip" autocomplete="off" required')) +
el("label", "", "Reason " + voidEl("input", 'type="text" name="reason" maxlength="200"')) +
el("button", 'type="submit"', "Ban IP")
);
}

const { results: activeBans } = await env.DB.prepare(
"SELECT b.id, b.kind, b.subject, b.reason, b.expires_at, u.username FROM bans b LEFT JOIN users u ON b.kind = 'account' AND b.subject = u.id WHERE b.expires_at IS NULL OR b.expires_at > ? ORDER BY b.created_at DESC LIMIT 100"
).bind(Date.now()).all<{ id: number; kind: string; subject: string; reason: string; expires_at: number | null; username: string | null }>();
const banRows = activeBans
.filter((ban) => ban.kind !== "ip" || isOwner(user.roles))
.map((ban) => {
const subject = ban.kind === "ip" ? "IP address" : ban.username || "Account";
const expiry = ban.expires_at === null ? "Permanent" : new Date(ban.expires_at).toLocaleString();
return el("li", "", el("strong", "", escapeHtml(subject)) + " — " + escapeHtml(ban.reason) +
" <span class=\"hint\">Until " + escapeHtml(expiry) + "</span> " +
el("form", 'method="post" action="/moderation" class="inline"',
voidEl("input", 'type="hidden" name="action" value="unban"') +
voidEl("input", 'type="hidden" name="ban" value="' + ban.id + '"') +
el("button", 'type="submit" class="link"', "Remove ban")
));
}).join("");
const banList = el("h3", 'class="role-directory"', "Active bans") +
(banRows ? el("ul", 'class="role-list"', banRows) : el("p", 'class="hint"', "No active bans."));

const html =
el("p", 'class="hint"', el("a", 'href="/"', "Back to chat")) +
el("h2", "", "Mod panel " + el("span", 'class="role-badge"', isOwner(user.roles) ? "Owner" : "Moderator")) +
el("p", 'class="lede"', isOwner(user.roles)
? "Assign Owner, Mod, or Dev roles; temporarily ban accounts; or permanently ban an IP address."
: "Temporarily ban accounts. Only the owner can assign roles or ban IP addresses.") +
feedback +
ipBanSection +
el("h3", 'class="role-directory"', "Chat accounts") +
listSection;
return page("Mod panel · onkindle", html + banList);
}
return new Response("Not found", { status: 404 });
},
};
