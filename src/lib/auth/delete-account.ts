import { clerkClient } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  conversationMemories,
  conversations,
  messageFeedback,
  userMemoryPeriods,
  playSubscriptions,
  stripeSubscriptions,
  userMemoryProfiles,
  userSettings,
} from "@/lib/db/schema";
import { cancelRenewable, playStore } from "@/lib/billing/play";
import { cancelStripe, stripeRows } from "@/lib/billing/stripe";

// Cancel paid billing first, Google Play then Stripe (a deleted user can't sign in
// to cancel later, and a failure here leaves nothing half-deleted), then wipe
// every table keyed by clerk_user_id, then the Clerk user. Deleting conversations
// also cascades to rag_messages (and any feedback still pointing at them).
// ponytail: db/clerk/cancelWeb are parameters only so the test can pass fakes;
// cancels immediately, no proration/refund handling.
export async function deleteAccount(
  userId: string,
  db = getDb(),
  clerk: typeof clerkClient = clerkClient,
  cancelWeb?: Parameters<typeof cancelStripe>[1]
) {
  // Both lookups first: a failed one must stop before anything is cancelled.
  const [play, web] = await Promise.all([playStore(db).findByUser(userId), stripeRows(userId, db)]);
  await cancelRenewable(play);
  await cancelStripe(web, cancelWeb);

  await db.batch([
    db.delete(playSubscriptions).where(eq(playSubscriptions.clerkUserId, userId)),
    db.delete(stripeSubscriptions).where(eq(stripeSubscriptions.clerkUserId, userId)),
    db.delete(messageFeedback).where(eq(messageFeedback.clerkUserId, userId)),
    db.delete(userMemoryPeriods).where(eq(userMemoryPeriods.clerkUserId, userId)),
    db.delete(conversationMemories).where(eq(conversationMemories.clerkUserId, userId)),
    db.delete(userMemoryProfiles).where(eq(userMemoryProfiles.clerkUserId, userId)),
    db.delete(userSettings).where(eq(userSettings.clerkUserId, userId)),
    db.delete(conversations).where(eq(conversations.clerkUserId, userId)),
  ]);

  try {
    await (await clerk()).users.deleteUser(userId);
  } catch (err) {
    // Already gone (retry) is success.
    if ((err as { status?: number }).status !== 404) throw err;
  }
}
