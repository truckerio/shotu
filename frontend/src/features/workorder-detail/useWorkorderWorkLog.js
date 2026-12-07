import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeWorkLogView, workLogRequestError } from "./workorder-work-log-model.js";

const EMPTY_STATE = { busy: false, error: "", ready: false, view: null };

function isUnavailable(error) {
  return [401, 403, 404].includes(error?.status);
}

export function useWorkorderWorkLog({ request, syncToken = "", workorderId }) {
  const generationRef = useRef(0);
  const controllerRef = useRef(null);
  const mutationInFlightRef = useRef(null);
  const [loadedState, setState] = useState(EMPTY_STATE);
  const state = loadedState.workorderId === workorderId && loadedState.request === request
    ? loadedState
    : EMPTY_STATE;

  const load = useCallback(async (saveError = "") => {
    if (!request || !workorderId || mutationInFlightRef.current) return null;
    const generation = ++generationRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState((current) => ({ ...current, busy: !current.view }));
    try {
      const result = await request(`/api/workorders/${encodeURIComponent(workorderId)}/work-log`, { signal: controller.signal });
      if (generation !== generationRef.current || controller.signal.aborted) return null;
      const view = normalizeWorkLogView(result);
      setState({ workorderId, request, busy: false, error: saveError, ready: true, view });
      return view;
    } catch (error) {
      if (generation !== generationRef.current || controller.signal.aborted) return null;
      setState((current) => ({
        workorderId, request, busy: false, error: workLogRequestError(error), ready: true,
        view: isUnavailable(error) ? null : current.view,
      }));
      return null;
    }
  }, [request, workorderId]);

  useEffect(() => {
    setState({ ...EMPTY_STATE, workorderId, request });
    return () => {
      generationRef.current += 1;
      controllerRef.current?.abort();
      mutationInFlightRef.current = null;
    };
  }, [request, workorderId]);

  useEffect(() => {
    void load();
  }, [load, syncToken]);

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible" && !mutationInFlightRef.current) void load();
    };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [load]);

  const mutate = useCallback(async (path, options) => {
    if (!request || !workorderId) throw new Error("Work log is unavailable.");
    if (mutationInFlightRef.current) throw new Error("A work log change is already being saved.");
    const generation = ++generationRef.current;
    mutationInFlightRef.current = generation;
    controllerRef.current?.abort();
    setState((current) => ({ ...current, busy: true, error: "" }));
    let reconcileError = "";
    try {
      const result = await request(`/api/workorders/${encodeURIComponent(workorderId)}/work-log${path}`, options);
      if (generation !== generationRef.current) throw new Error("The open workorder changed while saving.");
      const view = normalizeWorkLogView(result);
      setState({ workorderId, request, busy: false, error: "", ready: true, view });
      return view;
    } catch (error) {
      if (generation === generationRef.current) {
        const message = workLogRequestError(error);
        const needsReconciliation = isUnavailable(error);
        if (needsReconciliation) reconcileError = message;
        setState((current) => ({
          ...current, busy: false, error: message, ready: true,
          view: needsReconciliation ? null : current.view,
        }));
      }
      throw error;
    } finally {
      if (mutationInFlightRef.current === generation) {
        mutationInFlightRef.current = null;
        if (reconcileError) void load(reconcileError);
      }
    }
  }, [load, request, workorderId]);

  const changeStatus = useCallback((status) => mutate("", {
    method: "PATCH",
    body: JSON.stringify({ status, expectedVersion: state.view?.version }),
  }), [mutate, state.view?.version]);

  const addLabor = useCallback((entry) => mutate("/labor", {
    method: "POST",
    body: JSON.stringify(entry),
  }), [mutate]);

  const editLabor = useCallback((entryId, entry) => mutate(`/labor/${encodeURIComponent(entryId)}`, {
    method: "PATCH",
    body: JSON.stringify(entry),
  }), [mutate]);

  const refresh = useCallback(() => load(), [load]);
  const { busy, error, ready, view } = state;
  return { busy, error, ready, view, addLabor, changeStatus, editLabor, refresh };
}
