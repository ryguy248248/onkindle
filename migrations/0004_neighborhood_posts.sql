CREATE TABLE IF NOT EXISTS "neighborhood_posts" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "author" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "neighborhood_posts_created_at_idx" ON "neighborhood_posts" ("created_at");
