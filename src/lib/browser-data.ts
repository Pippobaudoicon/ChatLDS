/**
 * What this browser keeps of the chats: the sidebar's cached conversation list
 * (titles, `chat:conversations:<user>` in localStorage) and the service
 * worker's cached pages, which include /chat/<id>. Cleared on sign-out and
 * account deletion (see BrowserDataCleanup).
 */
export async function clearChatBrowserData(
  storage: Pick<Storage, "length" | "key" | "removeItem">,
  cacheStorage?: Pick<CacheStorage, "keys" | "delete">
): Promise<void> {
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith("chat:conversations:")) keys.push(key);
    }
    keys.forEach((key) => storage.removeItem(key));
  } catch {}
  try {
    if (cacheStorage) {
      const names = await cacheStorage.keys();
      await Promise.all(names.map((name) => cacheStorage.delete(name)));
    }
  } catch {}
}

/**
 * Decides, for each auth state the root layout sees, whether to clear. The
 * layout stays mounted across Clerk's soft (router.push) sign-out, so this
 * watches the signed-in user change instead of a URL read once on mount:
 * a signed-in user going away (sign-out, deletion) or being replaced clears.
 * On the first loaded state it clears only for a full page load that carries
 * `?signed_out` (the account-deletion fallback uses window.location).
 */
export function createSignOutWatcher(signedOutParam: boolean) {
  let previous: string | null | undefined;
  return (isLoaded: boolean, userId: string | null): boolean => {
    if (!isLoaded) return false;
    const clear = previous === undefined ? signedOutParam : previous !== null && previous !== userId;
    previous = userId;
    return clear;
  };
}
