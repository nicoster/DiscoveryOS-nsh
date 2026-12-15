// The signed-in screens in three columns, as the Swift app's split view:
// channels | a channel's threads (or favorites) | the open thread.
// Components run once, so the views switch inside JSX, not by early return.
import { batch, cleanup, createAnimatedValue, createMotion, effect, Overlay, type ViewRef, LayoutAnimation, List, reduceMotion, Scroll, signal, Text, untracked, View, windowSize, type JSX } from "nsh";
import { onEscape } from "./escape";
import { ShortcutsHelp } from "./ShortcutsHelp";
import { shortcutRows, useCommand } from "./commands";
import { clearReplyPageCache, loadBookmarks, loadChannels, loadMyReplies, loadMyThreads, loadPmUsers, loadPosts, searchThreads } from "../discuz/forum";
import { avatarPicture, userAvatar } from "../discuz/avatarCache";
import { mergePage, type Channel, type Post } from "../discuz/parse";
import { Thread } from "./Thread";
import { NewThread } from "./NewThread";
import { Conversation } from "./Conversation";
import { LoadingBar } from "./LoadingBar";
import { channelIcon } from "./channelIcon";
import { PencilIcon, RefreshIcon, SidebarIcon } from "./icons";
import { hint } from "./Hint";
import { palette } from "./appearance";
import { loadLastPlace, saveLastPlace } from "./lastPlace";
import { ThreadSkeleton } from "./Skeleton";
import { Placeholder } from "./Placeholder";
import { notify } from "./toast";
import { ThreadRow } from "./ThreadRow";
import { clearFavoriteIds, isFavorite, reconcileFavorites } from "./favorites";
import { historyEntries, recordView } from "./history";
import { groupHistory } from "./historyGroups";
import { channelsCollapsed, channelsRailed, FULL_WIDTH, RAIL_BELOW, RAIL_WIDTH, toggleChannelsCollapsed } from "./channelRail";
import { titleBar } from "nsh/desktop";
import { animateSearchChange, SearchControl, TitleBar, titleBarShown, type SearchProps } from "./TitleBar";
import { cachedQuery, queryKeys } from "../query";

// The name whose avatar a row shows: a channel's thread author. Favorites rows
// carry no author, so they show the last replier's avatar instead.
function avatarName(p: Post): string | undefined {
  return p.author ?? p.lastReplyBy;
}

/** A count in short form: 999 stays, 2389 reads as "2.4k". */
function compactCount(n: number): string {
  if (n < 1000) return String(n);
  const k = Math.floor(n / 100) / 10;
  return `${k}k`;
}

/** A row of the threads column: a section's title, or a thread. */
type ListRow = { kind: "header"; title: string } | { kind: "post"; post: Post };
type HistoryRow = ListRow;

/** The thread a row shows. A title row has none: it is never drawn as a thread, so the empty
 * thread here only keeps the types whole. */
const postOf = (r: ListRow): Post => (r.kind === "post" ? r.post : { id: "", title: "" });
const titleOf = (r: ListRow): string => (r.kind === "header" ? r.title : "");

/** A failed load: what to say, and what Retry does. */
interface Failed {
  message: string;
  retry: () => void;
}

// The first page of each list as it last loaded, keyed by list. Opening a list again
// shows it at once while its refresh runs. Cleared on sign-out: an account sees more.
const FAVORITES_KEY = "favorites";
const MY_THREADS_KEY = "my-threads";
const MY_REPLIES_KEY = "my-replies";
const MESSAGES_KEY = "messages";
const forumKey = (fid: string) => `forum:${fid}`;
const searchKey = (term: string) => `search:${term}`;

/** One channel in the list: its icon and title with its new-post count, or in the rail its
 * icon with the count as a badge. Hovering and being selected fade a tint in and out. */
function ChannelRow(props: { channel: Channel; selected: () => boolean; railed: () => boolean; onPress: () => void; delay: number }) {
  const hover = createAnimatedValue(0);
  const picked = createAnimatedValue(0);
  // The icon swells as the row is hovered, as the Dock's icons do.
  const iconScale = hover.interpolate({ inputRange: [0, 1], outputRange: [1, 1.25] });
  // Opened from the stack, each row slides down into place, a little after the one before it.
  const entrance = createMotion({ initial: { opacity: 0, translateY: -10 }, enter: "fadeInUp", duration: 220, delay: props.delay });
  effect(() => {
    picked.timing(props.selected() ? 1 : 0, { duration: 180 }).catch(() => undefined);
  });
  const c = props.channel;
  // The pill's width follows the count's length, up to the icon's right edge plus a little.
  const pillWidth = Math.min(30, Math.ceil(compactCount(c.newPosts).length * 6.5) + 6);
  return (
    <View
      onPress={props.onPress}
      onMouseEnter={() => {
        hover.timing(1, { duration: 120 }).catch(() => undefined);
      }}
      onMouseLeave={() => {
        hover.timing(0, { duration: 120 }).catch(() => undefined);
      }}
      accessibilityLabel={c.title}
      style={{ ...entrance.style, padding: 8, borderRadius: 6, alignItems: props.railed() ? "center" : undefined }}
    >
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          borderRadius: 6,
          backgroundColor: palette().border,
          opacity: hover.interpolate({ inputRange: [0, 1], outputRange: [0, 0.5] }),
        }}
      />
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          borderRadius: 6,
          backgroundColor: palette().selected,
          opacity: picked,
        }}
      />
      {props.railed() ? (
        <View>
          <View style={{ transform: [{ scale: iconScale }] }}>
            <Text style={{ fontSize: 18, textAlign: "center" }}>{channelIcon(c.title)}</Text>
          </View>
          {c.newPosts > 0 ? (
            // The count at the icon's top-right corner, on a faint pill sized to the count. Where
            // it runs past the icon's right edge, a gradient of the pill's colour fades it out.
            <View
              style={{
                position: "absolute",
                top: -2,
                left: 16,
                width: pillWidth,
                height: 14,
                borderRadius: 7,
                overflow: "hidden",
                backgroundColor: palette().surface,
              }}
            >
              <Text style={{ numberOfLines: 1, fontSize: 11, color: palette().muted, paddingLeft: 3, lineHeight: 14 }}>
                {compactCount(c.newPosts)}
              </Text>
              {pillWidth > 17 ? (
                <View
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: 17,
                    right: 0,
                    backgroundImage: `linear-gradient(to right, transparent, ${palette().surface} 70%)`,
                  }}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 22, alignItems: "center", transform: [{ scale: iconScale }] }}>
            <Text style={{ fontSize: 18, textAlign: "center" }}>{channelIcon(c.title)}</Text>
          </View>
          <Text style={{ fontSize: 13, color: palette().text, flex: 1 }}>{c.title}</Text>
          {c.newPosts > 0 ? <Text style={{ fontSize: 12, color: palette().muted }}>{compactCount(c.newPosts)}</Text> : null}
        </View>
      )}
    </View>
  );
}

