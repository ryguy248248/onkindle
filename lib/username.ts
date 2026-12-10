// Accounts are username-only. Netlify Identity still needs an email per user,
// so each username maps to an internal, never-mailed address.
const USER_DOMAIN = "users.onkindle.invalid";

export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;

export function isValidUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username);
}

export function usernameToEmail(username: string): string {
  return `${username.toLowerCase()}@${USER_DOMAIN}`;
}

export function chatUsername(email: string | undefined): string | null {
  const [username, domain] = (email ?? "").toLowerCase().split("@");
  return domain === USER_DOMAIN && email?.toLowerCase() === usernameToEmail(username) && isValidUsername(username)
    ? username : null;
}
