# onkindle
website fo kindle

Cloudflare previews share the production D1 database, so preview activity can change live chat data.

## Database migrations

Apply pending D1 migrations before deploying Worker changes:

```sh
npx wrangler d1 migrations apply onkindle-db --remote
```

The online counter includes unique signed-in users whose chat tab has sent a heartbeat in the last 30 seconds. Tabs send heartbeats every 10 seconds.
 
