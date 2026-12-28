import "server-only";
import { conferirModelo, colunasDoDocumento } from "./modelo-da-proposta";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { normalizeCnpj } from "@/lib/crm-b2b/normalize";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { FILTRO_VAZIO } from "@/lib/campanhas/audiencia";
import { lerModoDoCanal } from "@/lib/campanhas/conteudo-do-canal";
import { POST as previaNativa } from "@/app/api/v1/campaigns/preview/route";
import { localizarNegocio } from "./rotina-do-negocio";
import { passoCadastro, type Cadastro, type PassoCadastro } from "./cadastro-comercial-schema";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";

const recursos = {
  empresa: "companies",
  produto: "catalog_products",
  proposta: "crm_proposals",
  campanha: "campaigns",
} as const;
function requisicao(rota: string, corpo: unknown) {
  return new NextRequest(new URL("/api/v1/" + rota, "http://localhost"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
}
function filtro(q: Extract<Cadastro, { tipo: "campanha" }>) {
  return { ...FILTRO_VAZIO, com_todas_tags: q.incluir_etiquetas, sem_tags: q.excluir_etiquetas };
}
async function lerCondicoes(
  c: ContextoPlano,
  q: Cadastro,
  pendentes: readonly PassoCadastro[] = [],
  doCatalogo = false,
  modelo?: PassoCadastro["modelo"],
) {
  let destinatario: PassoCadastro["destinatario"];
  const produtos: (string | null)[] = [];
  await acesso(c, recursos[q.tipo]);
  let vinculo: string | null = null,
    moeda: string | null = null,
    publico: PassoCadastro["publico"] = null;
  if (q.tipo === "empresa") {
    const cnpj = q.cnpj && normalizeCnpj(q.cnpj);
    if (q.cnpj && !cnpj) throw new Impedimento("Confira o CNPJ informado.");
    const busca = c.db.from("companies").select("id").eq("organization_id", c.org);
    const { data } = await (
      cnpj ? busca.eq("normalized_cnpj", cnpj) : busca.ilike("trade_name", termo(q.nome))
    )
      .limit(1)
      .throwOnError();
    if (data.length) throw new Impedimento("Essa empresa já tem cadastro.");
  } else if (q.tipo === "produto") {
    moeda = await moedaDaOrganizacao(c.db, c.org);
    const { data } = await c.db
      .from("catalog_products")
      .select("id")
      .eq("organization_id", c.org)
      .eq("codigo", q.codigo)
      .limit(1)
      .throwOnError();
    if (data.length) throw new Impedimento("O código já pertence a um produto.");
  } else if (q.tipo === "proposta") {
    moeda = await moedaDaOrganizacao(c.db, c.org);
    if (q.itens.some((it) => it.codigo_produto)) await acesso(c, "catalog_products");
    for (const item of q.itens) {
      if (!item.codigo_produto) {
        produtos.push(null);
        continue;
      }
      const novo = pendentes.find(
        (p) => p.cadastro.tipo === "produto" && p.cadastro.codigo === item.codigo_produto,
      );
      if (novo?.cadastro.tipo === "produto") {
        if (
          doCatalogo ||
          novo.cadastro.preco_cents !== item.preco_unitario_cents ||
          novo.moeda !== moeda
        )
          throw new Impedimento(mudou);
        produtos.push(novo.id);
        continue;
      }
      const { data } = await c.db
        .from("catalog_products")
        .select("id,nome,preco_cents,moeda,controla_estoque,quantidade")
        .eq("organization_id", c.org)
        .eq("codigo", item.codigo_produto)
        .eq("ativo", true)
        .maybeSingle()
        .throwOnError();
      if (!data || data.preco_cents !== item.preco_unitario_cents || data.moeda !== moeda)
        throw new Impedimento(
          "Confira o código e o preço do produto antes de preparar a proposta.",
        );
      if (doCatalogo && data.nome !== item.descricao) throw new Impedimento(mudou);
      if (doCatalogo && data.controla_estoque && data.quantidade < item.quantidade)
        throw new Impedimento(
          "O estoque não cobre a quantidade pedida. Confira os itens da proposta.",
        );
      produtos.push(data.id);
    }
    const negocio = await localizarNegocio(
      c,
      { negocio: q.negocio, pessoa: q.pessoa ?? null, regra: null },
      true,
    );
    vinculo = negocio.id;
    destinatario = { id: negocio.contact_id, nome: negocio.pessoa };
    const { data: existente } = await c.db
      .from("crm_proposals")
      .select("id")
      .eq("organization_id", c.org)
      .eq("lead_id", vinculo)
      .eq("status", "rascunho")
      .limit(1)
      .throwOnError();
    if (existente.length) throw new Impedimento("O negócio já tem uma proposta em rascunho.");
    if (q.itens.reduce((s, it) => s + it.quantidade * it.preco_unitario_cents, 0) > 2147483647)
      throw new Impedimento("Confira os valores da proposta.");
  } else {
    if (q.canal === "whatsapp") {
      if (!q.conexao || q.assunto)
        throw new Impedimento("Confira a conexão e o conteúdo da campanha.");
      await acesso(c, "channel_sessions");
      const { data } = await c.db
        .from("channel_sessions")
        .select("id")
        .eq("organization_id", c.org)
        .ilike("display_name", termo(q.conexao))
        .limit(2)
        .throwOnError();
      vinculo = unico(data, "Identifique uma única conexão para a campanha.").id;
      const modo = await lerModoDoCanal(c.db, c.org, vinculo);
      if (!modo.existe || modo.modo !== "text")
        throw new Impedimento("Confira o modelo de mensagem na tela da campanha.");
    } else if (q.conexao || !q.assunto)
      throw new Impedimento("Confira o assunto da campanha de e-mail.");
    if (q.canal === "email" && !(await moduloLigado(c.db, "campanha_por_email")))
      throw new Impedimento("A campanha por e-mail está desligada nesta instalação.");
    if (q.base_legal === "legitimate_interest" && !q.referencia_lia)
      throw new Impedimento("Informe a referência da avaliação de legítimo interesse.");
    const previa = await previaNativa(
      requisicao("campaigns/preview", {
        audience_filter: filtro(q),
        message_body: q.mensagem,
        canal: q.canal,
      }),
    );
    if (!previa.ok) throw new Impedimento("Não foi possível conferir o público da campanha.");
    publico = passoCadastro.shape.publico
      .unwrap()
      .strip()
      .parse((await previa.json()).data);
  }
  const confirmado =
    q.tipo === "proposta" && q.documento ? await conferirModelo(c, q.documento, modelo) : undefined;
  return {
    vinculo,
    moeda,
    publico,
    produtos,
    ...(destinatario && { destinatario }),
    ...(confirmado && { modelo: confirmado }),
  };
}
export async function prepararCadastro(
  c: ContextoPlano,
  cadastro: Cadastro,
  pendentes: readonly PassoCadastro[] = [],
  doCatalogo = false,
  modelo?: PassoCadastro["modelo"],
): Promise<PassoCadastro> {
  return {
    tipo: "cadastro_comercial",
    id: randomUUID(),
    cadastro,
    ...(doCatalogo && { do_catalogo: true as const }),
    ...(await lerCondicoes(c, cadastro, pendentes, doCatalogo, modelo)),
  };
}
export async function revisarCadastro(
  c: ContextoPlano,
  p: PassoCadastro,
  pendentes: readonly PassoCadastro[] = [],
) {
  const atual = await lerCondicoes(c, p.cadastro, pendentes, p.do_catalogo, p.modelo);
  if (
    hashDoCorpo(atual) !==
    hashDoCorpo({
      vinculo: p.vinculo,
      moeda: p.moeda,
      publico: p.publico,
      produtos: p.produtos,
      ...(p.destinatario && { destinatario: p.destinatario }),
      ...(p.modelo && { modelo: p.modelo }),
    })
  )
    throw new Impedimento(mudou);
}
export async function gravarCadastro(
  c: ContextoPlano,
  p: PassoCadastro,
  antes: () => Promise<void>,
) {
  await revisarCadastro(c, p);
  const criacao = {
    params: Promise.resolve({}),
    revisao: {
      id: p.id,
      empresa: c.org,
      usuario: c.usuario,
      moeda: p.moeda,
      contato: p.destinatario?.id,
      documento: colunasDoDocumento(p),
      precos:
        p.cadastro.tipo === "proposta" ? p.cadastro.itens.map((it) => it.preco_unitario_cents) : [],
    },
  };
  const q = p.cadastro;
  await antes();
  let res: Response;
  switch (q.tipo) {
    case "empresa": {
      const { POST } = await import("@/app/api/v1/companies/route");
      res = await POST(
        requisicao("companies", { trade_name: q.nome, cnpj: q.cnpj, enrich: false }),
        criacao,
      );
      break;
    }
    case "produto": {
      const { POST } = await import("@/app/api/v1/products/route");
      res = await POST(
        requisicao("products", {
          codigo: q.codigo,
          nome: q.nome,
          preco_cents: q.preco_cents,
          controla_estoque: q.estoque !== null,
          quantidade: q.estoque ?? 0,
        }),
        criacao,
      );
      break;
    }
    case "proposta": {
      const { POST } = await import("@/app/api/v1/proposals/route");
      res = await POST(
        requisicao("proposals", {
          titulo: q.nome,
          lead_id: p.vinculo,
          valid_until: q.validade,
          condicoes: q.condicoes ?? "",
          itens: q.itens.map((i, position) => ({
            ...i,
            position,
            product_id: p.produtos[position],
          })),
        }),
        criacao,
      );
      break;
    }
    case "campanha": {
      const { POST } = await import("@/app/api/v1/campaigns/route");
      res = await POST(
        requisicao("campaigns", {
          name: q.nome,
          canal: q.canal,
          channel_session_id: p.vinculo ?? undefined,
          email_subject: q.assunto,
          message_body: q.mensagem,
          base_legal: q.base_legal,
          lia_ref: q.referencia_lia,
          audience_filter: filtro(q),
        }),
        criacao,
      );
      break;
    }
  }
  if (!res.ok)
    throw new Impedimento(
      res.status === 409
        ? mudou
        : "O CRM recusou a criação. Confira a configuração na tela de destino.",
    );
}
export async function conferirCadastro(c: ContextoPlano, p: PassoCadastro) {
  const q = p.cadastro;
  await acesso(c, recursos[q.tipo]);
  const porId = { organization_id: c.org, id: p.id };
  if (q.tipo === "produto") {
    const { data } = await c.db
      .from("catalog_products")
      .select("codigo,nome,moeda,preco_cents,controla_estoque,quantidade,ativo,updated_at")
      .match(porId)
      .maybeSingle()
      .throwOnError();
    if (
      data?.codigo !== q.codigo ||
      data.nome !== q.nome ||
      data.moeda !== p.moeda ||
      data.preco_cents !== q.preco_cents ||
      !data.ativo ||
      data.controla_estoque !== (q.estoque !== null) ||
      data.quantidade !== (q.estoque ?? 0)
    )
      throw new Impedimento(mudou);
    return { id: p.id, versao: data.updated_at };
  }
  if (q.tipo === "empresa") {
    const { data } = await c.db
      .from("companies")
      .select("trade_name,normalized_cnpj,created_by,updated_at")
      .match(porId)
      .maybeSingle()
      .throwOnError();
    if (
      data?.trade_name !== q.nome ||
      data.created_by !== c.usuario ||
      data.normalized_cnpj !== (q.cnpj ? normalizeCnpj(q.cnpj) : null)
    )
      throw new Impedimento(mudou);
    return { id: p.id, versao: data.updated_at };
  }
  if (q.tipo === "proposta") {
    if (!p.vinculo || !p.destinatario) throw new Impedimento(mudou);
    const negocio = await localizarNegocio(c, { id: p.vinculo });
    if (negocio.contact_id !== p.destinatario.id) throw new Impedimento(mudou);
    const { data } = await c.db
      .from("crm_proposals")
      .select(
        "titulo,lead_id,contact_id,status,valid_until,condicoes,moeda,total_cents,updated_at,template_slug,template_version,prazo_dias_uteis,pagamento,briefing_json",
      )
      .match(porId)
      .maybeSingle()
      .throwOnError();
    if (
      data?.titulo !== q.nome ||
      data.lead_id !== p.vinculo ||
      data.contact_id !== p.destinatario.id ||
      data.status !== "rascunho" ||
      data.valid_until !== q.validade ||
      data.moeda !== p.moeda ||
      data.condicoes !== (q.condicoes ?? "") ||
      data.total_cents !== q.itens.reduce((s, it) => s + it.quantidade * it.preco_unitario_cents, 0)
    )
      throw new Impedimento(mudou);
    if (q.documento) await conferirModelo(c, q.documento, p.modelo);
    const doc = colunasDoDocumento(p);
    if (
      doc &&
      (doc.template_slug !== data.template_slug ||
        doc.template_version !== data.template_version ||
        doc.prazo_dias_uteis !== data.prazo_dias_uteis ||
        doc.pagamento !== data.pagamento ||
        hashDoCorpo(doc.briefing_json) !== hashDoCorpo(data.briefing_json))
    )
      throw new Impedimento(mudou);
    const { data: itens } = await c.db
      .from("crm_proposal_items")
      .select("product_id,descricao,quantidade,preco_unitario_cents")
      .eq("organization_id", c.org)
      .eq("proposal_id", p.id)
      .order("position")
      .throwOnError();
    const esperados = q.itens.map((it, i) => ({
      product_id: p.produtos[i],
      descricao: it.descricao,
      quantidade: it.quantidade,
      preco_unitario_cents: it.preco_unitario_cents,
    }));
    if (hashDoCorpo(itens) !== hashDoCorpo(esperados)) throw new Impedimento(mudou);
    return { id: p.id, versao: data.updated_at };
  }
  const { data } = await c.db
    .from("campaigns")
    .select(
      "name,status,created_by,channel_session_id,message_body,email_subject,base_legal,lia_ref,audience_filter,created_at",
    )
    .match(porId)
    .maybeSingle()
    .throwOnError();
  if (
    data?.name !== q.nome ||
    data.status !== "draft" ||
    data.created_by !== c.usuario ||
    data.channel_session_id !== p.vinculo ||
    data.message_body !== q.mensagem ||
    data.email_subject !== q.assunto ||
    data.base_legal !== q.base_legal ||
    data.lia_ref !== q.referencia_lia ||
    hashDoCorpo(data.audience_filter) !== hashDoCorpo(filtro(q))
  )
    throw new Impedimento(mudou);
  return { id: p.id, versao: data.created_at };
}
