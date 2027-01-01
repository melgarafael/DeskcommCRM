import type { SupabaseClient } from "@supabase/supabase-js";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";

import { andarAvaliacoes } from "./avaliacao/medir";
import { DETECTORES } from "./detectores";
import { avancarEnsaios } from "./ensaio/ensaio";
import { andarPropostas } from "./propostas/aplicar";

export { DETECTORES };

export interface PassoDoRelogio {
  nome: string;
  /** `fora`: empresas paradas neste minuto. Devolve quantas linhas mexeu. */
  rodar(admin: SupabaseClient, fora: string[], requestId: string): Promise<number>;
}

/** Depois dos passos do núcleo. O ensaio vem por último: é o único que espera resposta de modelo de IA. */
export const PASSOS_LIGADOS: readonly PassoDoRelogio[] = [
  {
    nome: "propostas",
    async rodar(admin, _fora, requestId) {
      const { aplicados, resolvidos } = await andarPropostas(admin, getRequestPool(), requestId);
      return aplicados + resolvidos;
    },
  },
  { nome: "avaliacoes", rodar: (admin, fora, requestId) => andarAvaliacoes(admin, fora, requestId) },
  { nome: "ensaios", rodar: (admin, _fora, requestId) => avancarEnsaios(admin, getRequestPool(), requestId) },
];