// `user` is the signed-in name, or null. The forum lists channels and threads for
// everyone; signing in or out reloads the channel list, since an account sees more.
export function Forum(props: { footer?: (compact: boolean) => JSX.Element; user: () => string | null; onSignInNeeded?: () => void }) {
  const channels = signal<Channel[] | null>(null);
  const channel = signal<Channel | null>(null);
  const favorites = signal(false);
  // The signed-in user's own threads, shown like favorites: their own column-1 entry.
  const mine = signal(false);
  // The threads the user replied to: a third list in the same section.
  const replies = signal(false);
  // Private messages: a list of correspondents, and the one whose messages are open.
  const messages = signal(false);
  // The threads opened on this device, newest first and in sections by when they were opened.
  // Its rows are a snapshot taken when the list opens, so a thread opened from it keeps its place.
  const history = signal(false);
  const historyRows = signal<HistoryRow[]>([]);
  const peer = signal<Post | null>(null);
  // Writing a new thread in the channel open in the threads column; the thread column shows the form.
  const composing = signal(false);
  const thread = signal<Post | null>(null);
  // Threads opened from a 4d4y link in the open thread, the last one shown in its column; Back pops one.
  // The threads column and its selection stay as they were.
  // Threads opened from a link in the open thread, the last one shown. `focus` is the floor a link opened;
  // `from` is the floor in the thread before it that the link was pressed in, which Back returns to.
  const detour = signal<(Post & { focus?: string; from?: string })[]>([]);
  // The floor Back returned to in the thread now shown, set until the next link or thread opens.
  const resumeFloor = signal<string | undefined>(undefined);
  function clearDetour() {
    resumeFloor.set(undefined);
    detour.set([]);
  }
  const posts = signal<Post[]>([]);
  const page = signal(1);
  const more = signal(false);
  // Author avatars for the thread rows, looked up once per author.
  const avatars = signal<Record<string, string>>({});
  const asked = new Set<string>();
  const listCache = new Map<string, { items: Post[]; more: boolean }>();
  // Title search: the term whose results the threads column shows (null while browsing a
  // channel or favorites), whether the search field is open, and what it holds.
  const searchTerm = signal<string | null>(null);
  const searchOpen = signal(false);
  const searchDraft = signal("");
  // Counts up to move the focus into the search field (the `/` shortcut).
  const searchFocusTick = signal(0);
  // The shortcut list (`?`), open over the window. Its keys work with or without a thread open.
  const shortcutsOpen = signal(false);
  // Channels with no new posts sit under More. More opens as a menu; the channel the user
  // picks from it is pinned into the list until another channel opens.
  const moreOpen = signal(false);
  const pinned = signal<string | null>(null);
  // The width of the stack of icons, which decides how many fit.
  const stackWidth = signal(0);
  // The rows of the open stack, as the overlay that collapses it is anchored to.
  const listAnchor = signal<ViewRef | null>(null);
  const STACK_ICON = 26;
  // The distance between icons: wider in the full column, kept in the rail where space is short.
  const stackStep = () => (railed() ? 12 : 18);
  const listed = () => (channels() ?? []).filter((c) => c.newPosts > 0 || c.id === pinned());
  const hidden = () => (channels() ?? []).filter((c) => c.newPosts === 0 && c.id !== pinned());

  // Opening or closing More, and pinning a channel, animate the list's change.
  function animateListChange() {
    const curve = { type: "easeInEaseOut" as const };
    LayoutAnimation.configureNext({
      duration: 200,
      update: curve,
      create: { ...curve, property: "opacity" },
      delete: { ...curve, property: "opacity" },
    });
  }
  function toggleMore() {
    animateListChange();
    moreOpen.set(!moreOpen());
  }
  // Going to any other channel or list closes More; picking from More keeps it open.
  function collapseMore() {
    if (!moreOpen()) return;
    animateListChange();
    moreOpen.set(false);
  }

  // The place saved by the last run, read once; it is applied once, after the
  // channel list first loads, and only if the user has not picked a place since.
  const savedPlace = loadLastPlace();
  let placeRestored = false;

  // The channel column: a rail of icons when folded or when the window is narrow.
  const railed = () => channelsRailed(windowSize().width, channelsCollapsed());
  const wide = () => windowSize().width >= RAIL_BELOW;

  // The channel column glides between its full width and the rail when the arrangement
  // changes: the user folds it, or the window crosses the breakpoint. A window dragged
  // within one arrangement follows the pointer at once, so it does not animate.
  let lastRailed: boolean | null = null;
  effect(() => {
    const now = railed();
    untracked(() => {
      if (lastRailed !== null && now !== lastRailed && !reduceMotion()) {
        // 240 ms, the duration Spotish uses for a layout change (`DURATION.base`).
        const curve = { type: "easeInEaseOut" as const };
        LayoutAnimation.configureNext({
          duration: 240,
          update: curve,
          create: { ...curve, property: "opacity" },
          delete: { ...curve, property: "opacity" },
        });
      }
      lastRailed = now;
    });
  });

  // Saves the channel and thread now open (favorites save no channel).
  function savePlace() {
    saveLastPlace({ channel: favorites() || mine() || replies() || messages() || history() ? null : channel(), thread: thread() });
  }

  function restorePlace(list: Channel[]) {
    if (placeRestored) return;
    placeRestored = true;
    savedPlace.then((place) => {
      const saved = place?.channel;
      if (!saved || favorites() || mine() || replies() || messages() || history() || channel()) return;
      const found = list.find((c) => c.id === saved.id);
      if (!found) return;
      openChannel(found);
      if (place?.thread) {
        thread.set(place.thread);
        savePlace();
      }
    });
  }

  function loadAvatars(list: Post[]) {
    for (const p of list) {
      const name = avatarName(p);
      if (!name || asked.has(name)) continue;
      asked.add(name);
      userAvatar(name)
        .then((url) => (url ? avatarPicture(url) : undefined))
        .then((picture) => {
          if (picture) avatars.set({ ...avatars(), [name]: picture });
        })
        .catch(() => undefined);
    }
  }

  let loadingMore = false;
  const loadingMoreShown = signal(false);
  // A page after the first that fails is retried by the next scroll to the end. Only after
  // MORE_FAILURES in a row does the list's end show the failure with a Retry button.
  const MORE_FAILURES = 3;
  let moreFailures = 0;
  const moreError = signal<Failed | null>(null);
  // The first page of a channel or of favorites is loading and nothing is cached for it:
  // the column shows placeholder rows in place of the list. `listRequest` drops answers
  // that were overtaken by a later pick.
  const listLoading = signal(false);
  // True while page 1 of the open list is fetched, cached or not: the refresh icon spins.
  const refreshing = signal(false);
  let listRequest = 0;

  // Loads page `n` of a list (a channel's threads or the favorites) and merges it in;
  // page 1 replaces the list and is cached under `key`.
  function fetchList(load: (n: number) => Promise<Post[]>, n: number, key: string, force = false) {
    const request = n === 1 ? ++listRequest : listRequest;
    if (n === 1) refreshing.set(true);
    cachedQuery(queryKeys.list(props.user() ?? "anonymous", key, n), () => load(n), force ? 0 : undefined)
      .then((list) => {
        if (request !== listRequest) return;
        moreFailures = 0;
        moreError.set(null);
        const merged = n === 1 ? { items: list, more: list.length > 0 } : mergePage(posts(), list);
        more.set(merged.more);
        posts.set(merged.items);
        if (n === 1) listCache.set(key, { items: merged.items, more: merged.more });
        // The favorites loaded so far are saved, and saved favorites the list has dropped are pruned.
        if (key === FAVORITES_KEY) reconcileFavorites(merged.items, !merged.more);
        loadAvatars(list);
        page.set(n);
        // A search with hits is done: its field hides, and the results and the header stay.
        if (n === 1 && list.length > 0 && key === searchKey(searchTerm() ?? "")) {
          animateSearchChange();
          searchOpen.set(false);
        }
      })
      .catch((e) => {
        if (request !== listRequest) return;
        if (n === 1) {
          notify("list", "无法加载帖子，点击重试。", () => {
            listLoading.set(true);
            fetchList(load, 1, key);
          });
          return;
        }
        moreFailures++;
        if (moreFailures >= MORE_FAILURES) {
          moreError.set({ message: "无法加载更多帖子。", retry: () => loadMore() });
          notify("more", "无法加载更多帖子，点击重试。", () => {
            moreError.set(null);
            moreFailures = 0;
            loadMore();
          });
        }
      })
      .finally(() => {
        loadingMore = false;
        loadingMoreShown.set(false);
        if (request === listRequest) listLoading.set(false);
        if (n === 1 && request === listRequest) refreshing.set(false);
      });
  }

  function loadMore() {
    // Search results are one page: there is no next page to fetch.
    if (searchTerm() !== null) return;
    // Once the end shows Retry, scrolling does not fetch again: the button does.
    if (loadingMore || !more() || moreError()) return;
    // Favorites page the same way as a channel: the next page of the favorites.
    if (favorites()) {
      loadingMore = true;
      loadingMoreShown.set(true);
      fetchList((p) => loadBookmarks(p), page() + 1, FAVORITES_KEY);
    } else if (mine()) {
      loadingMore = true;
      loadingMoreShown.set(true);
      fetchList((p) => loadMyThreads(p), page() + 1, MY_THREADS_KEY);
    } else if (replies()) {
      loadingMore = true;
      loadingMoreShown.set(true);
      fetchList((p) => loadMyReplies(p), page() + 1, MY_REPLIES_KEY);
    } else if (messages()) {
      loadingMore = true;
      loadingMoreShown.set(true);
      fetchList((p) => loadPmUsers(p), page() + 1, MESSAGES_KEY);
    } else if (channel()) {
      const c = channel()!;
      loadingMore = true;
      loadingMoreShown.set(true);
      fetchList((p) => loadPosts(c.id, p), page() + 1, forumKey(c.id));
    }
  }

  // Opens a list: from the cache at once when it is there, placeholder rows otherwise;
  // either way its first page is fetched and replaces what is shown.
  function openList(key: string, load: (n: number) => Promise<Post[]>, force = false) {
    clearDetour();
    const cached = listCache.get(key);
    posts.set(cached ? cached.items : []);
    more.set(cached ? cached.more : true);
    page.set(1);
    moreFailures = 0;
    moreError.set(null);
    listLoading.set(!cached);
    fetchList(load, 1, key, force);
  }

  function showFavorites(force = false) {
    composing.set(false);
    collapseMore();
    searchTerm.set(null);
    searchOpen.set(false);
    pinned.set(null);
    favorites.set(true);
    mine.set(false);
    replies.set(false);
    messages.set(false);
    history.set(false);
    channel.set(null);
    thread.set(null);
    openList(FAVORITES_KEY, (p) => loadBookmarks(p), force);
    savePlace();
  }

  function showMine(force = false) {
    composing.set(false);
    collapseMore();
    searchTerm.set(null);
    searchOpen.set(false);
    mine.set(true);
    favorites.set(false);
    replies.set(false);
    messages.set(false);
    history.set(false);
    channel.set(null);
    thread.set(null);
    openList(MY_THREADS_KEY, (p) => loadMyThreads(p), force);
    savePlace();
  }

  function showReplies(force = false) {
    composing.set(false);
    collapseMore();
    searchTerm.set(null);
    searchOpen.set(false);
    replies.set(true);
    messages.set(false);
    history.set(false);
    favorites.set(false);
    mine.set(false);
    channel.set(null);
    thread.set(null);
    openList(MY_REPLIES_KEY, (p) => loadMyReplies(p), force);
    savePlace();
  }

  function showMessages(force = false) {
    composing.set(false);
    collapseMore();
    searchTerm.set(null);
    searchOpen.set(false);
    messages.set(true);
    history.set(false);
    favorites.set(false);
    mine.set(false);
    replies.set(false);
    channel.set(null);
    thread.set(null);
    peer.set(null);
    openList(MESSAGES_KEY, (p) => loadPmUsers(p), force);
    savePlace();
  }

  // The history, as sections of threads. Its rows are taken now, from the history as it stands,
  // and the threads column shows them with no further loading: every thread is already there.
  function showHistory() {
    composing.set(false);
    collapseMore();
    searchTerm.set(null);
    searchOpen.set(false);
    history.set(true);
    favorites.set(false);
    mine.set(false);
    replies.set(false);
    messages.set(false);
    channel.set(null);
    thread.set(null);
    peer.set(null);
    snapshotHistory();
    savePlace();
  }

  // Takes the history's rows as they stand now, for the list the threads column shows.
  function snapshotHistory() {
    const sections = groupHistory(historyEntries(), new Date());
    const rows: HistoryRow[] = [];
    for (const s of sections) {
      rows.push({ kind: "header", title: s.title });
      for (const p of s.posts) rows.push({ kind: "post", post: p });
    }
    clearDetour();
    historyRows.set(rows);
    posts.set(sections.flatMap((s) => s.posts));
    more.set(false);
    moreError.set(null);
    listLoading.set(false);
    refreshing.set(false);
  }

  function openChannel(c: Channel, force = false) {
    composing.set(false);
    collapseMore();
    searchTerm.set(null);
    searchOpen.set(false);
    favorites.set(false);
    mine.set(false);
    replies.set(false);
    messages.set(false);
    history.set(false);
    channel.set(c);
    // A channel from More stays in the list while it is open; any other pick sends it back.
    pinned.set(c.newPosts === 0 ? c.id : null);
    thread.set(null);
    openList(forumKey(c.id), (p) => loadPosts(c.id, p), force);
    savePlace();
  }

  function openThread(p: Post) {
    composing.set(false);
    if (messages()) {
      clearDetour();
      peer.set(p);
      return;
    }
    // Opened from the history, the thread shows as it does from its channel.
    clearDetour();
    thread.set(p);
    // A thread opened from a list is recorded. A 4d4y link's thread opens through openLinkedThread instead, and is not.
    recordView(p);
    savePlace();
  }

  // A 4d4y thread link pressed in the open thread: its thread replaces the column's, until Back.
  function openLinkedThread(tid: string, pid?: string, from?: string) {
    resumeFloor.set(undefined);
    detour.set([...detour(), { id: tid, title: "", focus: pid, from }]);
  }

  // Back pops the last thread and returns to the floor its link was pressed in, in the thread before it.
  // Both writes land together: the thread column reads the floor only when it mounts, so it must see the floor with the stack.
  function backFromLink() {
    const left = detour()[detour().length - 1];
    batch(() => {
      resumeFloor.set(left?.from);
      detour.set(detour().slice(0, -1));
    });
  }

  // Shows the threads whose titles contain `term`, in the threads column. The channel or
  // favorites open before it stays selected in the column, and closing search returns to it.
  function openSearch(term: string, force = false) {
    composing.set(false);
    const t = term.trim();
    if (!t) return;
    searchTerm.set(t);
    searchOpen.set(true);
    searchDraft.set(t);
    openList(searchKey(t), () => searchThreads(t), force);
  }

  // Closes the search field. With results showing, the channel or favorites they replaced
  // comes back; an empty search only hides the field.
  function closeSearch() {
    const wasSearching = searchTerm() !== null;
    searchTerm.set(null);
    searchOpen.set(false);
    searchDraft.set("");
    if (!wasSearching) return;
    if (favorites()) {
      openList(FAVORITES_KEY, (p) => loadBookmarks(p));
    } else if (mine()) {
      openList(MY_THREADS_KEY, (p) => loadMyThreads(p));
    } else if (replies()) {
      openList(MY_REPLIES_KEY, (p) => loadMyReplies(p));
    } else if (messages()) {
      openList(MESSAGES_KEY, (p) => loadPmUsers(p));
    } else if (history()) {
      snapshotHistory();
    } else if (channel()) {
      const c = channel()!;
      openList(forumKey(c.id), (p) => loadPosts(c.id, p));
    } else {
      posts.set([]);
      more.set(false);
    }
  }

  // `/` searches and `?` lists the shortcuts, from anywhere in the Forum (signed in only for `/`,
  // as the search icon is). A key does not fire while a text field has the focus.
  const openSearchFromKey = () => {
    if (!props.user() || shortcutsOpen()) return;
    if (!searchOpen()) searchProps.onOpen();
    searchFocusTick.set(searchFocusTick() + 1);
  };
  useCommand("forum.search", {
    enabled: () => !!props.user() && !shortcutsOpen(),
    run: openSearchFromKey,
  });
  useCommand("forum.shortcuts", { run: () => shortcutsOpen.set(!shortcutsOpen()) });
  // `mod+b` folds the channel column into its rail, or opens it again, as the sidebar button does.
  useCommand("forum.toggleChannels", {
    enabled: () => wide() && !shortcutsOpen(),
    run: toggleChannelsCollapsed,
  });
  useCommand("forum.refresh", {
    enabled: () => !nothingPicked() && !shortcutsOpen(),
    run: () => refreshThreads(),
  });
  // `n` and `p` open the next and the previous thread of the list, from the thread shown (the first
  // or the last when none is shown). They wait while the shortcut list is open.
  function stepThread(step: 1 | -1) {
    if (shortcutsOpen()) return;
    const list = posts();
    if (list.length === 0) return;
    const at = list.findIndex((p) => p.id === thread()?.id);
    const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : at + step;
    if (next < 0 || next >= list.length) return;
    openThread(list[next]);
  }
  useCommand("forum.next", {
    enabled: () => !shortcutsOpen() && posts().length > 0,
    run: () => stepThread(1),
  });
  // A new thread goes into the channel open in the threads column: not into favorites, the user's own
  // posts or replies, messages, or the results of a title search.
  const canCompose = () => !!props.user() && !!channel() && !favorites() && !mine() && !replies() && !messages() && !history() && searchTerm() === null;
  function openComposer() {
    if (!canCompose() || shortcutsOpen()) return;
    composing.set(true);
  }
  useCommand("forum.compose", {
    enabled: () => canCompose() && !shortcutsOpen(),
    run: openComposer,
  });
  // After a post: the channel's list reloads, and the new thread opens when the forum showed it.
  function threadPosted(thread: Post | undefined) {
    const c = channel();
    composing.set(false);
    if (c) openChannel(c);
    if (thread) openThread(thread);
  }
  useCommand("forum.prev", {
    enabled: () => !shortcutsOpen() && posts().length > 0,
    run: () => stepThread(-1),
  });
  cleanup(
    onEscape(() => {
      if (!shortcutsOpen()) return false;
      shortcutsOpen.set(false);
      return true;
    }),
  );

  // The search control, in the title bar or, where the platform draws none, the threads column's header.
  const searchProps: SearchProps = {
    open: searchOpen,
    draft: searchDraft,
    focusTick: () => searchFocusTick(),
    term: () => searchTerm() ?? "",
    signedIn: () => !!props.user(),
    onDraft: (text: string) => searchDraft.set(text),
    // Submitting searches; the field hides once the results arrive with hits (see fetchList).
    onSubmit: openSearch,
    onOpen: () => {
      animateSearchChange();
      searchOpen.set(true);
    },
    // A press outside the field: the field hides, and its draft goes back to the search shown.
    onHide: () => {
      animateSearchChange();
      searchOpen.set(false);
      searchDraft.set(searchTerm() ?? "");
    },
    onClose: () => {
      animateSearchChange();
      closeSearch();
    },
  };

  // The threads column's title: the search it shows, else the channel or list open.
  const headerTitle = () =>
    searchTerm() !== null ? `包含 “${searchTerm()}” 的帖子` : favorites() ? "收藏" : mine() ? "我的帖子" : replies() ? "我的回复" : messages() ? "消息" : history() ? "历史" : channel() ? channel()!.title : "帖子";

  // Nothing is open yet (no channel, list or search), so the column has nothing to list.
  const nothingPicked = () =>
    searchTerm() === null && !favorites() && !mine() && !replies() && !messages() && !history() && !channel();

  // The rows the threads column lists: the history's sections, or the threads as they are.
  const listRows = (): ListRow[] => (history() ? historyRows() : posts().map((post): ListRow => ({ kind: "post", post })));

  // True while the channel list is being fetched: the refresh icon dims and ignores presses.
  const channelsLoading = signal(false);

  // Only the newest request may set the list, so an earlier answer cannot
  // replace a later one (a signed-out load finishing after a signed-in one).
  let channelsRequest = 0;

  // `quiet` drops a failure silently: after sign-out, the channel list may refuse
  // the signed-out view, and that is expected rather than an error to show.
  function reloadChannels(quiet = false, force = false) {
    if (channelsLoading()) return;
    channelsLoading.set(true);
    const request = ++channelsRequest;
    cachedQuery(queryKeys.channels(props.user() ?? "anonymous"), loadChannels, force ? 0 : undefined)
      .then((list) => {
        if (request !== channelsRequest) return;
        channels.set(list);
        restorePlace(list);
      })
      .catch((e) => {
        if (request !== channelsRequest || quiet) return;
        // Signed out, a failed channel list is not an error to report: the sign-in dialog is what is needed.
        if (!props.user()) {
          props.onSignInNeeded?.();
          return;
        }
        notify("channels", "无法加载版块，点击重试。", () => reloadChannels());
      })
      .finally(() => {
        if (request === channelsRequest) channelsLoading.set(false);
      });
  }

  // Refresh the open list: favorites or the channel's threads, from page 1.
  function refreshThreads() {
    if (searchTerm() !== null) openSearch(searchTerm()!, true);
    else if (favorites()) showFavorites(true);
    else if (mine()) showMine(true);
    else if (replies()) showReplies(true);
    else if (messages()) showMessages(true);
    else if (history()) snapshotHistory();
    else if (channel()) openChannel(channel()!, true);
  }

  // Load the channel list on launch, and again on every sign-in or sign-out. Signing
  // out closes the open list and thread: a hidden channel, or favorites, needs an
  // account, so its threads must not stay on screen. A list still loading is dropped.
  // Whether the previous run saw a signed-in user: null on launch, so only a real sign-out is quiet.
  const wasSignedIn = signal<boolean | null>(null);
  effect(() => {
    const signedIn = !!props.user();
    untracked(() => {
      // Thread pages are per account too: sign-in and sign-out both drop them.
      clearReplyPageCache();
      if (!signedIn) {
        listRequest++;
        // Search needs an account: its field and results go with the sign-out.
        searchTerm.set(null);
        searchOpen.set(false);
        searchDraft.set("");
        // Cached lists are per account: they go with the sign-out.
        listCache.clear();
        clearFavoriteIds();
        // The signed-in channel list goes too: the reload below brings the signed-out one.
        channels.set(null);
        favorites.set(false);
        mine.set(false);
        replies.set(false);
        messages.set(false);
        history.set(false);
        channel.set(null);
        thread.set(null);
        posts.set([]);
        page.set(1);
        more.set(false);
        listLoading.set(false);
        refreshing.set(false);
        loadingMoreShown.set(false);
        loadingMore = false;
        moreFailures = 0;
        moreError.set(null);
      }
      reloadChannels(wasSignedIn() === true && !signedIn);
      wasSignedIn.set(signedIn);
    });
  });

  // A channel row; `delay` staggers its entrance when the stack opens.
  function renderChannel(c: Channel, delay = 0) {
    const selected = () => searchTerm() === null && !favorites() && !mine() && !replies() && !messages() && !history() && channel()?.id === c.id;
    return <ChannelRow channel={c} selected={selected} railed={railed} onPress={() => openChannel(c)} delay={delay} />;
  }

  // The stack of icons for the channels under More. Each icon overlaps the one before it;
  // the ones that do not fit are left out, and the first of them fades.
  function stackCells() {
    const w = stackWidth();
    const step = stackStep();
    const fit = w >= STACK_ICON ? Math.floor((w - STACK_ICON) / step) + 1 : 0;
    // The first icon is on top: the cells are drawn last to first, so each one covers the next.
    return hidden()
      .slice(0, fit + 1)
      .map((c, i) => ({ c, i }))
      .reverse()
      .map(({ c, i }) => (
        <View
          style={{
            position: "absolute",
            top: 2,
            left: i * step,
            width: STACK_ICON,
            height: STACK_ICON,
            borderRadius: STACK_ICON / 2,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: palette().surface,
          }}
        >
          <Text style={{ fontSize: 16 }}>{channelIcon(c.title)}</Text>
          {/* Later icons are paler: a surface-coloured veil over the icon, so each icon stays
              solid and the one before it still covers the next. The one that does not fit is
              veiled nearly out. */}
          <View
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              borderRadius: STACK_ICON / 2,
              backgroundColor: palette().surface,
              opacity: i < fit ? Math.min(0.7, i * 0.12) : 0.9,
            }}
          />
        </View>
      ));
  }

  // The thread the column shows: the last thread opened from a link, else the list's thread.
  const shownThread = () => (detour().length > 0 ? detour()[detour().length - 1] : thread());

  return (
    <View style={{ flex: 1, alignSelf: "stretch" }}>
      {titleBarShown() ? <TitleBar wide={wide} search={searchProps} /> : null}
      <View style={{ flex: 1, alignSelf: "stretch", flexDirection: "row" }}>
      {/* Any press while the channels are open collapses them; presses still reach what is under them. */}
      {moreOpen() && listAnchor() ? (
        <Overlay anchor={listAnchor()} onPressOutside={collapseMore}>
          <View style={{ width: 0, height: 0 }} />
        </Overlay>
      ) : null}
      {/* Column 1: channels and favorites, or a rail of their icons */}
      <View style={{ width: railed() ? RAIL_WIDTH : FULL_WIDTH, borderRightWidth: 1, borderColor: palette().border }}>
        <View
          style={{
            // Under the title bar the header sits flush against it; with no bar, it keeps the top inset.
            paddingTop: titleBarShown() ? 0 : 12,
            paddingHorizontal: railed() ? 0 : 12,
            paddingBottom: 4,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: railed() ? "center" : "space-between",
          }}
        >
          {railed() ? null : <Text style={{ fontSize: 12, fontWeight: 600, color: palette().muted }}>版块</Text>}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {railed() ? null : (
              <View
                onPress={channelsLoading() ? undefined : () => reloadChannels(false, true)}
                accessibilityLabel="刷新版块"
                tooltip={hint("刷新版块")}
                style={{ padding: 4, borderRadius: 6 }}
              >
                <RefreshIcon size={14} enabled={!channelsLoading()} spinning={channelsLoading()} />
              </View>
            )}
            {wide() && !titleBarShown() ? (
              <View
                onPress={toggleChannelsCollapsed}
                accessibilityLabel={channelsCollapsed() ? "展开版块" : "收起版块"}
                tooltip={hint(channelsCollapsed() ? "展开版块" : "收起版块")}
                style={{ padding: 4, borderRadius: 6 }}
              >
                <SidebarIcon size={16} />
              </View>
            ) : null}
          </View>
        </View>
        <Scroll style={{ flex: 1 }} contentStyle={{ paddingHorizontal: railed() ? 4 : 8, paddingBottom: 8, gap: 4 }}>
          {/* Channels with new posts, then More: the rest, shown when More is opened. */}
          {listed().map((c) => renderChannel(c))}
          {/* Channels without new posts: a stack of their icons; opening it lists them in place. */}
          {hidden().length > 0 ? (
            <View>
              {moreOpen() ? (
                // The rows are the overlay's anchor: a press on them is not outside it, so it
                // reaches the row's own press and picks the channel.
                <View ref={(n) => listAnchor.set(n)}>{hidden().map((c, i) => renderChannel(c, i * 40))}</View>
              ) : (
                <View
                  onPress={toggleMore}
                  accessibilityLabel="更多版块"
                  style={{ paddingVertical: 4, paddingHorizontal: railed() ? 4 : 8, borderRadius: 6 }}
                >
                  <View onLayout={({ bounds }) => stackWidth.set(bounds.size.width)} style={{ height: 30, overflow: "hidden" }}>
                    {stackCells()}
                  </View>
                </View>
              )}
            </View>
          ) : null}
          {/* Favorites: its own section after the channels, with the same row style. Signed in only. */}
          {props.user() ? (
            <>
              <View style={{ height: 1, marginVertical: 4, backgroundColor: palette().border }} />
              <View
                onPress={() => showFavorites()}
                accessibilityLabel="收藏"
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: favorites() && searchTerm() === null ? palette().selected : "transparent",
                }}
              >
                {railed() ? (
                  <Text style={{ fontSize: 18, textAlign: "center" }}>⭐</Text>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 18, width: 22, textAlign: "center" }}>⭐</Text>
                    <Text style={{ fontSize: 13, color: palette().text, flex: 1 }}>收藏</Text>
                  </View>
                )}
              </View>
              <View
                onPress={() => showMine()}
                accessibilityLabel="我的帖子"
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: mine() && searchTerm() === null ? palette().selected : "transparent",
                }}
              >
                {railed() ? (
                  <Text style={{ fontSize: 18, textAlign: "center" }}>📝</Text>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 18, width: 22, textAlign: "center" }}>📝</Text>
                    <Text style={{ fontSize: 13, color: palette().text, flex: 1 }}>我的帖子</Text>
                  </View>
                )}
              </View>
              <View
                onPress={() => showReplies()}
                accessibilityLabel="我的回复"
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: replies() && searchTerm() === null ? palette().selected : "transparent",
                }}
              >
                {railed() ? (
                  <Text style={{ fontSize: 18, textAlign: "center" }}>💬</Text>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 18, width: 22, textAlign: "center" }}>💬</Text>
                    <Text style={{ fontSize: 13, color: palette().text, flex: 1 }}>我的回复</Text>
                  </View>
                )}
              </View>
              <View
                onPress={() => showMessages()}
                accessibilityLabel="消息"
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: messages() && searchTerm() === null ? palette().selected : "transparent",
                }}
              >
                {railed() ? (
                  <Text style={{ fontSize: 18, textAlign: "center" }}>✉️</Text>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 18, width: 22, textAlign: "center" }}>✉️</Text>
                    <Text style={{ fontSize: 13, color: palette().text, flex: 1 }}>消息</Text>
                  </View>
                )}
              </View>
              <View
                onPress={showHistory}
                accessibilityLabel="历史"
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: history() && searchTerm() === null ? palette().selected : "transparent",
                }}
              >
                {railed() ? (
                  <Text style={{ fontSize: 18, textAlign: "center" }}>🕘</Text>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 18, width: 22, textAlign: "center" }}>🕘</Text>
                    <Text style={{ fontSize: 13, color: palette().text, flex: 1 }}>历史</Text>
                  </View>
                )}
              </View>
            </>
          ) : null}
        </Scroll>
        {props.footer ? props.footer(railed()) : null}
      </View>

      {/* Column 2: threads of the channel, or favorites */}
      <View style={{ width: 340, borderRightWidth: 1, borderColor: palette().border }}>
        <View style={{ padding: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          {searchOpen() && !titleBarShown() ? null : (
            <Text style={{ fontSize: 15, color: palette().text, flex: 1 }}>{headerTitle()}</Text>
          )}
          {titleBarShown() ? null : <SearchControl {...searchProps} />}
          {canCompose() ? (
            <View onPress={openComposer} accessibilityLabel="发新帖" tooltip={hint("写新帖子 (c)")} style={{ padding: 4, borderRadius: 6 }}>
              <PencilIcon size={16} />
            </View>
          ) : null}
          <View
            onPress={refreshing() || (!favorites() && !mine() && !replies() && !messages() && !history() && !channel()) ? undefined : refreshThreads}
            accessibilityLabel="刷新帖子"
            tooltip={hint("刷新帖子")}
            style={{ padding: 4, borderRadius: 6 }}
          >
            <RefreshIcon size={14} enabled={!refreshing() && (favorites() || mine() || replies() || messages() || history() || !!channel())} spinning={refreshing()} />
          </View>
        </View>
        {searchTerm() !== null && !listLoading() && posts().length === 0 ? (
          <Text style={{ fontSize: 13, color: palette().muted, textAlign: "center", padding: 16 }}>No threads match “{searchTerm()}”.</Text>
        ) : null}
        {history() && searchTerm() === null && historyRows().length === 0 ? (
          <Text style={{ fontSize: 13, color: palette().muted, textAlign: "center", padding: 16 }}>你打开的帖子会出现在这里。</Text>
        ) : null}
        {listLoading() ? (
          <Scroll style={{ flex: 1 }}>
            <ThreadSkeleton />
          </Scroll>
        ) : nothingPicked() ? (
          <Placeholder
            title="选择一个版块以查看其中的帖子。"
            detail={props.user() ? undefined : "登录后可查看收藏、帖子、回复和消息。"}
          />
        ) : (
        // A virtualized list: only the rows near the viewport exist, and they are reused as
        // the user scrolls. Its end (loading, failure, or "No more threads.") is the footer.
        <List
          style={{ flex: 1 }}
          contentStyle={{ padding: 8, gap: 6 }}
          each={listRows()}
          estimatedItemSize={64}
          onLoadMore={loadMore}
          footer={() => (
            <View>
              {loadingMoreShown() ? <LoadingBar /> : null}
              {!more() && posts().length > 0 && !loadingMoreShown() ? (
                <Text style={{ fontSize: 13, color: palette().muted, textAlign: "center", padding: 16 }}>没有更多帖子了。</Text>
              ) : null}
            </View>
          )}
        >
          {(row) => (
            // A section title of the history, or a thread. The row's thread is read through `row()`, as ThreadRow reads its item.
            row().kind === "header" ? (
              <Text style={{ fontSize: 11, color: palette().muted, paddingTop: 10, paddingBottom: 2, paddingHorizontal: 8 }}>{titleOf(row())}</Text>
            ) : (
              <ThreadRow
                item={() => postOf(row())}
                selected={() => (messages() ? peer() : thread())?.id === postOf(row()).id}
                avatar={() => {
                  const name = avatarName(postOf(row()));
                  return name ? avatars()[name] : undefined;
                }}
                // The favorites list is all favorites, so its rows carry no star.
                favorite={() => !favorites() && !!props.user() && isFavorite(postOf(row()).id)}
                onPress={() => openThread(postOf(row()))}
              />
            )
          )}
        </List>
        )}
      </View>

      {/* Column 3: the open thread. Under the title bar it extends up into the bar (a negative top margin),
          so the thread's title sits in the bar's caption area. */}
      <View style={{ flex: 1, alignSelf: "stretch", marginTop: titleBarShown() ? -titleBar().height : 0 }}>
        {composing() && canCompose() ? (
          <NewThread fid={channel()!.id} channel={channel()!.title} onPosted={threadPosted} onClose={() => composing.set(false)} />
        ) : messages() && peer() && detour().length === 0 ? (
          <Conversation peer={() => peer()!} onOpenThread={openLinkedThread} />
        ) : shownThread() ? (
          <Thread
            // A thread from a link has no forum of its own here: its first page names it.
            fid={detour().length > 0 ? "" : (shownThread()!.fid ?? channel()?.id ?? "")}
            post={shownThread()!}
            signedIn={!!props.user()}
            focusPid={resumeFloor() ?? (detour().length > 0 ? detour()[detour().length - 1].focus : undefined)}
            onOpenThread={openLinkedThread}
            onBack={detour().length > 0 ? backFromLink : undefined}
            shortcutsOpen={() => shortcutsOpen()}
            onUnfavorited={() => {
              // In the favorites list, the removed thread leaves the list.
              if (favorites() && detour().length === 0) posts.set(posts().filter((p) => p.id !== thread()?.id));
            }}
          />
        ) : (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: 13, color: palette().muted }}>请选择一个帖子</Text>
          </View>
        )}
      </View>
      </View>
      {shortcutsOpen() ? <ShortcutsHelp keys={shortcutRows()} onClose={() => shortcutsOpen.set(false)} /> : null}
    </View>
  );
}
