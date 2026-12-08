import { createFileRoute } from "@tanstack/react-router";
import { CutBench } from "@/components/cutbench/cut-bench";

export const Route = createFileRoute("/")({
  component: CutBench,
});
