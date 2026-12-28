"use client";

import { useEffect, useState } from "react";

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: Error | null;
}

/**
 * Run an async loader and track its `{ data, loading, error }`. Re-runs whenever
 * `deps` change; ignores results from superseded runs so a fast filter change
 * never paints stale data. `loader` gets an `AbortSignal` that aborts when its run is
 * superseded or the component unmounts; pass it to the read to cancel the request too.
 */
export function useAsync<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
): AsyncState<T> {
  const [state, setState] = useState<AsyncState<T>>({
    data: null,
    loading: true,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState((s) => ({ ...s, loading: true, error: null }));
    loader(signal).then(
      (data) => {
        if (!signal.aborted) setState({ data, loading: false, error: null });
      },
      (error: unknown) => {
        if (!signal.aborted) {
          setState({
            data: null,
            loading: false,
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      },
    );
    return () => controller.abort();
  }, deps);

  return state;
}
