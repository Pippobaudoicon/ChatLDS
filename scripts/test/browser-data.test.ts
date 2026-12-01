/**
 * Browser chat data is cleared on sign-out and account deletion. Clerk signs
 * out with a soft router.push, so the root layout never remounts: the watcher
 * is fed the auth states a mounted layout sees, in order, with no new mount.
 *
 * Run: `pnpm run test:browser-data`
 */
import { clearChatBrowserData, createSignOutWatcher } from "@/lib/browser-data";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const feed = (signedOutParam: boolean, states: Array<[boolean, string | null]>) => {
  const watch = createSignOutWatcher(signedOutParam);
  return states.map(([loaded, userId]) => watch(loaded, userId));
};

check(
  "soft sign-out in a mounted layout clears once",
  feed(false, [[false, null], [true, "user_1"], [true, null], [true, null]]).join() ===
    "false,false,true,false"
);
check("switching account clears", feed(false, [[true, "user_1"], [true, "user_2"]]).join() === "false,true");
check("signing in (guest to user) keeps data", feed(false, [[true, null], [true, "user_1"]]).join() === "false,false");
check("plain load while signed out keeps data", feed(false, [[true, null]]).join() === "false");
check("full load with ?signed_out clears", feed(true, [[false, null], [true, null]]).join() === "false,true");

(async () => {
  const store = new Map([
    ["chat:conversations:user_1", "[]"],
    ["chat:conversations:guest", "[]"],
    ["chat:language", "eng"],
  ]);
  const storage = {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (key: string) => void store.delete(key),
  };
  const caches = new Set(["pages-v1", "static-v1"]);
  const cacheStorage = {
    keys: async () => [...caches],
    delete: async (name: string) => caches.delete(name),
  };
  await clearChatBrowserData(storage, cacheStorage);
  check("conversation lists removed, other keys kept", [...store.keys()].join() === "chat:language");
  check("service worker caches deleted", caches.size === 0);

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
