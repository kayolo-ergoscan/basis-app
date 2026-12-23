// House typography (no-break spaces, thin thousands) for a lazy page's string table, merged once when the page loads.
import { typo } from "@/content";
import { addI18n } from "./lang";

export function addTypeset(b: { en: Record<string, string>; ru: Record<string, string> }): void {
  const set = (d: Record<string, string>, lang: "en" | "ru") => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typo(v, lang)]));
  addI18n({ en: set(b.en, "en"), ru: set(b.ru, "ru") });
}
