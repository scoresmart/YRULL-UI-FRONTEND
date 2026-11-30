import { create } from 'zustand';

const FAVOURITES_KEY = 'favouriteWaIds';
const loadFavourites = () => {
  try {
    const raw = localStorage.getItem(FAVOURITES_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
};

// Category chips (labels) shown after All / Unread / Favourites. null until
// the user changes them: then the default set (DEFAULT_CATEGORY_NAMES).
const CATEGORIES_KEY = 'chatCategoryTagIds';
const loadCategories = () => {
  try {
    const raw = localStorage.getItem(CATEGORIES_KEY);
    const ids = raw ? JSON.parse(raw) : null;
    return Array.isArray(ids) ? ids : null;
  } catch {
    return null;
  }
};
export const DEFAULT_CATEGORY_NAMES = ['enrolled', 'newlead', 'prospect', 'followup', 'cnp'];

export const useChatStore = create((set) => ({
  selectedWaId: null,
  selectedIgUserId: null,
  conversationFilter: 'all', // all | unread | favourites
  sort: 'newest', // newest | oldest | unread
  search: '',
  tagFilter: null, // tag id to filter conversations by label
  favouriteWaIds: loadFavourites(), // starred chats, persisted to localStorage
  categoryTagIds: loadCategories(), // label chips; null = the defaults
  // Bumped by the contact info panel's Search button; the chat window watches it.
  searchRequest: 0,

  toggleFavourite: (waId) =>
    set((s) => {
      const next = new Set(s.favouriteWaIds);
      if (next.has(waId)) next.delete(waId);
      else next.add(waId);
      try {
        localStorage.setItem(FAVOURITES_KEY, JSON.stringify([...next]));
      } catch {
        /* storage unavailable (private mode) — keep the in-memory set */
      }
      return { favouriteWaIds: next };
    }),
  setSelectedWaId: (waId) => set({ selectedWaId: waId }),
  setSelectedIgUserId: (id) => set({ selectedIgUserId: id }),
  setFilter: (filter) => set({ conversationFilter: filter }),
  setSort: (sort) => set({ sort }),
  setSearch: (search) => set({ search }),
  setTagFilter: (tagId) => set({ tagFilter: tagId }),
  setCategoryTagIds: (ids) => {
    try {
      localStorage.setItem(CATEGORIES_KEY, JSON.stringify(ids));
    } catch {
      /* storage unavailable: kept for this session */
    }
    set({ categoryTagIds: ids });
  },
  requestChatSearch: () => set((s) => ({ searchRequest: s.searchRequest + 1 })),
  reset: () =>
    set({ selectedWaId: null, selectedIgUserId: null, conversationFilter: 'all', sort: 'newest', search: '', tagFilter: null }),
}));
