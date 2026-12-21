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
import { authUsers } from "./schema";
import { cancelRenewable, playStore } from "@/lib/billing/play";
import { cancelStripe, stripeRows } from "@/lib/billing/stripe";

// Cancel paid billing first, Google Play then Stripe (a deleted user can't sign in
// to cancel later, and a failure here leaves nothing half-deleted), then wipe
// every table keyed by clerk_user_id with the account itself, then the Clerk user
// (until Clerk is closed: people who signed up here have none, which is a 404). Deleting conversations
// also cascades to rag_messages (and any feedback still pointing at them).
// ponytail: db/clerk/cancelWeb are parameters only so the test can pass fakes;
// cancels immediately, no proration/refund handling.
// clerkDeleted: false = that user is still in Clerk, so they could sign in on iOS and come back.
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
    // Sessions and sign-in methods go with it (cascade).
    db.delete(authUsers).where(eq(authUsers.id, userId)),
  ]);

  try {
    await (await clerk()).users.deleteUser(userId);
  } catch (err) {
    // Not thrown: everything here is gone, the session too, so a retry could only get a 401.
    if ((err as { status?: number }).status !== 404) {
      console.error("[account] deleted here, but not in Clerk: delete it there by hand", userId, err);
      return { clerkDeleted: false };
    }
  }
  return { clerkDeleted: true };
}
