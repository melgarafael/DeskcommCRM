/**
 * GET /api/v1/metrics/contatos-novos — quantos contatos CHEGARAM no período e
 * de qual anúncio de primeiro toque vieram (#5627).
 *
 * É a pergunta do fim do dia de quem anuncia no Meta com destino ao WhatsApp:
 * "quantas pessoas chegaram hoje, e de qual anúncio". A tela de Desempenho já
 * escolhe o período (dia de início e de fim, até 90 dias); este cartão usa a
 * MESMA janela dos outros painéis.
 *
 * ## A entrada é `contacts.created_at`
 *
 * O contato é novo quando a FICHA nasceu na janela — não quando o clique foi
 * carimbado (`ad_captured_at`). Cadastro antigo que clica num anúncio novo não
 * é entrada nova; contá-lo inflaria o dia com quem já estava na base. O papel
 * do `source_metadata` aqui é só dizer DE QUAL anúncio veio o primeiro toque,
 * com o mesmo leitor da inbox (`lib/metrics/contatos-novos.ts`).
 *
 * ## RLS e organização como as irmãs
 *
 * O client é o de SESSÃO: a policy de `contacts` recorta a organização (e o
 * que cada papel enxerga). A organização vem de `authz.organizationId`, nunca
 * da query. Cadastro absorvido por outro (`is_merged_into`) fica de fora, a
 * mesma régua da lista de contatos — senão a mesma pessoa contaria duas vezes.
 * Leitura pura ⇒ sem audit e sem service role.
 *
 * ## Total que fecha ou recusa
 *
 * O PostgREST corta toda resposta em `max_rows` (1000) sem erro; a leitura é
 * PAGINADA e o `count` exato é quem diz quando acabou. Se o período tiver mais
 * contatos do que o teto de leitura, a rota recusa COM O MOTIVO em vez de
 * devolver um total cortado com cara de total: um relatório de entrada que
 * perde gente no caminho é pior do que um relatório que não sai.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { contarContatosNovos, type ContatoNovoBruto } from "@/lib/metrics/contatos-novos";
import { DIAS_PADRAO_DA_JANELA, vereditoDaJanela } from "@/lib/metrics/janela-da-rota";
import { MAXIMO_DE_DIAS, MS_POR_DIA } from "@/lib/metrics/periodo-do-desempenho";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

export const dynamic = "force-dynamic";

/** O PostgREST corta em 1000 sem avisar; a página é o tamanho dele. */
const TAMANHO_DA_PAGINA = 1000;
/**
 * Teto da leitura: 50 páginas. Acima disso a rota RECUSA (422) em vez de
 * devolver um total cortado — a soma das linhas deixaria de fechar com o
 * período, que é a promessa do cartão.
 */
const LIMITE_DE_CONTATOS = 50 * TAMANHO_DA_PAGINA;

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  // Piso `agent`: a RLS é quem separa o que cada papel lê. Pelo token o client
  // é o de serviço e a leitura é a organização inteira, então exige `manager`,
  // a mesma régua da rota por canal.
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
  const from = parsed.data.from
    ? new Date(parsed.data.from)
    : new Date(to.getTime() - DIAS_PADRAO_DA_JANELA * MS_POR_DIA);

  // A exceção do 90º dia civil (recuo do relógio) precisa do fuso da
  // organização; as janelas dentro do teto não pagam a consulta.
  let veredito = vereditoDaJanela(from, to, null);
  if (!veredito.ok && veredito.motivo === "limite" && veredito.dias === MAXIMO_DE_DIAS + 1) {
    const { data: org, error } = await authz.supabase
      .from("organizations")
      .select("timezone")
      .eq("id", authz.organizationId)
      .maybeSingle();
    if (error) return fail("internal_error", error.message, 500, { requestId });
    veredito = vereditoDaJanela(from, to, fusoUtilizavel(org?.timezone));
  }

  if (!veredito.ok) {
    if (veredito.motivo === "ordem") {
      return fail(
        "validation_failed",
        t("Janela inválida: 'from' deve ser anterior a 'to'."),
        422,
        {
          requestId,
        },
      );
    }
    return fail(
      "validation_failed",
      t("Janela de {dias} dias: o relatório de contatos novos cobre no máximo {maximo} dias.")
        .replace("{dias}", String(veredito.dias))
        .replace("{maximo}", String(MAXIMO_DE_DIAS)),
      422,
      { requestId },
    );
  }

  const { from: de, to: ate } = veredito.janela;
  const contatos: ContatoNovoBruto[] = [];
  let totalNoPeriodo: number | null = null;
  let acabou = false;

  // Ordem ASCENDENTE por `created_at` + `id`: estável para paginar. O fim é
  // provado pelo `count` exato — nunca por página curta (`max_rows` menor que
  // a página faria uma página curta parecer o fim).
  for (let pagina = 0; pagina < LIMITE_DE_CONTATOS / TAMANHO_DA_PAGINA && !acabou; pagina++) {
    const inicio = contatos.length;
    const { data, error, count } = await authz.supabase
      .from("contacts")
      .select("created_at, source_metadata", pagina === 0 ? { count: "exact" } : undefined)
      .eq("organization_id", authz.organizationId)
      .is("is_merged_into", null)
      .gte("created_at", de)
      .lt("created_at", ate)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(inicio, inicio + TAMANHO_DA_PAGINA - 1);
    if (error) return fail("internal_error", error.message, 500, { requestId });

    if (pagina === 0) {
      totalNoPeriodo = typeof count === "number" ? count : null;
      if (totalNoPeriodo !== null && totalNoPeriodo > LIMITE_DE_CONTATOS) {
        return fail(
          "validation_failed",
          t(
            "O período tem {total} contatos novos; este relatório lê no máximo {limite} contatos. Escolha um período menor.",
          )
            .replace("{total}", String(totalNoPeriodo))
            .replace("{limite}", String(LIMITE_DE_CONTATOS)),
          422,
          { requestId },
        );
      }
    }

    const lote = (data ?? []) as ContatoNovoBruto[];
    contatos.push(...lote);
    acabou = lote.length === 0 || (totalNoPeriodo !== null && contatos.length >= totalNoPeriodo);
  }

  // Sem `count` (ou página cheia até o teto) não há como provar que o período
  // inteiro foi lido: recusar é melhor do que devolver um total que mente.
  if (!acabou) {
    return fail(
      "validation_failed",
      t(
        "O período tem mais contatos novos do que este relatório consegue medir; leia no máximo {limite} contatos. Escolha um período menor.",
      ).replace("{limite}", String(LIMITE_DE_CONTATOS)),
      422,
      { requestId },
    );
  }

  return ok(
    {
      window: veredito.janela,
      ...contarContatosNovos(contatos),
    },
    { requestId },
  );
}
