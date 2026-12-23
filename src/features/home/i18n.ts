// home: the title and command labels (eager). The page's own strings are in strings.ts (lazy, see Page.tsx).
import type { I18nBundle } from "@/app/types";

export default {
  en: {
    "home.title": "The story of one note",
    "home.cmd.story": "The story of one note",
    "home.cmd.moments": "Five moments of one note",
    "home.cmd.mainnet": "Mainnet now: Basis on Ergo today",
  },
  ru: {
    "home.title": "История одной расписки",
    "home.cmd.story": "История одной расписки",
    "home.cmd.moments": "Пять моментов одной расписки",
    "home.cmd.mainnet": "Основная сеть сейчас: Basis в Ergo сегодня",
  },
} satisfies I18nBundle;
