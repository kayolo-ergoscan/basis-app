// /about — «How it works»: one calm list of everything that is not the wallet (sandbox, network, tracker, learning,
// questions, developers). The footer's one link. Lazy.
import type { FeatureRoute } from "@/app/types";

const route: FeatureRoute = {
  id: "about",
  path: "/about",
  load: () => import("./Page"),
  nav: { order: 6, labelKey: "nav.about", icon: "learn" },
  titleKey: "nav.about",
  commands: [],
};
export default route;
