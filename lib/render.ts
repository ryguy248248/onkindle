import { escapeHtml } from "./html.js";
import { renderAvatar } from "./avatar.js";
import { namedRoles } from "./roles.js";

export function formatTime(date: Date): string {
  return date.toISOString().slice(11, 16) + " UTC";
}

export function renderMessage(m: { id: number; author: string; body: string; createdAt: Date; avatar: string | null; chatFont?: string; chatShade?: string; roles?: readonly string[] }): string {
  const badges = namedRoles(m.roles).map((role) => `<span class="role-badge">${escapeHtml(role)}</span>`).join(" ");
  const fonts = ["georgia", "arial", "verdana", "times", "courier"];
  const shades = ["ink", "charcoal", "slate", "gray"];
  const font = fonts.indexOf(m.chatFont || "") >= 0 ? m.chatFont : "georgia";
  const shade = shades.indexOf(m.chatShade || "") >= 0 ? m.chatShade : "ink";
  return `<li class="msg message-font-${font} message-shade-${shade}" data-id="${m.id}">${renderAvatar(m.avatar)} <span class="who">${escapeHtml(m.author)}</span> ${badges} <span class="when">${formatTime(
    m.createdAt,
  )}</span><div class="text">${escapeHtml(m.body)}</div></li>`;
}
