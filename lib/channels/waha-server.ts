import { z } from "zod";

/** Fatos do endpoint server/version, sem credenciais nem corpo livre de erro. */
const serverIdentity = z.object({
  version: z.string().max(100).optional(),
  engine: z.string().max(100).optional(),
  tier: z.string().max(100).optional(),
});

export interface WahaServerCapabilities {
  version: string | null;
  engine: string | null;
  tier: string | null;
  multipleSessions: "supported" | "unsupported" | "unknown";
}

const VERSOES_MEDIDAS_COM_VARIAS_SESSOES = new Set(["2026.7.2", "2026.10.1"]);

export function describeWahaServer(input: unknown): WahaServerCapabilities {
  const parsed = serverIdentity.safeParse(input);
  const facts = parsed.success ? parsed.data : {};
  return {
    version: facts.version ?? null,
    engine: facts.engine ?? null,
    tier: facts.tier ?? null,
    // Prova local qa-waha-core: somente sessões simultâneas em SCAN_QR_CODE, sem
    // pairing/envio. 2026.10.1 medida no bump do Node2Shell: três sessões CORE/NOWEB
    // em SCAN_QR_CODE, x86 e ARM64. Nenhuma combinação não medida recebe bloqueio.
    multipleSessions: VERSOES_MEDIDAS_COM_VARIAS_SESSOES.has(facts.version ?? "") && facts.engine === "NOWEB" ? "supported" : "unknown",
  };
}
