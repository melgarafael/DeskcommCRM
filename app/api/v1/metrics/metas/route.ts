/**
 * GET /api/v1/metrics/metas — a meta do mês e o progresso contra ela
 * (issue #3025, fatia 1) — e, aditivo, as metas de vendedor agrupadas por
 * loja/setor (`lojas`), que o modo TV do Desempenho mostra (#6429, A').
 *
 * ─── A pergunta que a tela não sabia responder ──────────────────────────────
 * O Desempenho mostrava só o realizado. "Estamos em quantos por cento da meta?"
 * não tinha resposta porque não havia DENOMINADOR. Esta rota lê o alvo
 * cadastrado (`crm_metas`) e conta o realizado na MESMA janela — nunca em
 * janelas diferentes, que fechariam a conta errado na virada do mês.
 *
 * ─── A conta mora em `lib/metrics/metas-do-mes.ts` ──────────────────────────
 * O modo TV da tela de Desempenho (#6429) usa a MESMA função, para a TV e o
 * painel «Meta do mês» nunca mostrarem números diferentes na mesma hora. O que
 * vem daqui é a resposta HTTP: validação da janela, tradução da explicação e
 * os códigos de erro. Toda a régua (won + closed_at em [de, ate), count exato
 * para quantidade, soma paginada em centavos para valor, moeda da organização,
 * `projetarFimDaJanela`, agrupamento por setor sem contar pessoa em dobro)
 * está documentada lá.
 *
 * ─── Sem meta NÃO é zero ────────────────────────────────────────────────────
 * Sem linha em `crm_metas`, a resposta sai com `metas: []`, `motivo:
 * "sem_meta"` e uma `explicacao`. Zero significaria "realizou nada", que é uma
 * afirmação FALSA — a empresa pode ter vendido 30 e simplesmente não ter alvo.
 * A explicação sai no idioma de quem pediu.
 *
 * ─── As duas parcelas do período (fatia 2, item 1, da #3602) ────────────────
 * A meta continua contando VENDAS GANHAS, e valor não entra no percentual. Ao
 * lado dela a rota passa a devolver `valores_do_periodo`: "vendido único"
 * (`value_cents`) e "recorrência nova mensal" (`recurring_value_cents` dos
 * ganhos com `recurring_period = 'monthly'`), SEPARADOS. Nada é somado entre as
 * duas parcelas — a régua é `lib/metrics/valores-do-periodo.ts`. Sai mesmo sem
 * meta cadastrada: "não há alvo" não é motivo para esconder quanto entrou no mês.
 *
 * A org vem do cookie validado (`requireRole`) ou da LINHA do token, NUNCA do
 * query. Read-only ⇒ sem audit.
 *
 * Sessão OU token de servidor `dsk_…` com `mcp:read` (Spec 33, R3). A meta é da
 * empresa/funil, mas o realizado vem de `crm_leads`, que na sessão a RLS recorta
 * por atendente; o token lê a organização inteira, então exige `manager`.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { lerMetasDoMes } from "@/lib/metrics/metas-do-mes";
import { dataIsoNoFuso, fusoDaOrganizacao } from "@/lib/propostas/data-no-fuso";
import { inicioDoDia } from "@/lib/relatorios/janela";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

/**
 * O 1º dia do mês da janela pedida, como `YYYY-MM-01`.
 *
 * Sai do TEXTO da ISO, não do instante convertido para UTC: a string carrega o
 * fuso de quem pediu (`2026-09-01T00:00:00-03:00`), e é o mês DELE que a meta
 * precisa casar. Converter para UTC faria quem está em UTC+13 pedir setembro e
 * receber a meta de agosto.
 */
