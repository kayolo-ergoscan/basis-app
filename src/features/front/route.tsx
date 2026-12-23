// / — the front page: what Basis is for, a try by hand, two ways into the wallet. Lazy with its string table (Page.tsx).
import type { FeatureRoute } from "@/app/types";

const route: FeatureRoute = {
  id: "front",
  path: "/",
  load: () => import("./Page"),
  nav: { order: 0, labelKey: "nav.story", icon: "home" },
  titleKey: "front.title",
  commands: [{ id: "front.open", labelKey: "front.cmd", to: "/", keywords: "home start front pay get главная начало платить получать" }],
};
export default route;
