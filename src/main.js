import "./style.css";
import "reset-css";

import gesture, {
  drag,
  doubleClick,
  pan,
  rotate,
  zoom,
  cssVars,
} from "./index.js";

const ctrl = gesture(
  "#knob",
  drag(),
  doubleClick(),
  pan({ damping: 0.2 }),
  rotate({ damping: 0.2 }),
  zoom({ min: 0.5, max: 4, damping: 0.2 }),
  cssVars()
);
ctrl.on("doubleClick", ctrl.resetAll);
