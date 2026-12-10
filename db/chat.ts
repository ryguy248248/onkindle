import { desc, eq, gt } from "drizzle-orm";
import { db } from "./index.js";
import { messages, profiles } from "./schema.js";

export function recentMessages(after = 0) {
  return db
    .select({ id: messages.id, author: messages.author, body: messages.body, createdAt: messages.createdAt, avatar: profiles.avatar })
    .from(messages)
    .leftJoin(profiles, eq(messages.userId, profiles.userId))
    .where(gt(messages.id, after))
    .orderBy(desc(messages.id))
    .limit(50);
}

export async function profileAvatar(userId: string): Promise<string | null> {
  const [profile] = await db.select({ avatar: profiles.avatar }).from(profiles).where(eq(profiles.userId, userId));
  return profile?.avatar ?? null;
}
