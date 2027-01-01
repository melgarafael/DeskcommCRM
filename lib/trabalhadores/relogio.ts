import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

import { soltarContasSemAcesso } from "./contas";
import type { EventoDeRotina } from "./contratos";
import { chamar, ler, trabalhadoresLigados } from "./modulo";
import { DETECTORES, PASSOS_LIGADOS, type PassoDoRelogio } from "./relogio-encaixes";

const contas: PassoDoRelogio = {
  nome: "contas",
  rodar: (admin, _fora, requestId) => soltarContasSemAcesso(admin, requestId),
};

const varrer: PassoDoRelogio = {
  nome: "varrer",
  rodar: (admin) => chamar<number>(admin, "fn_trabalhadores_varrer"),
};

const agendar: PassoDoRelogio = {
  nome: "agendar",
  async rodar(admin, fora) {
    const feito = await chamar<Record<string, number>>(admin, "fn_trabalhadores_agendar", { p_fora: fora });
    return Object.values(feito).reduce((soma, n) => soma + n, 0);
  },
};

const detectar: PassoDoRelogio = {
  nome: "detectar",
  async rodar(admin, fora, requestId) {
    const eventos = Object.keys(DETECTORES) as EventoDeRotina[];
    // ponytail: as 500 rotinas por evento mais antigas da instalação; além disso, paginar com memória entre rodadas.
    const rotinas = await ler<
      Array<{ id: string; organization_id: string; evento: EventoDeRotina; parametros: Record<string, string | number | boolean>; max_alvos: number }>
    >(
      admin
        .from("trabalhadores_rotinas")
        .select("id, organization_id, evento, parametros, max_alvos")
        .eq("situacao", "ativa")
        .in("evento", eventos)
        .order("created_at", { ascending: true })
        .limit(500),
      "trabalhadores_rotinas",
    );
    const ligadas = new Map<string, boolean>();
    let criadas = 0;
    for (const r of rotinas) {
      if (fora.includes(r.organization_id)) continue;
      if (!ligadas.has(r.organization_id)) ligadas.set(r.organization_id, await trabalhadoresLigados(admin, r.organization_id));
      if (!ligadas.get(r.organization_id)) continue;
      try {
        const disparos = await DETECTORES[r.evento]({
          admin,
          orgId: r.organization_id,
          rotinaId: r.id,
          parametros: r.parametros,
          limite: r.max_alvos,
        });
        for (const d of disparos) {
          const feito = await chamar<{ situacao: string }>(admin, "fn_trabalhadores_disparar", {
            p_org: r.organization_id,
            p_rotina: r.id,
            p_chave: d.chave,
            p_vinculos: d.vinculos,
            p_quantidade: d.quantidade,
          });
          if (feito.situacao === "criou") criadas += 1;
        }
      } catch (erro) {
        // Uma rotina com defeito não segura as outras.
        registrarFalha(`detectar:${r.evento}`, requestId, erro, { organization_id: r.organization_id, rotina_id: r.id });
      }
    }
    return criadas;
  },
};

/** A ordem importa: primeiro libera a vaga e o que ficou preso, depois cria trabalho novo. */
export const PASSOS: readonly PassoDoRelogio[] = [varrer, contas, agendar, detectar];

function registrarFalha(passo: string, requestId: string, erro: unknown, extra: Record<string, unknown> = {}): void {
  logger.error("[trabalhadores.relogio] o passo falhou", {
    ...extra,
    passo,
    request_id: requestId,
    error: (erro instanceof Error ? erro.message : String(erro)).slice(0, 500),
  });
}

export interface Rodada {
  /** Passo → linhas mexidas. */
  feitos: Record<string, number>;
  falharam: string[];
}

export async function rodarRelogio(
  admin: SupabaseClient,
  fora: string[],
  requestId: string,
  passos: readonly PassoDoRelogio[] = [...PASSOS, ...PASSOS_LIGADOS],
): Promise<Rodada> {
  const rodada: Rodada = { feitos: {}, falharam: [] };
  for (const passo of passos) {
    try {
      rodada.feitos[passo.nome] = await passo.rodar(admin, fora, requestId);
    } catch (erro) {
      rodada.falharam.push(passo.nome);
      registrarFalha(passo.nome, requestId, erro);
    }
  }
  return rodada;
}

/** A batida inteira, igual na rota do agendador e no relógio HTTP. `null`: o módulo não está instalado. */
export async function baterRelogio(admin: SupabaseClient, requestId: string): Promise<Rodada | null> {
  if (!(await moduloLigado(admin, "trabalhadores"))) return null;
  return rodarRelogio(admin, await idsDeOrgsParadas(admin), requestId);
}
