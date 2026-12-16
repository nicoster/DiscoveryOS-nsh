// Avatar query functions use TanStack Query for caching, freshness, and request deduplication.
// Persist only successful avatar queries so those results remain available across app launches.
import { Storage } from "nsh";
import { dehydrate, hashKey, hydrate, type DehydratedState, type QueryState } from "tanstack-query-nsh";
import { queryClient, queryKeys } from "../query";
import { loadUser } from "./forum";
import { HOST_BASE } from "./parse";
import { fetchLogged } from "../net/traffic";

const AVATAR_TTL_MS = 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 60 * 60 * 1000;
const MAX_USER_NAME_LENGTH = 120;
const MAX_AVATAR_URL_LENGTH = 2_048;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const PERSISTENCE_KEY = "forum:avatar-query-cache:v1";
const PERSISTENCE_VERSION = 1;

type UserAvatarData = { url: string | null };
type PictureData = { kind: "image"; data: string } | { kind: "missing" };
type PersistedEntry = {
  queryKey: readonly ["forum", "avatar", "user", string] | readonly ["forum", "avatar", "picture", string];
  data: UserAvatarData | PictureData;
  updatedAt: number;
};
type PersistedCache = { version: typeof PERSISTENCE_VERSION; state: DehydratedState };

const IMAGE_TYPES = new Set(["image/avif", "image/bmp", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const DATA_URL = /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[A-Za-z0-9+/]*={0,2}$/;

function secureAvatarUrl(value: string): string | undefined {
  if (!value || value.length > MAX_AVATAR_URL_LENGTH) return undefined;
  try {
    const url = new URL(value, HOST_BASE);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !(host === "4d4y.com" || host.endsWith(".4d4y.com"))) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entryTtl(entry: PersistedEntry): number {
  return entry.queryKey[2] === "picture" && (entry.data as PictureData).kind === "missing"
    ? MISSING_TTL_MS
    : AVATAR_TTL_MS;
}

function parsePersistedEntry(value: unknown, now: number): PersistedEntry | undefined {
  if (!isRecord(value) || !Array.isArray(value.queryKey) || !isRecord(value.data)) return undefined;
  const key = value.queryKey;
  const updatedAt = value.updatedAt;
  if (
    key.length !== 4 ||
    key[0] !== "forum" ||
    key[1] !== "avatar" ||
    typeof key[3] !== "string" ||
    typeof updatedAt !== "number" ||
    !Number.isFinite(updatedAt) ||
    updatedAt <= 0 ||
    updatedAt > now
  ) return undefined;

  if (key[2] === "user") {
    if (key[3].length > MAX_USER_NAME_LENGTH) return undefined;
    const url = value.data.url;
    if (url !== null && (typeof url !== "string" || secureAvatarUrl(url) !== url)) return undefined;
    return { queryKey: ["forum", "avatar", "user", key[3]], data: { url }, updatedAt };
  }

  if (key[2] === "picture") {
    const url = secureAvatarUrl(key[3]);
    if (!url || url !== key[3]) return undefined;
    if (value.data.kind === "missing") {
      return { queryKey: ["forum", "avatar", "picture", url], data: { kind: "missing" }, updatedAt };
    }
    const data = value.data.data;
    if (value.data.kind !== "image" || typeof data !== "string" || data.length > MAX_AVATAR_BYTES * 1.5 || !DATA_URL.test(data)) {
      return undefined;
    }
    return { queryKey: ["forum", "avatar", "picture", url], data: { kind: "image", data }, updatedAt };
  }

  return undefined;
}

function isFresh(entry: PersistedEntry, now: number): boolean {
  const age = now - entry.updatedAt;
  return age >= 0 && age < entryTtl(entry);
}

let restorePromise: Promise<void> | undefined;

function restorePersistedQueries(): Promise<void> {
  restorePromise ??= (async () => {
    try {
      const raw = await Storage.getItem(PERSISTENCE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || parsed.version !== PERSISTENCE_VERSION || !isRecord(parsed.state) || !Array.isArray(parsed.state.queries)) return;
      const now = Date.now();
      const queries: DehydratedState["queries"] = [];
      for (const candidate of parsed.state.queries) {
        if (!isRecord(candidate) || !isRecord(candidate.state)) continue;
        const entry = parsePersistedEntry({
          queryKey: candidate.queryKey,
          data: candidate.state.data,
          updatedAt: candidate.state.dataUpdatedAt,
        }, now);
        if (!entry || !isFresh(entry, now)) continue;
        const state: QueryState = {
          data: entry.data,
          dataUpdateCount: 1,
          dataUpdatedAt: entry.updatedAt,
          error: null,
          errorUpdateCount: 0,
          errorUpdatedAt: 0,
          fetchFailureCount: 0,
          fetchFailureReason: null,
          fetchMeta: null,
          isInvalidated: false,
          status: "success",
          fetchStatus: "idle",
        };
        queries.push({
          queryKey: entry.queryKey,
          queryHash: hashKey(entry.queryKey),
          state,
          dehydratedAt: entry.updatedAt,
        });
      }
      hydrate(queryClient, { mutations: [], queries });
    } catch {
      // Storage can be unavailable or contain an older/corrupt snapshot; a network query can refill it.
    }
  })();
  return restorePromise;
}

let writeQueue: Promise<void> = Promise.resolve();
let persistenceTimer: ReturnType<typeof setTimeout> | undefined;

function persistAvatarQueries(): Promise<void> {
  const now = Date.now();
  const state = dehydrate(queryClient, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (query) => {
      if (query.state.status !== "success") return false;
      const entry = parsePersistedEntry({ queryKey: query.queryKey, data: query.state.data, updatedAt: query.state.dataUpdatedAt }, now);
      return !!entry && isFresh(entry, now);
    },
  });
  const serialized = JSON.stringify({ version: PERSISTENCE_VERSION, state } satisfies PersistedCache);
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(() => Storage.setItem(PERSISTENCE_KEY, serialized))
    .catch(() => undefined);
  return writeQueue;
}

function schedulePersistence(): void {
  if (persistenceTimer !== undefined) clearTimeout(persistenceTimer);
  persistenceTimer = setTimeout(() => {
    persistenceTimer = undefined;
    void persistAvatarQueries().catch(() => undefined);
  }, 200);
}

queryClient.getQueryCache().subscribe((event) => {
  const key = event.type === "updated" ? event.query.queryKey : undefined;
  if (key?.[0] === "forum" && key[1] === "avatar" && event.type === "updated" && event.action.type === "success") {
    schedulePersistence();
  }
});

/** The avatar's absolute address of `name`, undefined when the user has none. */
export async function userAvatar(name: string): Promise<string | undefined> {
  if (!name || name.length > MAX_USER_NAME_LENGTH) return undefined;
  await restorePersistedQueries();
  const result = await queryClient.fetchQuery({
    queryKey: queryKeys.avatarUser(name),
    queryFn: async (): Promise<UserAvatarData> => {
      const user = await loadUser(name);
      return { url: user?.avatar ? secureAvatarUrl(user.avatar) ?? null : null };
    },
    staleTime: AVATAR_TTL_MS,
    gcTime: AVATAR_TTL_MS,
  });
  return result.url ?? undefined;
}

/** The picture at `url` as a data URL. A missing picture stays cached for one hour. */
export async function avatarPicture(url: string): Promise<string> {
  const safeUrl = secureAvatarUrl(url);
  if (!safeUrl) throw new Error("Avatar image URL is invalid");
  await restorePersistedQueries();
  const result = await queryClient.fetchQuery({
    queryKey: queryKeys.avatarPicture(safeUrl),
    queryFn: async (): Promise<PictureData> => {
      const { response, bytes } = await fetchLogged(safeUrl);
      if (!response.ok) return { kind: "missing" };
      if (bytes.byteLength > MAX_AVATAR_BYTES) throw new Error("Avatar image is too large");
      const contentType = (response.headers.get("content-type") ?? "image/jpeg").split(";", 1)[0].trim().toLowerCase();
      if (!IMAGE_TYPES.has(contentType)) throw new Error("Avatar response is not an image");
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return { kind: "image", data: `data:${contentType};base64,${btoa(binary)}` };
    },
    staleTime: (query) => (query.state.data?.kind === "missing" ? MISSING_TTL_MS : AVATAR_TTL_MS),
    gcTime: AVATAR_TTL_MS,
  });
  if (result.kind === "missing") throw new Error("Avatar image is unavailable");
  return result.data;
}
