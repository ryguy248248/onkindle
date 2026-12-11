import { avatarPalette, avatarSize, blankAvatar, isAvatar, renderAvatar } from "../lib/avatar.js";
import { escapeHtml, notice, page, redirect } from "../lib/html.js";
import { renderMessage } from "../lib/render.js";
import { isOwner, namedRoles, replaceStaffRoles, roleLabels, staffRoles } from "../lib/roles.js";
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
        return withCookie(redirect("/"), await createSessionCookie(id, env));
      }
    }

    const user = await getCurrentUser(req, env);

    if (path === "/") {
      if (!user) return loginPage(url);
      const [recent, profileRow] = await Promise.all([
        recentMessages(env),
        env.DB.prepare("SELECT avatar FROM profiles WHERE user_id = ?").bind(user.id).first<{ avatar: string }>(),
      ]);
      const latestId = recent.length ? recent[0].id : 0;
      const roles = namedRoles(user.roles);
      const roleBadges = roles.map((role) => el("span", 'class="role-badge"', role)).join(" ");
      const modLink = isOwner(user.roles) ? el("a", 'class="mod-link" href="/moderation"', "Mod panel") : "";
      const listHtml = recent.length ? recent.map(renderMessage).join("\n") : el("li", 'class="empty" id="empty"', "No messages yet. Say hello!");

      const html =
        el("div", 'class="bar"',
          el("span", "", el("a", 'href="/profile"', renderAvatar(profileRow?.avatar ?? null) + " Edit profile picture")) +
           
el("form", 'method="post" action="/auth/logout" class="inline"', el("button", 'type="submit" class="link"', "Log out"))
) +
el("p", 'class="hint"', "Chatting as " + el("strong", "", escapeHtml(user.username)) + " " + roleBadges + " " + modLink) +
el("p", 'class="hint"', el("a", 'href="/updates"', "Site updates")) +
noticeFor(url) +
el("form", 'id="send" method="post" action="/api/messages" class="send"',
el("label", 'for="body" class="sr"', "Message") +
voidEl("input", 'id="body" name="body" type="text" maxlength="500" autocomplete="off" placeholder="Say something…" required') +
el("button", 'type="submit"', "Send")
) +
el("p", 'class="status" id="status"', "Newest messages are at the top. " + el("a", 'href="/"', "Refresh")) +
el("p", 'class="status online-counter"', "Online now: " + el("span", 'id="online-count"', "…")) +
el("ul", 'id="messages" class="messages" data-latest="' + latestId + '"', listHtml);
const head = el("noscript", "", voidEl("meta", 'http-equiv="refresh" content="30"')) + el("script", 'src="/chat.js" defer', "");
return page("Chat · onkindle", html, head);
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
el("button", 'type="button" id="pixel-undo" disabled', "Undo") +
el("button", 'type="button" id="pixel-clear"', "Clear grid") +
el("button", 'type="submit" name="action" value="remove" class="secondary"', "Remove picture")
)
);
return page("Profile picture · onkindle", html, el("script", 'src="/profile.js" defer', ""));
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
if (path === "/moderation") {
if (!user) return redirect("/");
if (!isOwner(user.roles)) return new Response("Only the chat owner can manage roles.", { status: 403 });
if (req.method === "POST") {
if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
const form = await req.formData();
const targetId = String(form.get("account") || "");
const requested = form.getAll("role");
const target = await env.DB.prepare("SELECT id, roles FROM users WHERE id = ?").bind(targetId).first<{ id: string; roles: string }>();
if (!target || target.id === user.id) return redirect("/moderation?n=locked");
const targetRoles: string[] = JSON.parse(target.roles || "[]");
if (isOwner(targetRoles)) return redirect("/moderation?n=locked");
const updatedRoles = replaceStaffRoles(targetRoles, requested);
if (!updatedRoles) return redirect("/moderation?n=invalid");
await env.DB.prepare("UPDATE users SET roles = ? WHERE id = ?").bind(JSON.stringify(updatedRoles), target.id).run();
return redirect("/moderation?n=saved");
}
const { results } = await env.DB.prepare("SELECT id, username, roles FROM users ORDER BY username ASC").all<{ id: string; username: string; roles: string }>();
const rows = results.map((acc) => {
const accRoles: string[] = JSON.parse(acc.roles || "[]");
const heading = el("strong", 'class="role-account"', escapeHtml(acc.username));
const badges = namedRoles(accRoles).map((r) => el("span", 'class="role-badge"', r)).join(" ");
if (isOwner(accRoles)) return el("li", "", heading + badges + " " + el("span", 'class="hint"', "Locked"));
const controls = staffRoles.map((role) =>
el("label", "", voidEl("input", 'type="checkbox" name="role" value="' + role + '"' + (accRoles.includes(role) ? " checked" : "")) + " " + roleLabels[role])
).join("");
const formHtml = el("form", 'method="post" action="/moderation" class="role-form"',
voidEl("input", 'type="hidden" name="account" value="' + escapeHtml(acc.id) + '"') +
controls +
el("button", 'type="submit"', "Save roles")
);
return el("li", "", heading + (badges || el("span", 'class="hint"', "Member")) + formHtml);
}).join("");
const result = url.searchParams.get("n");
let feedback = "";
if (result === "saved") feedback = notice("Roles saved.");
else if (result === "locked") feedback = notice("That account’s roles can’t be edited here.", "error");
else if (result === "invalid") feedback = notice("That role change was not valid.", "error");
const listSection = rows ? el("ul", 'class="role-list"', rows) : el("p", 'class="hint"', "No chat accounts yet.");

const html =
el("p", 'class="hint"', el("a", 'href="/"', "Back to chat")) +
el("h2", "", "Mod panel " + el("span", 'class="role-badge"', "Owner")) +
el("p", 'class="lede"', "Assign Mod or Dev to a chat account. Clear a role and save to remove it.") +
feedback +
listSection;
return page("Mod panel · onkindle", html);
}
return new Response("Not found", { status: 404 });
},
};
