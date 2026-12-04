import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Api } from "./api";
import { Root } from "./Root";
import "./styles.css";
import { applyTheme, savedTheme } from "./themes";

applyTheme(savedTheme());

const api = new Api();
createRoot(document.getElementById("root")!).render(<StrictMode><Root api={api} /></StrictMode>);
