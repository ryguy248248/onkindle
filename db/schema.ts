import { pgTable, serial, text, timestamp, index } from "drizzle-orm/pg-core";

export const messages = pgTable(
  "messages",
  {
    id: serial().primaryKey(),
    userId: text("user_id").notNull(),
    author: text().notNull(),
    body: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("messages_created_at_idx").on(t.createdAt)],
);

export const profiles = pgTable("profiles", {
  userId: text("user_id").primaryKey(),
  avatar: text().notNull(),
});
export const neighborhoodPosts = pgTable(
  "neighborhood_posts",
  {
    id: serial().primaryKey(),
    userId: text("user_id").notNull(),
    author: text().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("neighborhood_posts_created_at_idx").on(t.createdAt)],
);
