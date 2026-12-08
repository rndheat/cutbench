import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CutBench } from "@/components/cutbench/cut-bench";
import "./styles.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <CutBench />
    </StrictMode>,
  );
}
