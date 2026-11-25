"use client";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, json } from "@/lib/api";
import type { SelectionPatch, Summary } from "@/schemas/selection";

export function useSelection(
  base: string,
  initial: Summary,
  refresh: (changes?: SelectionPatch[]) => Promise<unknown>,
) {
  const [summary, setSummary] = useState(initial);
  const [pending, setPending] = useState<Record<string, SelectionPatch>>({});
  const [state, setState] = useState<
    "saved" | "saving" | "failed" | "conflict"
  >("saved");
  const [error, setError] = useState("");
  const revision = useRef(initial.revision);
  const queue = useRef(new Map<string, SelectionPatch>());
  const running = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stalled = useRef(false);
  const retries = useRef(0);

  async function flush() {
    if (running.current || !queue.current.size || stalled.current) return;
    running.current = true;
    const batch = [...queue.current.values()].slice(0, 150);
    setState("saving");
    try {
      const next = await json<Summary>(base + "/selections/batch", "POST", {
        revision: revision.current,
        changes: batch,
      });
      revision.current = next.revision;
      setSummary(next);
      const rest = new Set(
        batch
          .filter((change) => queue.current.get(change.photoId) === change)
          .map((change) => change.photoId),
      );
      for (const id of rest) queue.current.delete(id);
      await refresh(batch).catch(() => {});
      setPending(Object.fromEntries(queue.current));
      setState(queue.current.size ? "saving" : "saved");
      setError("");
      retries.current = 0;
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "REVISION_CHANGED") {
        stalled.current = true;
        setState("conflict");
        setError(cause.message);
      } else if (!(cause instanceof ApiError) || cause.status >= 500) {
        setState("failed");
        setError("保存失败。检查网络后可重试。");
        retries.current++;
        stalled.current = retries.current > 3;
      } else {
        const rejected = new Set(
          batch
            .filter((change) => queue.current.get(change.photoId) === change)
            .map((change) => change.photoId),
        );
        for (const id of rejected) queue.current.delete(id);
        setPending(Object.fromEntries(queue.current));
        setState("failed");
        setError(cause.message);
        const next = await api<Summary>(base + "/selections").catch(
          () => undefined,
        );
        if (next) {
          revision.current = next.revision;
          setSummary(next);
          await refresh().catch(() => {});
        }
      }
    } finally {
      running.current = false;
      if (queue.current.size && !stalled.current) {
        clearTimeout(timer.current);
        timer.current = setTimeout(
          () => void flush(),
          retries.current ? 800 * 2 ** retries.current : 240,
        );
      }
    }
  }

  function change(changes: SelectionPatch[]) {
    for (const item of changes)
      queue.current.set(item.photoId, {
        ...queue.current.get(item.photoId),
        ...item,
      });
    setPending(Object.fromEntries(queue.current));
    if (!stalled.current) {
      setState("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 320);
    }
  }
  async function retry() {
    if (state === "conflict") {
      try {
        const next = await api<Summary>(base + "/selections");
        // The user explicitly chooses to reapply pending changes to a newer revision.
        await refresh();
        revision.current = next.revision;
        setSummary(next);
      } catch {
        setError("未能同步其他设备的版本，请重试。");
        return;
      }
    }
    stalled.current = false;
    retries.current = 0;
    if (queue.current.size) await flush();
    else {
      setError("");
      setState("saved");
    }
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    const warning = (event: BeforeUnloadEvent) => {
      if (queue.current.size) event.preventDefault();
    };
    window.addEventListener("beforeunload", warning);
    return () => window.removeEventListener("beforeunload", warning);
  }, []);
  async function submit() {
    if (running.current || queue.current.size) throw new Error("请先完成保存");
    const next = await json<Summary>(base + "/submit", "POST", {
      revision: revision.current,
    });
    revision.current = next.revision;
    setSummary(next);
  }
  return { summary, state, error, pending, change, retry, submit };
}
