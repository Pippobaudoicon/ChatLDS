import type { Metadata } from "next";
import Link from "next/link";
import { UI_TEXT } from "@/components/chat/i18n";
import { LegalMailLink, LegalPageLayout } from "@/components/legal/LegalPageLayout";
import { WithdrawConsentButton } from "@/components/legal/WithdrawConsentButton";

export const metadata: Metadata = {
  title: "Privacy Policy | ChatLDS",
  description:
    "What personal data ChatLDS collects on the website and the Android app, which providers process it, how long it is kept, and how to delete it.",
  openGraph: {
    type: "website",
    title: "Privacy Policy | ChatLDS",
    description:
      "How ChatLDS handles accounts, chats, memory, feedback, voice features, cookies, payments, retention, deletion, and privacy requests.",
    siteName: "ChatLDS",
    url: "/privacy-policy",
  },
};

// Every statement here should match what the code does (rag-chat + chatlds-app).
// Change the policy in the same PR as any change to what data is collected or who receives it.

const H2 = "text-2xl font-semibold tracking-tight text-white";
const H3 = "text-lg font-semibold text-white";
const P = "leading-7 text-zinc-300";
const UL = "list-disc space-y-2 pl-5 leading-7 text-zinc-300";
const A =
  "font-medium text-emerald-300 underline decoration-emerald-500/50 underline-offset-4 transition hover:text-emerald-200";
