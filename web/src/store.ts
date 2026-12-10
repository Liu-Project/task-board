import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeMode = 'light' | 'dark';
export type LiveStatus = 'connecting' | 'live' | 'offline';

interface UiState {
  themeMode: ThemeMode;
  liveStatus: LiveStatus;
  setThemeMode: (mode: ThemeMode) => void;
  toggleTheme: () => void;
  setLiveStatus: (status: LiveStatus) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      themeMode: 'light',
      liveStatus: 'offline',
      setThemeMode: (mode) => set({ themeMode: mode }),
      toggleTheme: () => set({ themeMode: get().themeMode === 'light' ? 'dark' : 'light' }),
      setLiveStatus: (status) => set({ liveStatus: status })
    }),
    { name: 'kanban-ui', partialize: (s) => ({ themeMode: s.themeMode }) }
  )
);
