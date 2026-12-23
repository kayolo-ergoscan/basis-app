// /help — short answers to what people ask about the wallet, and what can go wrong (/help#risks). Lazy.
import type { FeatureRoute } from "@/app/types";

const route: FeatureRoute = {
  id: "help",
  path: "/help",
  load: () => import("./Page"),
  nav: { order: 2.5, labelKey: "nav.help", icon: "info" },
  titleKey: "nav.help",
  commands: [
    { id: "help.open", labelKey: "nav.help", to: "/help", keywords: "help how pay get deposit помощь как платить получать залог" },
    { id: "help.risks", labelKey: "help.cmd.risks", to: "/help#risks", keywords: "risks lose money audit beta риски потерять аудит бета" },
  ],
};
export default route;