const B = "font-semibold text-white";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4" aria-labelledby={id}>
      <h2 id={id} className={H2}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function PrivacyPolicyPage() {
  return (
    <LegalPageLayout
      accent="emerald"
      activePage="privacy"
      eyebrow="Legal"
      title="Privacy Policy"
      description="What ChatLDS collects when you use the website (chatlds.it) or the Android app, who processes it on our behalf, how long it is kept, and how you can delete it."
      notice={UI_TEXT.eng.app.unofficial}
      sidebar={
        <div className="mt-8 rounded-lg border border-white/10 bg-white/4 p-5 shadow-sm">
          <p className="text-sm font-semibold text-white">Last updated</p>
          <p className="mt-1 text-sm text-zinc-400">December 2, 2026</p>
        </div>
      }
    >
      <article className="rounded-lg border border-white/10 bg-zinc-900/70 p-6 shadow-xl shadow-black/30 sm:p-8 lg:p-10">
        <div className="max-w-none space-y-9">
          <p className="text-lg leading-8 text-zinc-300">
            ChatLDS is an AI assistant that answers questions using publicly
            available Latter-day Saint sources. This policy covers the website
            at chatlds.it and the ChatLDS Android app, which use the same
            account and the same servers. It describes what the service
            actually does today. ChatLDS is an independent, unofficial project
            and is not operated by The Church of Jesus Christ of Latter-day
            Saints. It is run by Tommaso Lo Piparo, an individual, who is the
            data controller for the personal data described here (&quot;we&quot;
            in this policy).
          </p>

          <Section id="sensitive-data" title="Your Questions May Reveal Your Beliefs">
            <p className={P}>
              ChatLDS is about faith. The questions you ask, the answers you
              receive, and anything you choose to tell the assistant can reveal
              your religious or philosophical beliefs. Under the EU General Data
              Protection Regulation (GDPR, Article 9) this is a special category
              of personal data that deserves extra care.
            </p>
            <p className={P}>
              We process this content only to answer you and to provide the
              features described below (chat history, memory, and feedback). It
              is stored with your account and sent to the service providers
              listed in this policy that are needed to produce an answer. Please
              do not share details about yourself or other people that you do
              not want stored. You can delete individual conversations at any
              time, or your whole account and all its data.
            </p>
          </Section>

          <Section id="consent" title="Your Consent">
            <p className={P}>
              We ask for your explicit consent (GDPR Article 9(2)(a)) to process
              what your messages reveal about your beliefs. On the website,
              before you send your first message, ChatLDS shows a separate
              checkbox, not ticked in advance, asking for this consent; you can
              chat only after ticking it and pressing Continue. This applies to
              guests and to signed-in users, however the account was created.
              We record when you gave consent and which version of this policy
              it was given under, linked to your account or, for guests, to the
              guest identifier in this browser. A guest who later creates an
              account is asked again.
            </p>
            <p className={P}>
              The Android app asks for the same consent in the same way: before
              your first message it shows the same text with a separate
              checkbox, not ticked in advance, and you can chat only after
              ticking it and pressing Continue. The consent is recorded on your
              account, so it applies on the website and in the app. Without
              this consent recorded ChatLDS does not build, update or use your
              memory (memory summaries, things the assistant is asked to
              remember, and memory from your feedback) and does not ask an AI
              model for follow-up suggestions.
            </p>
            <p className={P}>
              You can withdraw your consent at any time with the button below,
              in the browser where you use ChatLDS (signed in, it applies to
              your account), or in the Android app under Settings. Withdrawing does not affect processing that took
              place before, and ChatLDS will ask again before you send another
              message. It does not delete what is already stored: to remove it,
              delete your conversations or your account, or write to us.
            </p>
            <WithdrawConsentButton />
          </Section>

          <Section id="information-we-collect" title="Information We Collect">
            <h3 className={H3}>Account information</h3>
            <p className={P}>
              When you create an account or sign in, our authentication provider{" "}
              <strong className={B}>Clerk</strong> processes your name, email
              address, profile image, and how you sign in (Google, email and
              password, or a one-time email code). Clerk handles passwords;
              ChatLDS never sees them.
            </p>

            <h3 className={H3}>Conversations</h3>
            <p className={P}>We store your chats in our database so you can come back to them:</p>
            <ul className={UL}>
              <li>your questions and the assistant&apos;s answers, including earlier versions of regenerated answers;</li>
              <li>the sources cited in each answer;</li>
              <li>a conversation title, made from the first words of your first question;</li>
              <li>the response style and the source collections you chose;</li>
              <li>
                technical details about each answer, such as the AI model and
                provider used, token counts, cost, and timings.
              </li>
            </ul>

            <h3 className={H3}>Using ChatLDS without an account</h3>
            <p className={P}>
              On the website you can chat as a guest. We then set a cookie with
              a random identifier (kept for up to one year) and store your guest
              chats under it. If you
              later sign up or sign in on the same browser, those chats are
              moved to your account. To limit abuse, guest requests are also
              counted by IP address.
            </p>

            <h3 className={H3}>Memory</h3>
            <p className={P}>
              For signed-in users, ChatLDS keeps a memory so answers can take
              your preferences and past conversations into account. It contains:
            </p>
            <ul className={UL}>
              <li>
                a profile: a short summary plus preferences, facts, and feedback
                patterns. The assistant adds to it when you ask it to remember
                something or state a lasting preference, and it is also updated
                from your feedback;
              </li>
              <li>a summary of your recent conversations, with their main topics and preferences;</li>
              <li>weekly and monthly summaries of your recent conversations.</li>
            </ul>
            <p className={P}>
              These summaries are written by an AI model from your conversations
              and feedback, automatically on a regular schedule and, on paid
              plans, when you ask for a refresh. A short version is added to the
              instructions the AI model receives with each of your questions,
              and the assistant can read your full memory when it needs more
              detail. Memory is built, updated and used only if you have given the
              consent described in{" "}
              <a href="#consent" className={A}>
                Your Consent
              </a>
              . You can see your memory on the website&apos;s{" "}
              <Link href="/memory" className={A}>
                Memory page
              </Link>
              . Memory is not used for guests.
            </p>

            <h3 className={H3}>Feedback</h3>
            <p className={P}>
              When you rate an answer with a thumbs up or down, we store the
              rating, any comment you write, and a copy of the question, the
              answer, and its sources. Feedback from signed-in users who have
              given that consent also updates their memory.
            </p>

            <h3 className={H3}>Settings</h3>
            <p className={P}>
              Our database stores your default response style, your progress
              through the introductory tour, and your consent record (described
              above). Your interface language, search
              mode, and selected sources are stored on your device (in the
              browser&apos;s local storage, or in the Android app&apos;s
              private storage) and sent with each request.
            </p>

            <h3 className={H3}>Usage limits</h3>
            <p className={P}>
              Each plan has a limit on how many chat and search requests you can
              make in a period of time. To enforce it we keep counters of your
              recent requests, linked to your account or guest identifier (and,
              for guests, also to your IP address). The counters expire
              automatically when the limit period ends (for guests the period
              is 30 days), and a saved copy of your latest usage numbers
              expires after one day.
            </p>

            <h3 className={H3}>Payments</h3>
            <p className={P}>
              Paid plans bought on the website are managed with Clerk Billing,
              and payments are processed by{" "}
              <strong className={B}>Stripe</strong>. ChatLDS does not receive or
              store your full card details; for these plans we only learn which
              plan you are on and the status of your subscription.
            </p>
            <p className={P}>
              The Android app is distributed through{" "}
              <strong className={B}>Google Play</strong>, and ChatLDS Pro can be
              bought in the app as a Google Play subscription, billed by Google
              Play Billing. It renews automatically until you cancel it, which
              you do in Google Play (Play Store → Payments and subscriptions →
              Subscriptions), not in ChatLDS; cancelling stops future renewals
              and Pro stays active until the end of the period already paid.
              Refunds follow Google Play&apos;s policies.
            </p>
            <p className={P}>
              For a subscription bought through Google Play, Google handles the
              payment. Our server receives a purchase token (a code identifying
              the purchase) from the app or from Google&apos;s notifications and
              asks Google for the details of that purchase. We store, linked to
              your account: the purchase token, a one-way hash of your account
              identifier, the product and plan, the subscription status, when
              the paid period and your access end, whether it is set to renew,
              whether the purchase has been confirmed to Google, the token of
              any purchase that replaced it, and when we last updated the
              record. We do not store your card details.
            </p>

            <h3 className={H3}>Technical logs</h3>
            <p className={P}>
              Like any website, our hosting provider records technical request
              information, such as IP address, browser or device type, the page
              or API requested, the time, and error messages. We use it to run,
              secure, and fix the service.
            </p>
          </Section>

          <Section id="who-receives-your-data" title="Who Processes Your Data">
            <p className={P}>
              To answer a question, ChatLDS searches a library of Church
              publications and asks an AI model to write an answer from the
              passages it finds. These service providers process data on our
              behalf, under their own terms and privacy policies:
            </p>
            <ul className={UL}>
              <li>
                <strong className={B}>AI models, through Vercel AI Gateway.</strong>{" "}
                Your question, the recent messages of the conversation, a short
                version of your memory (and your full memory when the assistant
                needs it), and the retrieved passages are sent through Vercel AI
                Gateway to the third-party AI model provider that writes the
                answer. Other AI model calls also receive your question or the
                conversation to detect its language and translate or rephrase
                it for searching, to suggest follow-up questions, and to write
                memory summaries. The main models we currently use are: Claude Haiku
                5.5, made by Anthropic, for answers; DeepSeek V4.1 Flash, made
                by DeepSeek, for memory summaries; and the free version of NVIDIA
                Nemotron 3.5 Lightning, served by NVIDIA, for follow-up
                suggestions. Detecting the language of your question and
                translating it for searching use other models; rephrasing it
                uses the model that writes answers.
                Vercel AI Gateway chooses which company hosts each
                request, and we may change models over time. Write to us to know
                which models and providers are currently in use.
              </li>
              <li>
                <strong className={B}>Voyage AI</strong> receives the text of
                your search queries to turn them into numeric representations
                (embeddings) and to rank the passages found by relevance.
              </li>
              <li>
                <strong className={B}>Vector database</strong> (Qdrant or
                Pinecone) receives those numeric representations and search
                filters taken from your question, such as a scripture book and
                chapter or a conference speaker and year, but not the text of
                your question, and returns matching passages.
              </li>
              <li>
                <strong className={B}>Neon</strong> hosts the database with your
                conversations, memory, feedback, and settings.
              </li>
              <li>
                <strong className={B}>Upstash</strong> (Redis) holds short-lived
                data: search results cached for up to one hour under a one-way
                hash of the query, answers that are still being generated (so
                you can reconnect if you leave the page), usage counters, and
                &quot;stay signed in&quot; tokens.
              </li>
              <li>
                <strong className={B}>Vercel</strong> hosts the website and API,
                keeps the technical logs described above, and provides the
                analytics described below.
              </li>
              <li>
                <strong className={B}>Clerk</strong> provides sign-in, account
                management, and billing; <strong className={B}>Stripe</strong>{" "}
                processes payments for website plans.
              </li>
              <li>
                <strong className={B}>Google Play</strong> takes payment for
                subscriptions bought there. With every purchase you start in the
                Android app, the app gives Google Play a one-way hash of your
                account identifier, so that the purchase can be matched to your
                account. Our server sends Google the purchase token to check a
                subscription, to confirm the purchase (for some resubscriptions
                together with that hash), and to cancel its renewal when you
                delete your account.
              </li>
            </ul>
            <p className={P}>
              ChatLDS does not use your conversations to train AI models.
              Whether an AI provider keeps or uses the data it receives is
              governed by that provider&apos;s terms.
            </p>
            <h3 className={H3}>Follow-up suggestions: NVIDIA may keep your text</h3>
            <p className={P}>
              After each answer, ChatLDS asks the free version of NVIDIA
              Nemotron 3.5 Lightning, hosted by{" "}
              <strong className={B}>NVIDIA</strong> and reached through Vercel AI
              Gateway, to suggest follow-up questions. It receives your latest
              question and the beginning of the answer, which may reveal your
              religious beliefs. Its only purpose for ChatLDS is to offer
              you suggested next questions. Unlike the other providers, Vercel
              states that the provider of this free model may retain prompts
              (your question and the answer) and use them to improve its
              models, under its own terms; we cannot delete text it has kept.
              For this reason we treat it as sharing your data with a third
              party, not only as processing on our behalf. It happens only with
              the consent described in{" "}
              <a href="#consent" className={A}>
                Your Consent
              </a>
              : without it, no follow-up suggestions are requested.
            </p>
            <p className={P}>
              We do not sell your personal data, and we do not use it for
              advertising.
            </p>
          </Section>

          <Section id="how-we-use-information" title="How We Use Information">
            <ul className={UL}>
              <li>To answer your questions and keep your conversation history</li>
              <li>To personalize answers with memory and your settings</li>
              <li>To create and secure your account and keep you signed in</li>
              <li>To apply plan limits, manage subscriptions, and prevent abuse</li>
              <li>
                To improve answer quality, using feedback and measurements of
                speed and cost
              </li>
              <li>To provide support and handle privacy requests</li>
              <li>To comply with legal obligations</li>
            </ul>
          </Section>

          <Section id="voice" title="Microphone and Voice Features">
            <p className={P}>
              <strong className={B}>Dictation (Android app).</strong> When you
              tap the microphone, the app asks for microphone permission and
              uses your device&apos;s speech recognition service (on many
              devices this is provided by Google) to turn your speech into text.
              That service receives the audio and may process it on your device
              or on its own servers, according to its own terms. ChatLDS never
              receives or stores the audio: the app only receives the text,
              which it places in the message box, and nothing is sent until you
              send the message yourself.
            </p>
            <p className={P}>
              <strong className={B}>Read aloud (Android app).</strong> Answers
              are read by your device&apos;s text-to-speech engine. The app
              passes it the text of the answer; ChatLDS does not receive any
              audio.
            </p>
            <p className={P}>
              <strong className={B}>Experimental voice chat (website).</strong>{" "}
              If voice chat is offered to you, it is available only to
              signed-in users. Your browser asks for microphone permission and
              streams your voice directly to an OpenAI real-time voice model
              through Vercel AI Gateway, which answers aloud using the same
              source search. Voice transcripts are not saved in your chat
              history.
            </p>
          </Section>

          <Section id="cookies" title="Cookies, Local Storage, and Analytics">
            <ul className={UL}>
              <li>
                <strong className={B}>Sign-in cookies</strong> set by Clerk keep
                your session active.
              </li>
              <li>
                A <strong className={B}>&quot;stay signed in&quot; cookie</strong>{" "}
                (up to one year) lets the website sign you back in when your
                session expires. It is removed when you sign out.
              </li>
              <li>
                A <strong className={B}>guest cookie</strong> holds the random
                identifier for guest chats.
              </li>
              <li>
                <strong className={B}>Local storage</strong> remembers your
                language, search mode, sources, and which tips and prompts you
                have already seen. It also keeps a copy of your conversation
                list, including conversation titles, so the sidebar appears
                quickly.
              </li>
              <li>
                The website&apos;s <strong className={B}>service worker</strong>{" "}
                keeps copies of the pages you open, including chat pages, in
                your browser&apos;s cache, so the site loads faster and can open
                without a connection.
              </li>
              <li>
                <strong className={B}>Vercel Web Analytics and Speed Insights</strong>{" "}
                measure page views and page performance in aggregate.
              </li>
            </ul>
            <p className={P}>
              ChatLDS itself does not set advertising or cross-site tracking
              cookies. When you open the payment checkout, Clerk and Stripe
              load their own scripts, which may set their own cookies, for
              example for fraud prevention, and sign-up may include a
              bot-protection check run through Clerk. The Android app does not
              include analytics or advertising libraries.
            </p>
          </Section>

          <Section id="data-retention" title="Retention and Deletion">
            <ul className={UL}>
              <li>
                Account data, conversations, memory, feedback, and settings are
                kept until you delete them or delete your account. Google Play
                purchase records are kept until you delete your account.
              </li>
              <li>
                Deleting a conversation removes its messages and the feedback
                on it. It does not automatically remove what was already
                summarized into your memory; deleting your account does.
              </li>
              <li>
                Guest chats are not currently deleted automatically. Contact us
                if you want them removed.
              </li>
              <li>
                Cached search results expire after one hour. Usage counters and
                &quot;stay signed in&quot; tokens are not deleted with your
                account; they expire on their own, as described above.
              </li>
              <li>
                When you sign out or delete your account on the website, the
                browser you do it in clears the conversation list kept in local
                storage and the pages cached by the service worker. Other
                browsers you used keep their copies until you sign out there or
                clear this site&apos;s data. The Android app deletes its cached
                conversation list when you sign out.
              </li>
            </ul>
            <p className={P}>
              You can delete your account and its data at any time on the{" "}
              <Link href="/delete-account" className={A}>
                account deletion page
              </Link>{" "}
              or in the Android app under Settings → Delete account. This
              permanently deletes your conversations and messages, feedback,
              memory, settings, Google Play purchase records, and your Clerk
              account from our servers, and immediately cancels any active paid
              subscription bought on the website. A Google Play subscription
              that is set to renew is cancelled so that it does not renew, with
              no refund. This happens before anything is deleted: if the rest of
              the deletion fails, renewal stays off. Payment records held by
              Clerk, Stripe, and Google are kept according to their own terms.
            </p>
          </Section>

          <Section id="international-transfers" title="International Transfers">
            <p className={P}>
              Our service providers process data in countries other than your
              own, including the United States. The AI provider that serves a
              given request depends on the model and on Vercel AI Gateway&apos;s
              routing. Contact us if you want more details about these
              transfers.
            </p>
          </Section>

          <Section id="privacy-rights" title="Your Rights">
            <p className={P}>
              Depending on where you live, including in the European Economic
              Area, the United Kingdom, and Switzerland, you may have the right
              to access, correct, delete, restrict, or object to the processing
              of your personal data, to receive a copy of it in a portable
              format, and to withdraw your consent (see{" "}
              <a href="#consent" className={A}>
                Your Consent
              </a>
              ). You can also lodge a complaint with your local data
              protection authority.
            </p>
            <p className={P}>
              Many of these you can do yourself: delete conversations from the
              sidebar, see your memory on the website&apos;s Memory page, and
              delete your
              account. For anything else, write to us and we will answer as
              required by applicable law.
            </p>
          </Section>

          <Section id="children" title="Children">
            <p className={P}>
              You must be at least 14 years old to use ChatLDS, on the website
              or in the Android app. Under the GDPR (Article 8) and the laws of
              Italy and Spain, 14 is the age from which a person can consent on
              their own to an online service and to the processing described
              in{" "}
              <a href="#consent" className={A}>
                Your Consent
              </a>
              ; ChatLDS does not collect consent from parents, so users under
              14 may not use it. If you live in a country that sets a higher
              age for this consent, you need to have reached that age.
            </p>
            <p className={P}>
              If we learn that an account belongs to someone under 14, for
              example from a report by a parent or guardian, we close the
              account and delete its data as described in{" "}
              <a href="#data-retention" className={A}>
                Retention and Deletion
              </a>
              , including cancelling any subscription. If you believe a child
              under 14 is using ChatLDS or has given us personal data, contact
              us and we will act promptly.
            </p>
          </Section>

          <Section id="changes" title="Changes to This Policy">
            <p className={P}>
              When we change what we collect or who processes it, we update this
              page and the date at the top.
            </p>
          </Section>

          <Section id="contact" title="Contact">
            <p className={P}>
              The data controller is Tommaso Lo Piparo. For privacy questions,
              data access or deletion requests, write to{" "}
              <LegalMailLink accent="emerald" />.
            </p>
          </Section>
        </div>
      </article>
    </LegalPageLayout>
  );
}
