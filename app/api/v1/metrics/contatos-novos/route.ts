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
import {
  montarConversaoPorAnuncio,
  type ContatoDaCoorte,
  type NegocioDaCoorte,
} from "@/lib/metrics/conversao-por-anuncio";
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
/** Mesmo teto para os negócios lidos no período: corte calado mentiria a conversão. */
const LIMITE_DE_NEGOCIOS = 50 * TAMANHO_DA_PAGINA;

interface PaginaDeLeitura<T> {
  data: T[] | null;
  error: { message: string } | null;
  count: number | null;
}

/**
 * Lê por páginas até o `count` exato (ou página vazia) provar o fim; estourar
 * o teto ou não conseguir provar o fim vira 422 com o motivo, nunca total
 * cortado com cara de total.
 */
async function lerTudoComTeto<T>(
  lerPagina: (inicio: number, contar: boolean) => PromiseLike<PaginaDeLeitura<T>>,
  limite: number,
  mensagemDoTeto: (total: number, limite: number) => string,
  mensagemSemFim: (limite: number) => string,
  requestId: string,
): Promise<{ linhas: T[]; falha: Response | null }> {
  const linhas: T[] = [];
  let total: number | null = null;
  let acabou = false;

  for (let pagina = 0; pagina < limite / TAMANHO_DA_PAGINA && !acabou; pagina++) {
    const inicio = linhas.length;
    const { data, error, count } = await lerPagina(inicio, pagina === 0);
    if (error) {
      return { linhas, falha: fail("internal_error", error.message, 500, { requestId }) };
    }

    if (pagina === 0) {
      total = typeof count === "number" ? count : null;
      if (total !== null && total > limite) {
        return {
          linhas,
          falha: fail("validation_failed", mensagemDoTeto(total, limite), 422, { requestId }),
        };
      }
    }

    const lote = data ?? [];
    linhas.push(...lote);
    acabou = lote.length === 0 || (total !== null && linhas.length >= total);
  }

  if (!acabou) {
    return {
      linhas,
      falha: fail("validation_failed", mensagemSemFim(limite), 422, { requestId }),
    };
  }
  return { linhas, falha: null };
}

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
  // organização; a moeda dela é necessária sempre para não misturar moedas no
  // valor fechado. As janelas dentro do teto pagam uma consulta só.
  let veredito = vereditoDaJanela(from, to, null);
  let moedaDaOrganizacao: string | null = null;
  if (!veredito.ok && veredito.motivo === "limite" && veredito.dias === MAXIMO_DE_DIAS + 1) {
    const { data: org, error } = await authz.supabase
      .from("organizations")
      .select("timezone, currency")
      .eq("id", authz.organizationId)
      .maybeSingle();
    if (error) return fail("internal_error", error.message, 500, { requestId });
    moedaDaOrganizacao = typeof org?.currency === "string" ? org.currency : null;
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

  if (moedaDaOrganizacao === null) {
    const { data: org, error } = await authz.supabase
      .from("organizations")
      .select("currency")
      .eq("id", authz.organizationId)
      .maybeSingle();
    if (error) return fail("internal_error", error.message, 500, { requestId });
    moedaDaOrganizacao = typeof org?.currency === "string" ? org.currency : null;
  }

  const { from: de, to: ate } = veredito.janela;

  // Ordem ASCENDENTE por `created_at` + `id`: estável para paginar. O fim é
  // provado pelo `count` exato — nunca por página curta (`max_rows` menor que
  // a página faria uma página curta parecer o fim).
  const leituraDeContatos = await lerTudoComTeto<ContatoDaCoorte & ContatoNovoBruto>(
    (inicio, contar) =>
      authz.supabase
        .from("contacts")
        .select(
          "id, created_at, source_metadata, source",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", authz.organizationId)
        .is("is_merged_into", null)
        .gte("created_at", de)
        .lt("created_at", ate)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(inicio, inicio + TAMANHO_DA_PAGINA - 1),
    LIMITE_DE_CONTATOS,
    (total, limite) =>
      t(
        "O período tem {total} contatos novos; este relatório lê no máximo {limite} contatos. Escolha um período menor.",
      )
        .replace("{total}", String(total))
        .replace("{limite}", String(limite)),
    (limite) =>
      t(
        "O período tem mais contatos novos do que este relatório consegue medir; leia no máximo {limite} contatos. Escolha um período menor.",
      ).replace("{limite}", String(limite)),
    requestId,
  );
  if (leituraDeContatos.falha) return leituraDeContatos.falha;
  const contatos = leituraDeContatos.linhas;

  // Dois recortes trazem todo negócio que importa para a conversão da coorte:
  // os CRIADOS na janela (propostas) e os GANHOS FECHADOS na janela (vendas).
  // O mapa por id une os dois sem contar o mesmo negócio duas vezes.
  const negociosPorId = new Map<string, NegocioDaCoorte>();
  const juntarNegocios = (linhas: NegocioDaCoorte[]) => {
    for (const [indice, negocio] of linhas.entries()) {
      const chave =
        typeof negocio?.id === "string" && negocio.id.trim() !== ""
          ? negocio.id
          : `sem-id:${negocio?.contact_id ?? ""}:${negocio?.created_at ?? ""}:${indice}`;
      negociosPorId.set(chave, negocio);
    }
  };

  const leituraDePropostas = await lerTudoComTeto<NegocioDaCoorte>(
    (inicio, contar) =>
      authz.supabase
        .from("crm_leads")
        .select(
          "id, contact_id, status, value_cents, currency, created_at, closed_at, nao_comercial_em",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", authz.organizationId)
        .gte("created_at", de)
        .lt("created_at", ate)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(inicio, inicio + TAMANHO_DA_PAGINA - 1),
    LIMITE_DE_NEGOCIOS,
    (total, limite) =>
      t(
        "O período tem {total} negócios; este relatório lê no máximo {limite} negócios. Escolha um período menor.",
      )
        .replace("{total}", String(total))
        .replace("{limite}", String(limite)),
    (limite) =>
      t(
        "O período tem mais negócios do que este relatório consegue medir; leia no máximo {limite} negócios. Escolha um período menor.",
      ).replace("{limite}", String(limite)),
    requestId,
  );
  if (leituraDePropostas.falha) return leituraDePropostas.falha;
  juntarNegocios(leituraDePropostas.linhas);

  const leituraDeVendas = await lerTudoComTeto<NegocioDaCoorte>(
    (inicio, contar) =>
      authz.supabase
        .from("crm_leads")
        .select(
          "id, contact_id, status, value_cents, currency, created_at, closed_at, nao_comercial_em",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", authz.organizationId)
        .eq("status", "won")
        .gte("closed_at", de)
        .lt("closed_at", ate)
        .order("closed_at", { ascending: true })
        .order("id", { ascending: true })
        .range(inicio, inicio + TAMANHO_DA_PAGINA - 1),
    LIMITE_DE_NEGOCIOS,
    (total, limite) =>
      t(
        "O período tem {total} negócios; este relatório lê no máximo {limite} negócios. Escolha um período menor.",
      )
        .replace("{total}", String(total))
        .replace("{limite}", String(limite)),
    (limite) =>
      t(
        "O período tem mais negócios do que este relatório consegue medir; leia no máximo {limite} negócios. Escolha um período menor.",
      ).replace("{limite}", String(limite)),
    requestId,
  );
  if (leituraDeVendas.falha) return leituraDeVendas.falha;
  juntarNegocios(leituraDeVendas.linhas);

  const conversao = montarConversaoPorAnuncio({
    contatos,
    negocios: [...negociosPorId.values()],
    janela: { from: de, to: ate },
    moedaDaOrganizacao,
  });

  return ok(
    {
      window: veredito.janela,
      ...contarContatosNovos(contatos),
      conversao,
    },
    { requestId },
  );
}
