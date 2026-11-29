import { QueryClient } from '@tanstack/react-query';

/**
 * Retry once on network/server trouble, but not on a 4xx: a 401/403/404/422 is
 * an answer, and retrying it only doubled the request count and held the error
 * state back by a second. 408 and 429 are worth a second try.
 */
export function shouldRetry(failureCount, error) {
  const status = Number(error?.status ?? error?.response?.status);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
  return failureCount < 1;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Keep unmounted pages' data for 10 minutes (default 5) so going back to a
      // page shows it at once and refreshes in the background.
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: shouldRetry,
    },
  },
});
