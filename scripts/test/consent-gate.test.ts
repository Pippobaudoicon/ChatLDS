import assert from "node:assert/strict";
import { consentRequiredResponse } from "../../src/lib/db/consent-gate";

const none = async () => ({ sensitiveDataConsent: null });
const given = async () => ({ sensitiveDataConsent: { version: "v", consentedAt: "t" } });

void (async () => {
  const refused = await consentRequiredResponse("user_1", none);
  assert.equal(refused?.status, 403);
  assert.deepEqual(await refused?.json(), { error: "consent_required" });
  assert.equal(await consentRequiredResponse("user_1", given), null);
  assert.equal(await consentRequiredResponse("guest:x", none), null);
  console.log("consent gate: ok");
})();
