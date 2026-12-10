import type { Config } from "@netlify/functions";
import { eq } from "drizzle-orm";
import { profileAvatar } from "../../db/chat.js";
import { db } from "../../db/index.js";
import { profiles } from "../../db/schema.js";
import { currentUser, displayName, isSameOrigin } from "../../lib/auth.js";
import { avatarPalette, avatarSize, blankAvatar, isAvatar } from "../../lib/avatar.js";
import { escapeHtml, notice, page, redirect } from "../../lib/html.js";

function drawingGrid(avatar: string): string {
  return Array.from({ length: avatarSize }, (_, row) => {
    const cells = Array.from({ length: avatarSize }, (_, column) => {
      const index = row * avatarSize + column;
      const shade = avatar[index];
      return `<button type="button" class="pixel shade-${shade}" tabindex="${index === 0 ? 0 : -1}" aria-label="Row ${row + 1}, column ${column + 1}: ${avatarPalette[Number(shade)]}"></button>`;
    });
    return `<div class="pixel-row">${cells.join("")}</div>`;
  }).join("");
}

export default async (req: Request) => {
  const user = await currentUser();
  if (!user) return redirect("/");

  if (req.method === "POST") {
    if (!isSameOrigin(req)) return new Response("Open the profile page and try again.", { status: 403 });
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
      return new Response("Unsupported form type", { status: 415 });
    }
    const form = await req.formData();
    const action = form.get("action");
    if (action === "remove") {
      await db.delete(profiles).where(eq(profiles.userId, user.id));
      return redirect("/?n=avatar-removed");
    }
    const avatar = form.get("avatar");
    if (action !== "save" || !isAvatar(avatar)) return redirect("/profile?n=invalid-avatar");

    await db.insert(profiles).values({ userId: user.id, avatar }).onConflictDoUpdate({
      target: profiles.userId,
      set: { avatar },
    });
    return redirect("/?n=avatar-saved");
  }

  if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });

  const saved = await profileAvatar(user.id);
  const avatar = isAvatar(saved) ? saved : blankAvatar;
  const invalid = new URL(req.url).searchParams.get("n") === "invalid-avatar";
  const palette = avatarPalette.map((name, shade) => `<button type="button" class="shade-${shade}" aria-pressed="${shade === 3}">${name}</button>`).join("");

  return page(
    "Profile picture · onkindle",
    `<p class="hint"><a href="/">Back to chat</a></p>
<h2>Profile picture</h2>
<p class="lede">Draw a 16 × 16 pixel picture for <strong>${escapeHtml(displayName(user))}</strong>.</p>
${invalid ? notice("That picture couldn’t be saved. Try again.", "error") : ""}
<noscript><p class="notice">Turn on JavaScript to draw a profile picture.</p></noscript>
<form method="post" action="/profile" id="pixel-editor" class="pixel-editor" hidden>
<input type="hidden" name="avatar" id="pixel-data" value="${avatar}">
<div id="pixel-palette" class="pixel-palette" role="group" aria-label="Pixel colors">${palette}</div>
<p id="pixel-help" class="hint">Pick a shade, then tap a square. White erases. With a keyboard, use arrows to move and Space to paint.</p>
<div id="pixel-grid" class="pixel-grid" role="group" aria-label="16 by 16 drawing grid" aria-describedby="pixel-help">${drawingGrid(avatar)}</div>
<div class="pixel-actions">
<button type="submit" name="action" value="save">Save picture</button>
<button type="button" id="pixel-undo" disabled>Undo</button>
<button type="button" id="pixel-clear">Clear grid</button>
</div>
</form>
${saved ? `<form method="post" action="/profile" class="pixel-remove"><button type="submit" name="action" value="remove" class="link">Remove profile picture</button></form>` : ""}`,
    `<script src="/profile.js" defer></script>`,
  );
};

export const config: Config = {
  path: "/profile",
};
