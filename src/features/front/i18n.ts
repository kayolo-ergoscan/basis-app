// front: the title and the command label (eager). The page's own strings are in strings.ts (lazy).
import type { I18nBundle } from "@/app/types";

export default {
  en: { "front.title": "Many small payments, one transaction", "front.cmd": "Home" },
  ru: { "front.title": "Много маленьких платежей, одна транзакция", "front.cmd": "Главная" },
} satisfies I18nBundle;
