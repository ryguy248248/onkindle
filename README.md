# onkindle
website fo kindle.

URL is https://github.com/xagoshen/onkindle.git

Cloudflare previews share the production D1 database, so preview activity can change live chat data.

## Database migrations

Apply pending D1 migrations before deploying Worker changes:

```sh
npx wrangler d1 migrations apply onkindle-db --remote
```

The online counter includes unique signed-in users whose chat tab has sent a heartbeat in the last 90 seconds.

The owner may assign one role per account (Owner, Dev, Mod, or Member). Devs may temporarily ban lower-ranked accounts for up to 2 days; Mods may temp-ban members for up to 1 day. Only the owner can issue IP bans. Before deploying moderation changes, apply pending migrations to `onkindle-db` with `npx wrangler d1 migrations apply onkindle-db --remote`, or run `migrations/0003_staff_moderation.sql` in the production D1 Console. The Worker stores each signed-in account's most recently observed Cloudflare client IP for owner-only IP-ban controls.

The public `/updates` page lets the site owner publish, edit, and delete update-log entries. Apply the pending migrations to the production `onkindle-db` database before using it.
oh and btw collabortraers should see this idk if they will 
