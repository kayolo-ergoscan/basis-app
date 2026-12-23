// /story — the former front page (VISUAL §13): the story in one scroll. The page and its string table load lazily (Page.tsx).
import type { FeatureRoute } from "@/app/types";

const route: FeatureRoute = {
  id: "home",
  path: "/story",
  load: () => import("./Page"),
  nav: null,
  titleKey: "home.title",
  commands: [
    { id: "home.open", labelKey: "home.cmd.story", to: "/story", keywords: "story landing hero note история расписка" },
    { id: "home.moments", labelKey: "home.cmd.moments", to: "/learn#moments", keywords: "promise stamp trust back redeem moments обещание печать доверие обеспечение погашение" },
    { id: "home.mainnet", labelKey: "home.cmd.mainnet", to: "/story#mainnet", keywords: "mainnet reserves trackers today test use сеть резервы трекеры" },
  ],
};
export default route;