function primeiroDiaDoMes(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  // Piso agent: o atendente vê a meta da empresa — é o número que a tela dele
  // mostra. A escrita é que exige manager (policy da tabela + Server Action).
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "metrics",
    role: "agent",
    scope: "mcp:read",
    tokenRole: "manager",
  });
  if (!authz.ok) return authz.response;
  // Está em PUBLIC_PATHS: o teto do token é a única contagem das chamadas dele.
  const teto = await tetoDeEscritaDoToken(authz, "metrics", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
      requestId,
    });
  }

  const to = parsed.data.to ? new Date(parsed.data.to) : new Date();
  // O mês vem do TEXTO da janela quando ela foi pedida (a string carrega o fuso
  // de quem pediu). Sem `from`, é o mês corrente no fuso da ORGANIZAÇÃO, o mesmo
  // do modo TV: em UTC, às 21h do dia 31 em São Paulo a rota já procurava a meta
  // do mês seguinte e respondia que a empresa não tinha meta.
  let periodo: string;
  let from: Date;
  if (parsed.data.from) {
    periodo = primeiroDiaDoMes(parsed.data.from);
    from = new Date(parsed.data.from);
  } else {
    const fuso = await fusoDaOrganizacao(authz.supabase, authz.organizationId);
    periodo = primeiroDiaDoMes(dataIsoNoFuso(to, fuso));
    from = inicioDoDia(periodo, fuso);
  }
  if (from.getTime() >= to.getTime()) {
    return fail("validation_failed", t("Janela inválida: 'from' deve ser anterior a 'to'."), 422, {
      requestId,
    });
  }
  const de = from.toISOString();
  const ate = to.toISOString();

  const resultado = await lerMetasDoMes({
    supabase: authz.supabase,
    orgId: authz.organizationId,
    de,
    ate,
    periodo,
    agora: new Date(),
    // A rota não conhece o nome da organização (o portão não o devolve); o modo
    // TV, que tem o `activeOrg`, passa o nome. Sem nome, o grupo sem setores
    // aparece como «Sem loja» em vez de inventar um rótulo.
    nomeDaOrganizacao: null,
  });
  if (!resultado.ok) {
    // Sem a moeda da organização não há como dizer quais negócios contam para a
    // meta em valor: a leitura compartilhada recusa, e aqui a recusa vira texto.
    if (resultado.motivo === "moeda_da_organizacao_indisponivel") {
      return fail(
        "internal_error",
        t("Não consegui carregar a meta do mês — isto é uma falha de leitura, não a ausência de meta."),
        500,
        { requestId, details: { motivo: resultado.motivo } },
      );
    }
    return fail("internal_error", resultado.mensagem, 500, { requestId });
  }

  const semMeta = resultado.metas.length === 0;
  // O indicador no topo só existe quando as metas do mês são todas do mesmo
  // tipo; com quantidade e valor no mesmo mês, o campo sai `null` e a verdade
  // está em cada meta. (Antes da #4796 havia um valor só, fixo.)
  const indicadores = Array.from(
    new Set(resultado.metas.map((m) => String(m.indicador))),
  ) as string[];

  return ok(
    {
      window: { from: de, to: ate },
      periodo,
      indicador: indicadores.length === 1 ? indicadores[0] : null,
      indicadores,
      metas: resultado.metas,
      // Metas de vendedor agrupadas por setor («loja»), com a MESMA projeção do
      // painel. Aditivo: quem não usa o bloco continua lendo `metas` igual.
      lojas: resultado.lojas,
      // Duas parcelas SEPARADAS (nunca um total): o painel mostra as duas lado
      // a lado, e a org sem recorrência recebe zero nos dois sem nada mudar.
      valores_do_periodo: resultado.valores_do_periodo,
      motivo: semMeta ? "sem_meta" : null,
      explicacao: semMeta
        ? t(
            "A empresa ainda não definiu a meta deste mês. Quem administra pode cadastrá-la em Configurações › Meta de vendas — a partir daí esta tela mostra o quanto já foi feito e o quanto falta.",
          )
        : null,
    },
    { requestId },
  );
}
