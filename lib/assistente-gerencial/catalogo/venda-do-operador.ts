import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cadastroComercial, documentoDaProposta, type Cadastro } from "./cadastro-comercial-schema";
import type { Referencia } from "../investigar";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import { localizarNegocio } from "./rotina-do-negocio";

const nome = z.string().trim().min(1).max(200);
export const consultaVenda = z.strictObject({
  consulta: z.discriminatedUnion("fonte", [
    z.strictObject({ fonte: z.literal("produto"), por: z.enum(["nome", "codigo"]), termo: nome }),
    z.strictObject({ fonte: z.literal("pedidos"), pessoa: nome, negocio: nome.nullable() }),
    z.strictObject({
      fonte: z.literal("documentos"),
      negocio: nome,
      pessoa: nome.nullable(),
      arquivo: z.string().trim().min(1).max(500).nullable(),
    }),
  ]),
});
type Produto = { id: string; codigo: string; nome: string; preco_cents: number; moeda: string };
export type ProdutosConsultados = Map<string, Produto>;

export const propostaDoCatalogo = z.strictObject({
  documento: documentoDaProposta,
  nome: nome.max(160),
  negocio: nome,
  pessoa: nome.nullable(),
  validade: z.iso.date(),
  condicoes: z.string().trim().max(2000).nullable(),
  itens: z
    .array(
      z.strictObject({ referencia: z.uuid(), quantidade: z.number().int().positive().max(10000) }),
    )
    .min(1)
    .max(15),
});

export function montarProposta(
  p: z.infer<typeof propostaDoCatalogo>,
  produtos?: ProdutosConsultados,
) {
  const ids = new Set<string>();
  const moedas = new Set<string>();
  const itens = p.itens.map(({ referencia, quantidade }) => {
    const produto = produtos?.get(referencia);
    if (!produto) throw new Impedimento("Consulte o produto de novo antes de preparar a proposta.");
    if (ids.has(produto.id))
      throw new Impedimento("Reúna a quantidade de cada produto em uma linha.");
    ids.add(produto.id);
    moedas.add(produto.moeda);
    return {
      codigo_produto: produto.codigo,
      descricao: produto.nome,
      quantidade,
      preco_unitario_cents: produto.preco_cents,
    };
  });
  const cadastro: Cadastro = cadastroComercial.parse({ ...p, tipo: "proposta", itens });
  return { cadastro, ids: [...ids], moedas };
}

export async function contatoComercial(c: ContextoPlano, pessoa: string) {
  await acesso(c, "contacts");
  const { data } = await c.db
    .from("contacts")
    .select("id,name")
    .eq("organization_id", c.org)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .is("is_merged_into", null)
    .ilike("name", termo(pessoa))
    .limit(2)
    .throwOnError();
  return unico(data, "Informe o nome exato do contato e, se houver homônimos, o título do negócio.")
    .id;
}

