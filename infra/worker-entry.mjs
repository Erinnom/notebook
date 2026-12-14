// ===========================================================================
// worker-entry.mjs — entrée du conteneur worker (Phase 2 INFRA).
//
// Importe l'entrée BullMQ du worker (worker/src/index.ts compilé en
// dist/src/index.js) dès qu'elle existe. En son absence, le conteneur veille
// : l'image est opérationnelle (chaîne d'outils vérifiée par le healthcheck,
// volumes montés) et le branchement de la file est une dette Phase 3
// (worker/REPORT-phase1.md §5). Le rendu reste disponible en CLI :
//   node /app/worker/dist/src/cli.js <fichier.md> --format pdf|html
// ===========================================================================
import fs from "node:fs";

const INDEX = "/app/worker/dist/src/index.js";

if (fs.existsSync(INDEX)) {
  await import(INDEX);
} else {
  console.log("[worker] dist/src/index.js absent : veille (entrée BullMQ non livrée, dette Phase 3).");
  console.log("[worker] rendu disponible via : node /app/worker/dist/src/cli.js <fichier.md> --format pdf|html");
  setInterval(() => {}, 1 << 30);
}