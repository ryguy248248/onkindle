# onkindle
website fo kindle

## Cloudflare deployment

Apply database migrations before deploying Worker changes:

```sh
npx wrangler d1 migrations apply onkindle-db --remote
npx wrangler deploy
```

The moderation migration adds last-seen IP tracking and persistent account/IP bans.
 
