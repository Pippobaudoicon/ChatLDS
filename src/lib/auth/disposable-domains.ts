// Throwaway inboxes refused at sign-up. A subdomain of one counts too.
// ponytail: a short hand-kept list of the common ones, no external call; swap in a maintained
// list (github.com/disposable-email-domains) if sign-ups from others show up in security_events.
export const DISPOSABLE_DOMAINS = new Set([
  "10minutemail.com", "10minutemail.net", "20minutemail.com", "33mail.com", "anonbox.net",
  "burnermail.io", "byom.de", "discard.email", "discardmail.com", "dispostable.com",
  "dropmail.me", "emailondeck.com", "emailfake.com", "fakeinbox.com", "fakemail.net",
  "getairmail.com", "getnada.com", "guerrillamail.biz", "guerrillamail.com", "guerrillamail.de",
  "guerrillamail.info", "guerrillamail.net", "guerrillamail.org", "guerrillamailblock.com",
  "harakirimail.com", "incognitomail.org", "inboxbear.com", "inboxkitten.com", "jetable.org",
  "linshiyouxiang.net", "mail-temp.com", "mail.tm", "mailcatch.com", "maildrop.cc",
  "mailinator.com", "mailinator.net", "mailinator2.com", "mailnesia.com", "mailpoof.com",
  "mailsac.com", "mintemail.com", "mohmal.com", "moakt.com", "mytemp.email", "mytrashmail.com",
  "nada.email", "sharklasers.com", "grr.la", "pokemail.net", "spam4.me", "spamgourmet.com",
  "spambox.us", "spamdecoy.net", "temp-mail.io", "temp-mail.org", "tempail.com",
  "tempinbox.com", "tempmail.com", "tempmail.dev", "tempmail.net", "tempmailo.com",
  "tempr.email", "throwawaymail.com", "trashmail.com", "trashmail.de", "trashmail.net",
  "tmail.ws", "tmpmail.net", "tmpmail.org", "wegwerfmail.de", "yopmail.com", "yopmail.fr",
  "yopmail.net", "cool.fr.nf", "jetable.fr.nf", "zetmail.com", "emailtemporanea.net",
  "minuteinbox.com", "luxusmail.org", "1secmail.com", "1secmail.net", "1secmail.org",
]);

export function isDisposable(email: string) {
  const parts = email.toLowerCase().split("@").pop()!.split(".");
  return parts.some((_, i) => DISPOSABLE_DOMAINS.has(parts.slice(i).join(".")));
}
