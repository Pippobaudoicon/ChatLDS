import assert from "node:assert/strict";
import { consentRequiredResponse } from "../../src/lib/db/consent-gate";
import {
  getUserPreferences,
  PRIVACY_POLICY_VERSION,
  setSensitiveDataConsent,
} from "../../src/lib/db/user-settings";

// One settings row in memory, standing in for the database.
let row: Record<string, unknown> | undefined;
let writes = 0;
const db = {
  query: { userSettings: { findFirst: async () => row } },
  insert: () => ({
    values: (values: Record<string, unknown>) => ({
      onConflictDoUpdate: () => {
        writes++;
        row = { defaultResponseStyle: "x", onboardingStatus: "pending", onboardingStep: 0, ...row, ...values };
        return { returning: async () => [row] };
      },
    }),
  }),
} as unknown as NonNullable<Parameters<typeof getUserPreferences>[1]>;

const gate = (userId: string) => consentRequiredResponse(userId, (id) => getUserPreferences(id, db));

void (async () => {
  // Guests: let through, nothing recorded.
  assert.equal(await gate("guest:x"), null);
  assert.equal((await getUserPreferences("guest:x", db)).sensitiveDataConsent, null);
  assert.equal(writes, 0);

  // First signed-in use records it, once.
  assert.equal(await gate("user_1"), null);
  assert.equal(row?.sensitiveDataConsentVersion, PRIVACY_POLICY_VERSION);
  assert.ok(row?.sensitiveDataConsentAt instanceof Date);
  assert.equal(await gate("user_1"), null);
  assert.equal(writes, 1);

  // Withdrawn: blocked, and not recorded again.
  await setSensitiveDataConsent("user_1", false, db);
  const refused = await gate("user_1");
  assert.equal(refused?.status, 403);
  assert.deepEqual(await refused?.json(), { error: "consent_required" });
  assert.equal((await getUserPreferences("user_1", db)).sensitiveDataConsent, null);
  assert.equal(writes, 2);

  // Turned back on by the user.
  await setSensitiveDataConsent("user_1", true, db);
  assert.equal(await gate("user_1"), null);
  console.log("consent gate: ok");
})();
