import { create } from 'zustand';

// Today unmounts on main navigation. Keep one unsaved note in this window
// only, separate from saved entries, backups and the app's persistence layer.
export const useQuickMemo = create(() => ({ text: '', date: '', saving: false }));
