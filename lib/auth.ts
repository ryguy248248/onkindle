import type { Context } from "@netlify/functions";
import { getUser, refreshSession, type User } from "@netlify/identity";

const AUTH_FORM_COOKIE = "__Host-onkindle-auth";
const AUTH_FORM_TOKEN = /^[a-f0-9-]{36}$/;

export function authFormToken(context: Context): string {
  const existing = context.cookies.get(AUTH_FORM_COOKIE);
  if (existing && AUTH_FORM_TOKEN.test(existing)) return existing;

  const token = crypto.randomUUID();
  context.cookies.set({ name: AUTH_FORM_COOKIE, value: token, path: "/", secure: true, httpOnly: true, sameSite: "Strict" });
  return token;
}

export function isAuthFormRequest(req: Request, context: Context, form: FormData): boolean {
  if (isSameOrigin(req)) return true;

  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  if ((origin && origin !== "null") || req.headers.has("referer")) return false;
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;

  const token = context.cookies.get(AUTH_FORM_COOKIE);
  return !!token && AUTH_FORM_TOKEN.test(token) && form.get("auth_token") === token;
}

// Same-origin check for form posts. Uses Origin when the browser sends it and
// falls back to Referer, since some older e-reader browsers omit Origin.
export function isSameOrigin(req: Request): boolean {
  const self = new URL(req.url).origin;
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") return origin === self;
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === self;
    } catch {
      return false;
    }
  }
  return false;
}

export async function currentUser(): Promise<User | null> {
  try {
    await refreshSession();
  } catch {
    // Fall through: getUser() returns null if the session is unusable.
  }
  return getUser();
}

export function displayName(user: User): string {
  const name = (user.name || "").trim();
  if (name) return name.slice(0, 40);
  return (user.email || "someone").split("@")[0].slice(0, 40);
}

