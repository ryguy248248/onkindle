import type { Config } from "@netlify/functions";
import { admin, type User } from "@netlify/identity";
import { currentUser, isSameOrigin } from "../../lib/auth.js";
import { escapeHtml, notice, page, redirect } from "../../lib/html.js";
import { isOwner, namedRoles, replaceStaffRoles, roleLabels, staffRoles } from "../../lib/roles.js";
import { chatUsername } from "../../lib/username.js";

const PAGE_SIZE = 20;
const MAX_PAGE = 10000;
const ACCOUNT_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function panelUrl(pageNumber: number, result?: string): string {
  return `/moderation?page=${pageNumber}${result ? `&n=${result}` : ""}`;
}

function accountRow(account: User, pageNumber: number): string {
  const username = chatUsername(account.email);
  if (!username) return "";
  const heading = `<strong class="role-account">${escapeHtml(username)}</strong>`;
  const badges = namedRoles(account.roles).map((role) => `<span class="role-badge">${role}</span>`).join(" ");
  if (isOwner(account.roles)) return `<li>${heading}${badges} <span class="hint">Locked</span></li>`;

  const controls = staffRoles.map((role) => `<label><input type="checkbox" name="role" value="${role}"${account.roles?.includes(role) ? " checked" : ""}> ${roleLabels[role]}</label>`).join("");
  return `<li>${heading}${badges || '<span class="hint">Member</span>'}
<form method="post" action="${escapeHtml(panelUrl(pageNumber))}" class="role-form" aria-label="Roles for ${escapeHtml(username)}">
<input type="hidden" name="account" value="${escapeHtml(account.id)}">
${controls}
<button type="submit">Save roles</button>
</form></li>`;
}

export default async (req: Request) => {
  if (req.method !== "GET" && req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  const headers = { "cache-control": "no-store" };
  if (req.method === "POST" && !isSameOrigin(req)) return new Response("Forbidden", { status: 403, headers });
  const session = await currentUser();
  if (!session) return redirect("/");

  const params = new URL(req.url).searchParams;
  const requestedPage = Number(params.get("page") ?? 1);
  const pageNumber = Number.isInteger(requestedPage) && requestedPage >= 1 && requestedPage <= MAX_PAGE ? requestedPage : 1;

  try {
    const actor = await admin.getUser(session.id);
    if (!isOwner(actor.roles)) return new Response("Only the chat owner can manage roles.", { status: 403, headers });

    if (req.method === "POST") {
      if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
        return new Response("Unsupported form type", { status: 415, headers });
      }
      const form = await req.formData();
      const targetId = form.get("account");
      const requested = form.getAll("role");
      if (typeof targetId !== "string" || !ACCOUNT_ID.test(targetId)) {
        return redirect(panelUrl(pageNumber, "invalid"));
      }
      const target = await admin.getUser(targetId);
      if (target.id === actor.id || isOwner(target.roles) || !chatUsername(target.email)) {
        return redirect(panelUrl(pageNumber, "locked"));
      }
      const roles = replaceStaffRoles(target.roles, requested);
      if (!roles) return redirect(panelUrl(pageNumber, "invalid"));
      await admin.updateUser(target.id, { app_metadata: { roles } });
      return redirect(panelUrl(pageNumber, "saved"));
    }

    const accounts = await admin.listUsers({ page: pageNumber, perPage: PAGE_SIZE });
    const rows = accounts.map((account) => accountRow(account, pageNumber)).join("");
    const result = params.get("n");
    const feedback = result === "saved" ? notice("Roles saved.")
      : result === "locked" ? notice("That account’s roles can’t be edited here.", "error")
      : result === "invalid" ? notice("That role change was not valid.", "error")
      : result === "failed" ? notice("Roles couldn’t be saved. Try again.", "error") : "";

    return page("Mod panel · onkindle", `<p class="hint"><a href="/">Back to chat</a></p>
<h2>Mod panel <span class="role-badge">Owner</span></h2>
<p class="lede">Assign Mod or Dev to a chat account. Clear a role and save to remove it.</p>
${feedback}
<h3 class="role-directory">Chat accounts</h3>
${rows ? `<ul class="role-list">${rows}</ul>` : '<p class="hint">No chat accounts on this page.</p>'}
<nav class="role-pages" aria-label="Account pages">
${pageNumber > 1 ? `<a href="${panelUrl(pageNumber - 1)}">Previous</a> · ` : ""}
Page ${pageNumber}
${accounts.length === PAGE_SIZE && pageNumber < MAX_PAGE ? ` · <a href="${panelUrl(pageNumber + 1)}">Next</a>` : ""}
</nav>`);
  } catch {
    if (req.method === "POST") return redirect(panelUrl(pageNumber, "failed"));
    return new Response("The role directory is unavailable. Try again shortly.", { status: 503, headers });
  }
};

export const config: Config = { path: "/moderation" };
