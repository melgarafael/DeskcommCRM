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

/**
 * O executor avisa a cada 30 segundos. Nove avisos perdidos seguidos: ele caiu, ou a resposta que lhe deu o trabalho se perdeu.
 * Um pouco menos de cinco minutos: a batida que chega milissegundos adiantada não espera a seguinte.
 */
const SEM_SINAL_MS = 285_000;
/** O relógio bate a cada minuto. Mais que isto sem olhar e a contagem recomeça: quem ficou fora do ar pode ter sido este aplicativo. Com relógio mais lento, vale só o prazo. */
const SEM_OLHAR_MS = 150_000;
/** Prazo menos isto é depois do último sinal: para `fn_trabalhadores_varrer`, quem parou foi o executor, e não o tempo. */
const DEPOIS_DO_SINAL_MS = 121_000;
const vistas = new Map<string, { sinal: string; desde: number }>();
let olhou = -Infinity;

/**
 * Antecipa o prazo de quem parou de avisar, e `varrer` devolve a vaga em seguida. Sem isto ela ficaria presa até o fim do prazo.
 * O silêncio é contado pelo que ESTE processo viu, e não pela hora do banco: depois de uma atualização, a execução que
 * continuou trabalhando tem tempo de avisar antes de ser dada como perdida. Se o executor voltar e encerrar entre este passo e
 * `varrer`, o motivo gravado é o prazo, e a tarefa não se repete sozinha.
 */
const silencio: PassoDoRelogio = {
  nome: "silencio",
  async rodar(admin) {
    const agora = performance.now();
    if (agora - olhou > SEM_OLHAR_MS) vistas.clear();
    const emCurso = await ler<{ id: string; ultimo_sinal_em: string | null; prazo_em: string }[]>(
      admin.from("trabalhadores_execucoes").select("id, ultimo_sinal_em, prazo_em").in("situacao", ["rodando", "parando"]),
      "trabalhadores_execucoes",
    );
    olhou = agora;
    const ids = new Set(emCurso.map((e) => e.id));
    for (const id of vistas.keys()) if (!ids.has(id)) vistas.delete(id);
    let paradas = 0;
    for (const { id, ultimo_sinal_em: sinal, prazo_em } of emCurso) {
      if (sinal === null) continue;
      const vista = vistas.get(id);
      if (vista?.sinal !== sinal) {
        vistas.set(id, { sinal, desde: agora });
        continue;
      }
      if (agora - vista.desde < SEM_SINAL_MS) continue;
      const prazo = Date.parse(sinal) + DEPOIS_DO_SINAL_MS;
      if (Date.parse(prazo_em) <= prazo) continue;
      // Só se ela continua calada: um sinal que chegue agora vence.
      const mudou = await ler<{ id: string }[]>(
        admin
          .from("trabalhadores_execucoes").update({ prazo_em: new Date(prazo).toISOString() })
          .eq("id", id).eq("ultimo_sinal_em", sinal).in("situacao", ["rodando", "parando"]).select("id"),
        "trabalhadores_execucoes",
      );
      paradas += mudou.length;
    }
    return paradas;
  },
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
export const PASSOS: readonly PassoDoRelogio[] = [silencio, varrer, contas, agendar, detectar];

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
