import { QueryClient, type QueryKey } from "tanstack-query-nsh";

/**
 * Forum reads live in a per-account cache. The Discuz transport currently owns
 * cookie/re-login handling and does not expose AbortSignal, so query functions
 * share in-flight work and cache successful results without changing transport.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      gcTime: 5 * 60_000,
      retry: false,
    },
  },
});

export const queryKeys = {
  channels: (account: string) => ["forum", account, "channels"] as const,
  list: (account: string, list: string, page: number) => ["forum", account, "list", list, page] as const,
  profile: (account: string) => ["forum", account, "profile"] as const,
  avatarUser: (name: string) => ["forum", "avatar", "user", name] as const,
  avatarPicture: (url: string) => ["forum", "avatar", "picture", url] as const,
};

export function cachedQuery<T>(queryKey: QueryKey, queryFn: () => Promise<T>, staleTime?: number): Promise<T> {
  return queryClient.fetchQuery({ queryKey, queryFn, ...(staleTime === undefined ? {} : { staleTime }) });
}

/** A session boundary must never leave one account's cached forum data visible to another. */
export function clearForumQueryCache(): void {
  queryClient.clear();
}
