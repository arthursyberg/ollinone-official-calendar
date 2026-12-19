import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, type Boot } from "./App.tsx";
import "./styles.css";

// The server puts the signed-in User into the page (src/web-app.ts).
const boot = JSON.parse(document.getElementById("boot")?.textContent ?? "null") as Boot;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App boot={boot} />
  </StrictMode>,
);
