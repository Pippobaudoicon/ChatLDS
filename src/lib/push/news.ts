import { z } from "zod";
import { sendFcm } from "./fcm";

const text = z.object({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(300) });

/** One text per language; a language left out gets nothing. */
export const newsInput = z
  .object({ eng: text.optional(), ita: text.optional(), spa: text.optional() })
  .refine((news) => Object.values(news).some(Boolean), "Write it in at least one language");

/**
 * To every Android app that allows notifications, in its language. The apps subscribe to the
 * topic by themselves, so we keep no list. One Firebase project serves both apps: the "dev-"
 * topics are ChatLDS Dev's.
 */
export async function sendNews(news: z.infer<typeof newsInput>) {
  const prefix = process.env.VERCEL_ENV === "production" ? "" : "dev-";
  const sent: string[] = [];
  const failed: string[] = [];
  await Promise.all(
    Object.entries(news).map(async ([language, notification]) => {
      if (!notification) return;
      const res = await sendFcm({
        topic: `${prefix}news-${language}`,
        notification,
        // The tag: sent again after an unclear failure, it replaces the first one on the phone.
        android: { ttl: "86400s", notification: { channel_id: "news", tag: notification.title } },
      }).catch(() => null);
      if (!res?.ok) console.error("[push] news failed", { language, status: res?.status });
      (res?.ok ? sent : failed).push(language);
    })
  );
  return { sent, failed };
}
