(function initializeCandidateBatchActions(root) {
  const codes = typeof require === "function" ? require("../shared/codes") : root.diskSnoopCodes;
  async function processItemsIndependently(items, moveItem) {
    const successes = [];
    const failures = [];
    for (const item of items || []) {
      try {
        const value = await moveItem(item);
        successes.push({ item, value });
      } catch (error) {
        failures.push({ item, error });
      }
    }
    return {
      successes,
      failures,
      movedCount: successes.length,
      failedCount: failures.length
    };
  }

  function replaceSelectionWithAiDelete(selectedIds, candidates, classifications, canMove) {
    selectedIds.clear();
    let total = 0;
    let protectedCount = 0;
    for (const item of candidates || []) {
      if (classifications.get(String(item.id)) !== "APAGAR") continue;
      total += 1;
      if (!canMove(item)) {
        protectedCount += 1;
        continue;
      }
      selectedIds.add(item.id);
    }
    return { total, selectedCount: selectedIds.size, protectedCount };
  }

  // code: the structured error code, when main sent one (F4). The text is
  // only read for errors without a code, which come from the file system.
  function moveFailureKind(message, code) {
    if (code && Object.hasOwn(codes.MOVE_FAILURE_KIND, code)) return codes.MOVE_FAILURE_KIND[code];
    const normalized = String(message || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (normalized.includes("ebusy")
      || normalized.includes("enotempty")
      || normalized.includes("resource busy")
      || normalized.includes("em uso")
      || normalized.includes("usado por outro processo")) return "in-use";
    if (normalized.includes("eacces")
      || normalized.includes("eperm")
      || normalized.includes("access denied")
      || normalized.includes("permission denied")
      || normalized.includes("acesso negado")
      || normalized.includes("permissao")) return "access-denied";
    if (normalized.includes("mudou desde a analise")
      || normalized.includes("faca um novo scan")
      || normalized.includes("enoent")) return "stale";
    if (normalized.includes("nao foi possivel confirmar quais pastas sao sincronizadas")) return "sync-unavailable";
    if (normalized.includes("pasta sincronizada com a nuvem")) return "sync-protected";
    if (normalized.includes("protegido")
      || normalized.includes("sensivel")
      || normalized.includes("dados internos")
      || normalized.includes("disksnoop nao move")
      || normalized.includes("bloqueia isso por seguranca")) return "protected";
    return "other";
  }

  const api = {
    processItemsIndependently,
    replaceSelectionWithAiDelete,
    moveFailureKind
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.diskSnoopCandidateBatchActions = api;
})(typeof window !== "undefined" ? window : null);
