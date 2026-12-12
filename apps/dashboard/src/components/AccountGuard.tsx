import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ApiError, api, bindWorkspaceSession } from "../lib/api.js";
import { keys, useMe } from "../lib/queries.js";

type BufferSnapshot = { id: string; text: string };
export const SessionRecovery = createContext<RefObject<
  (() => BufferSnapshot | null) | null
> | null>(null);

/** One identity per document. A late mutation may still finish after a switch.
 * Never mount another account against that QueryClient, even after a refetch. */
export function AccountGuard({ children }: { children: ReactNode }) {
  const me = useMe();
  const client = useQueryClient();
  const original = useRef<string | undefined>(undefined);
  const snapshot = useRef<(() => BufferSnapshot | null) | null>(null);
  const [lock, setLock] = useState<{ buffer: BufferSnapshot | null } | null>(null);
  const [message, setMessage] = useState("");
  const [bound, setBound] = useState(false);
  const locked = useRef(false);
  const current = me.data?.id;
  const denied =
    me.error instanceof ApiError &&
    (me.error.status === 401 || me.error.status === 403 || me.error.code === "unauthorized");
  const pause = useCallback(
    (force: boolean) => {
      if (locked.current) return true;
      const buffer = snapshot.current?.() ?? null;
      if (!force && !buffer) return false;
      locked.current = true;
      setLock({ buffer });
      void client.cancelQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      return true;
    },
    [client],
  );
  useLayoutEffect(() => {
    if (denied || (original.current && current && original.current !== current)) pause(true);
    else if (!original.current && current) {
      original.current = current;
      setBound(true);
    }
  }, [current, denied, pause]);
  useLayoutEffect(() => {
    if (!bound || !original.current) return;
    return bindWorkspaceSession({
      accountId: original.current,
      pause,
      locked: () => locked.current,
    });
  }, [bound, pause]);
  useEffect(() => {
    if (lock) client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
  }, [client, lock]);
  useEffect(() => {
    const recheck = (event: PageTransitionEvent) => {
      if (event.persisted) void client.invalidateQueries({ queryKey: keys.me });
    };
    window.addEventListener("pageshow", recheck);
    return () => window.removeEventListener("pageshow", recheck);
  }, [client]);
  if (!lock && !bound)
    return (
      <div role="status" className="mx-auto max-w-lg p-6">
        {me.isPending ? (
          "Checking your account…"
        ) : (
          <>
            Couldn’t verify your account.{" "}
            <button type="button" className="underline" onClick={() => void me.refetch()}>
              Try again
            </button>
          </>
        )}
      </div>
    );
  if (!lock)
    return <SessionRecovery.Provider value={snapshot}>{children}</SessionRecovery.Provider>;
  const buffer = lock.buffer;
  async function copy() {
    if (!buffer || !original.current) return;
    try {
      if ((await api.me()).id !== original.current) throw new Error();
      await api.getDraft(buffer.id);
      if ((await api.me()).id !== original.current) throw new Error();
      await navigator.clipboard.writeText(buffer.text);
      setMessage("Copied the local text. Paste it somewhere safe before reloading.");
    } catch {
      setMessage(
        "Couldn’t copy. Check the original account, editor access and clipboard permission.",
      );
    }
  }
  return (
    <main className="mx-auto max-w-lg space-y-4 p-6">
      <h1 className="font-display text-h1">Your session changed</h1>
      <p>This workspace is paused. Reload to continue with the current account.</p>
      {buffer && (
        <>
          <p>
            There’s unsaved editor text in this tab. Before reloading, sign back in to the original
            account in another tab, then copy your changes here.
          </p>
          <button type="button" className="block underline" onClick={() => void copy()}>
            Check access and copy unsaved text
          </button>
          <p role="status">{message}</p>
        </>
      )}
      <a href="/" className="underline">
        {buffer ? "Leave and discard local text" : "Reload workspace"}
      </a>
    </main>
  );
}
