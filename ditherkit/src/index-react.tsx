import "./index.scss";
import { mountPanel } from "./main";
import { initUXP } from "./api/uxp";

const app = document.getElementById("app");
if (app) mountPanel(app);
initUXP();
