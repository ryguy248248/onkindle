import type { Config, Context } from "@netlify/functions";
import { AuthError, admin, login, logout } from "@netlify/identity";
import { isAuthFormRequest } from "../../lib/auth.js";
import { redirect } from "../../lib/html.js";
import { isValidUsername, usernameToEmail } from "../../lib/username.js";

const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_BYTES = 72;

function credentials(form: FormData): { username: string; password: string } {
  return {
    username: String(form.get("username") || "").trim(),
    password: String(form.get("password") || ""),
  };
}

async function handleLogin(form: FormData): Promise<Response> {
  const { username, password } = credentials(form);
  if (!username || !password) return redirect("/?n=missing");
  if (!isValidUsername(username)) return redirect("/?n=bad-login");
  try {
    await login(usernameToEmail(username), password);
    return redirect("/");
  } catch {
    return redirect("/?n=bad-login");
  }
}

async function handleSignup(form: FormData): Promise<Response> {
  const { username, password } = credentials(form);
  if (!username || !password) return redirect("/?n=missing");
  if (!isValidUsername(username)) return redirect("/?n=bad-username");
  if (password.length < MIN_PASSWORD_LENGTH) return redirect("/?n=short-password");
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) return redirect("/?n=long-password");

  const email = usernameToEmail(username);
  try {
    // Admin-created users are confirmed immediately, so no email is involved.
    await admin.createUser({ email, password, data: { user_metadata: { full_name: username } } });
  } catch (error) {
    if (error instanceof AuthError && /already.*(?:registered|exists|in use|taken)/i.test(error.message)) {
      return redirect("/?n=username-taken");
    }
    console.warn("Identity account creation failed", error instanceof AuthError ? error.status ?? "no status" : "unexpected error");
    return redirect("/?n=signup-failed");
  }

  try {
    await login(email, password);
    return redirect("/");
  } catch {
    return redirect("/?n=created");
  }
}

export default async (req: Request, context: Context) => {
  if (req.method !== "POST") return redirect("/");

  const action = new URL(req.url).pathname.replace(/^\/auth\//, "");
  const form = await req.formData().catch(() => null);
  if (!form || !isAuthFormRequest(req, context, form)) return redirect("/?n=forbidden");

  if (action === "logout") {
    try {
      await logout();
    } catch {
      // Cookies are cleared regardless.
    }
    return redirect("/");
  }

  if (action === "login") return handleLogin(form);
  if (action === "signup") return handleSignup(form);
  return redirect("/");
};

export const config: Config = {
  path: ["/auth/login", "/auth/signup", "/auth/logout"],
};