export async function consultarVenda(
  c: ContextoPlano,
  q: z.infer<typeof consultaVenda>["consulta"],
  telas: readonly string[],
  produtos: ProdutosConsultados,
  referencia: (r: Referencia) => void,
) {
  if (
    !telas.includes(q.fonte === "produto" ? "/app/products" : "/app/contacts") ||
    (q.fonte !== "produto" && q.negocio && !telas.includes("/app/kanban"))
  )
    throw new Impedimento("Sem permissão para esta operação.");

  if (q.fonte === "produto") {
    await acesso(c, "catalog_products");
    const busca = c.db
      .from("catalog_products")
      .select("id,codigo,nome,preco_cents,moeda,quantidade,controla_estoque")
      .eq("organization_id", c.org)
      .eq("ativo", true);
    const { data } = await (
      q.por === "codigo"
        ? busca.eq("codigo", q.termo)
        : busca.ilike("nome", "%" + termo(q.termo) + "%")
    )
      .order("nome")
      .order("codigo")
      .limit(21)
      .throwOnError();
    referencia({ nome: "Produtos", href: "/app/products" });
    return {
      ha_mais: data.length > 20,
      produtos: data
        .slice(0, 20)
        .map(({ id, codigo, nome, preco_cents, moeda, quantidade, controla_estoque }) => {
          const ref = randomUUID();
          produtos.set(ref, { id, codigo, nome, preco_cents, moeda });
          return {
            referencia: ref,
            codigo,
            nome,
            preco_cents,
            moeda,
            estoque: controla_estoque ? quantidade : null,
          };
        }),
    };
  }

  if (q.fonte === "pedidos") {
    const id = q.negocio
      ? (await localizarNegocio(c, { negocio: q.negocio, pessoa: q.pessoa, regra: null }))
          .contact_id
      : await contatoComercial(c, q.pessoa);
    const { data } = await c.db
      .from("orders")
      .select(
        "status,total_cents,currency,payment_method,fulfillment_status,ordered_at,is_anonymized",
      )
      .eq("organization_id", c.org)
      .eq("contact_id", id)
      .order("ordered_at", { ascending: false, nullsFirst: false })
      .limit(11)
      .throwOnError();
    referencia({ nome: q.pessoa, href: "/app/contacts/" + id });
    return {
      pessoa: q.pessoa,
      ha_mais: data.length > 10,
      pedidos: data.slice(0, 10).map((p) =>
        p.is_anonymized
          ? { anonimizado: true }
          : {
              status: p.status,
              total_cents: p.total_cents,
              moeda: p.currency,
              pagamento: p.payment_method,
              entrega: p.fulfillment_status,
              data: p.ordered_at,
            },
      ),
    };
  }

  const x = await localizarNegocio(c, { negocio: q.negocio, pessoa: q.pessoa, regra: null });
  const escopo = { organizationId: c.org, leadId: x.id, contatoDoTurno: x.contact_id };
  const { listarAnexosDoNegocio } = await import("@/lib/leads/anexos-do-negocio");
  const lista = await listarAnexosDoNegocio(c.db, escopo);
  if (!lista.ok) throw new Impedimento("Não consegui conferir os anexos desse negócio.");
  referencia({ nome: x.title, href: "/app/leads/" + x.id });
  if (q.arquivo === null)
    return {
      ha_mais: lista.anexos.length > 20,
      anexos: lista.anexos.slice(0, 20).map(({ nome, tipo, tamanho_bytes, criado_em, campo }) => ({
        nome,
        tipo,
        tamanho_bytes,
        criado_em,
        campo,
      })),
    };
  const doc = await lerDocumento(c, x, q.arquivo, lista.anexos);
  return {
    nome: doc.nome,
    texto_do_documento: doc.texto_do_documento,
    truncado: doc.truncado,
    motivo: doc.motivo,
  };
}
export async function lerDocumento(
  c: ContextoPlano,
  x: Awaited<ReturnType<typeof localizarNegocio>>,
  arquivo: string,
  anexos?: { id: string; nome: string }[],
) {
  const escopo = { organizationId: c.org, leadId: x.id, contatoDoTurno: x.contact_id };
  const { listarAnexosDoNegocio, lerAnexoDoNegocio } =
    await import("@/lib/leads/anexos-do-negocio");
  if (!anexos) {
    const lista = await listarAnexosDoNegocio(c.db, escopo);
    if (!lista.ok) throw new Impedimento("Não consegui conferir os anexos desse negócio.");
    anexos = lista.anexos;
  }
  const anexo = unico(
    anexos.filter((a) => a.nome === arquivo),
    "Escolha um arquivo com nome único nesse negócio.",
  );
  const leitura = await lerAnexoDoNegocio(
    c.db,
    { ...escopo, attachmentId: anexo.id },
    { assinar: async () => null },
  );
  if (!leitura.ok)
    throw new Impedimento("Não consegui ler esse anexo. Confira o arquivo no negócio.");
  const { nome, conteudo, truncado } = leitura.anexo;
  // O erro bruto do extrator pode conter caminhos privados do armazenamento.
  const motivo = conteudo === null ? "Não foi possível extrair texto desse arquivo." : null;
  return {
    nome,
    id: anexo.id,
    texto_do_documento: conteudo?.slice(0, 6000) ?? null,
    truncado: truncado || (conteudo?.length ?? 0) > 6000,
    motivo,
  };
}
