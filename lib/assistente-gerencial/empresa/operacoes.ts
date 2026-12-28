import "server-only";
import { interna } from "./internas-schema";
import { prepararInterna, gravarInterna, conferirInterna, conferirOrigem } from "./internas";
import { slugDaEmpresa } from "@/lib/propostas/modelos/validar-modelo";
import {
  conferirModeloComercial,
  prepararModeloComercial,
  documento,
  estadosDoAlerta,
  lerAlerta,
  prepararAlerta,
} from "./alertas-e-modelos";
import { prepararPessoa, conferirPessoa } from "./pessoas";
import { normalizePersonName } from "@/lib/crm-b2b/normalize";
import { ajusteDaTela, lerAjuste, salvarAjuste, valorDoAjuste } from "./ajustes-de-tela";
import { marcaAtual, novaMarca, salvarMarca } from "./identidade";
import { prepararCadencia, salvarCadencia, conferirCadencia } from "./cadencia";
import { aplicarLote, conferirImportacao, previaDoLote } from "./lotes";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { criarVendaSchema } from "@/lib/vendas/registradas";
import { servicoCreateSchema } from "@/lib/schemas/servicos";
import { detalheDoItem } from "@/lib/catalogo/servicos-supabase";
import { MOEDA_PADRAO } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { assinarPlano } from "../assinatura-do-plano";
import { Impedimento, mudou, termo, unico } from "../preparar-plano";
import { exigeAdministrador, temTelas } from "./acesso-operacoes";
import { contextoDaSessao, type Sessao } from "./acesso";
import { pedidoNativo, passoNativo, type PassoNativo, type TarefaNativa } from "./operacoes-schema";

function exigir(cond: unknown, msg = mudou): asserts cond {
  if (!cond) throw new Impedimento(msg);
}
const requisicao = (
  c: Sessao,
  rota: string,
  corpo?: object,
  id?: string,
  metodo = corpo ? "POST" : "GET",
) =>
  new NextRequest("http://localhost/api/v1/" + rota, {
    method: metodo,
    headers: {
      "X-Expected-Organization-Id": c.org,
      "content-type": "application/json",
      ...(id ? { "Idempotency-Key": id } : {}),
    },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
const normal = (s: string) => s.trim().normalize("NFC").toLowerCase();
const integrante = z.object({
  user_id: z.uuid(),
  full_name: z.string().nullable(),
  role: z.string(),
  accepted_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
});
async function membro(c: Sessao, nome: string, revogado = false) {
  const { GET } = await import("@/app/api/v1/team/route");
  const res = await GET(requisicao(c, "team"));
  exigir(res.ok, "Não consegui conferir a equipe.");
  const membros = z.array(integrante).parse((await res.json()).data);
  const x = unico(
    membros.filter((v) => v.accepted_at && v.full_name && normal(v.full_name) === normal(nome)),
    "Informe o nome completo de uma única pessoa da equipe.",
  );
  exigir(
    !!x.revoked_at === revogado,
    "Confira se o acesso dessa pessoa já está ativo ou revogado.",
  );
  exigir(
    x.user_id !== c.usuario && x.role !== "admin",
    "Para alterar sua própria permissão ou a de um administrador, acesse a tela de equipe.",
  );
  return x;
}
const servico = (q: Extract<TarefaNativa, { acao: "cadastrar_servico" }>) =>
  servicoCreateSchema.parse({
    nome: q.nome,
    codigo: q.codigo,
    preco_cents: q.valor_centavos,
    tipo: q.tipo,
    unidade: q.unidade,
    prazo_dias_uteis: q.prazo_dias_uteis,
    ia_oferece: false,
  });
const venda = (q: Extract<TarefaNativa, { acao: "registrar_venda" }>, id: string) => ({
  lead_id: id,
  data: q.dia,
  valor_cents: q.valor_centavos,
});
async function acesso(c: Sessao, q: TarefaNativa) {
  const ctx = await contextoDaSessao(c, exigeAdministrador(q.acao));
  exigir(
    temTelas(q.acao, ctx.telas),
    "A operação não está disponível para sua empresa ou para seu perfil.",
  );
  return (ctx.moeda?.trim() || MOEDA_PADRAO).toUpperCase();
}
async function lerBase(c: Sessao, q: TarefaNativa) {
  const moeda = await acesso(c, q);
  if (interna(q)) return prepararInterna(c, q, moeda);
  if (q.acao === "estado_alerta") return prepararAlerta(c, q);
  if (q.acao === "criar_modelo_proposta") return prepararModeloComercial(c, q);
  if (q.acao === "cadastrar_pessoa") return prepararPessoa(c, q);
  if (ajusteDaTela(q)) {
    const a = await lerAjuste(c, q);
    exigir(a.valor_anterior !== valorDoAjuste(q), "A configuração já tem o valor solicitado.");
    return a;
  }
  if (q.acao === "criar_cadencia") return prepararCadencia(c, q);
  if (q.acao === "ajustar_marca") {
    exigir(
      q.valor === null || q.campo === "app_name" || /^#[0-9a-fA-F]{6}$/.test(q.valor),
      "Informe a cor com seis dígitos após #.",
    );
    const { atual, base } = await marcaAtual(c);
    exigir(novaMarca(atual, q)[q.campo] !== atual[q.campo], "A marca já usa esse valor.");
    return { alvo: c.org, base, anterior: null, valor_anterior: atual[q.campo] };
  }
  if (q.acao === "acesso_da_equipe") {
    const x = await membro(c, q.pessoa, q.operacao === "reativar");
    return { alvo: x.user_id, anterior: x.role, base: hashDoCorpo(x) };
  }
  if (q.acao === "importar_empresas" || q.acao === "desfazer_importacao") return previaDoLote(c, q);
  const db = await createClient();
  if (q.acao === "alterar_papel") {
    const x = await membro(c, q.pessoa);
    exigir(x.role !== q.papel, "A pessoa já tem esse papel.");
    return { alvo: x.user_id, anterior: x.role, base: hashDoCorpo(x) };
  }
  if (q.acao === "criar_etapa") {
    const { data } = await db
      .from("crm_pipelines")
      .select("id,name")
      .eq("organization_id", c.org)
      .eq("is_archived", false)
      .ilike("name", termo(q.funil))
      .limit(2)
      .throwOnError();
    const f = unico(data, "Qual o nome exato de um único funil ativo?");
    const etapas = await db
      .from("crm_stages")
      .select("id")
      .eq("organization_id", c.org)
      .eq("pipeline_id", f.id)
      .eq("is_archived", false)
      .ilike("name", termo(q.nome))
      .limit(1)
      .throwOnError();
    exigir(!etapas.data.length, "Essa etapa já existe nesse funil.");
    return { alvo: f.id, anterior: null, base: hashDoCorpo(f) };
  }
  if (q.acao === "cadastrar_servico") {
    exigir(moeda === q.moeda, "Confira a moeda da empresa.");
    servico(q);
    for (const [campo, valor] of [
      ["nome", q.nome],
      ["codigo", q.codigo],
    ] as const) {
      const { data } = await db
        .from("catalog_products")
        .select("id")
        .eq("organization_id", c.org)
        .ilike(campo, termo(valor))
        .limit(1)
        .throwOnError();
      exigir(!data.length, "Já existe um item com esse código ou nome.");
    }
    return { alvo: c.org, anterior: null, base: hashDoCorpo(q) };
  }
  const { data } = await db
    .from("crm_leads")
    .select(
      "id,title,updated_at,currency,contact_id,contato:contacts!contact_id(is_personal,is_anonymized)",
    )
    .eq("organization_id", c.org)
    .ilike("title", termo(q.negocio))
    .limit(2)
    .throwOnError();
  const n = unico(data, "Informe o título exato de um único negócio da empresa.");
  exigir(
    !n.contact_id ||
      z
        .object({ is_personal: z.literal(false), is_anonymized: z.literal(false) })
        .safeParse(n.contato).success,
    "Confira o vínculo do negócio na tela de vendas.",
  );
  exigir(
    (n.currency?.trim() || moeda).toUpperCase() === q.moeda,
    "O valor deve estar na moeda do negócio.",
  );
  criarVendaSchema().parse(venda(q, n.id));
  const existentes = await db
    .from("vendas_registradas")
    .select("id")
    .eq("organization_id", c.org)
    .eq("lead_id", n.id)
    .eq("data", q.dia)
    .eq("valor_cents", q.valor_centavos)
    .eq("currency", q.moeda)
    .limit(1)
    .throwOnError();
  exigir(
    !existentes.data.length,
    "Já existe uma venda com o mesmo valor e data nesse negócio. Confira o histórico antes de registrar outra.",
  );
  return { alvo: n.id, anterior: null, base: hashDoCorpo(n) };
}
export function conferirLote(itens: PassoNativo[]) {
  const chaves = new Set<string>();
  for (const p of itens) {
    const q = p.pedido;
    if (q.acao === "cadastrar_pessoa") {
      const chave = "pessoa:" + normalizePersonName(q.nome);
      exigir(!chaves.has(chave), "Confira se os nomes repetidos são da mesma pessoa.");
      chaves.add(chave);
      continue;
    }
    const nomes =
      q.acao === "criar_modelo_proposta"
        ? [slugDaEmpresa(q.nome)]
        : q.acao === "criar_etapa" ||
            q.acao === "criar_cadencia" ||
            q.acao === "roteiro_de_atendimento"
          ? [normal(q.nome)]
          : q.acao === "cadastrar_servico"
            ? ["codigo:" + normal(q.codigo), "nome:" + normal(q.nome)]
            : ["alvo"];
    for (const nome of nomes) {
      const chave = [q.acao, p.alvo, nome].join(":");
      exigir(
        !chaves.has(chave),
        "Há operações repetidas ou dependentes sobre o mesmo registro. Revise os itens.",
      );
      chaves.add(chave);
    }
  }
}
export async function proporOperacoes(
  c: Sessao,
  entrada: z.infer<typeof pedidoNativo>,
  texto = "",
  ultimoPedido = texto,
) {
  const itens: PassoNativo[] = [];
  for (const pedido of pedidoNativo.parse(entrada).operacoes) {
    if (interna(pedido))
      conferirOrigem(
        pedido,
        ["entrar_na_espera", "unir_fichas", "registrar_recusa_de_ofertas"].includes(pedido.acao)
          ? ultimoPedido
          : texto,
        entrada.operacoes.length,
      );
    if (pedido.acao === "importar_empresas" || pedido.acao === "desfazer_importacao") {
      exigir(
        entrada.operacoes.length === 1 && texto.includes(pedido.lote),
        "Para revisar a importação separadamente, informe um nome de lote único.",
      );
      if (pedido.acao === "importar_empresas") {
        const dadosDoPedido = texto.toUpperCase().replace(/[.\/\-]/g, "");
        exigir(
          pedido.empresas.every(
            (x) => dadosDoPedido.includes(x.cnpj) && normal(texto).includes(normal(x.nome)),
          ),
          "Informe o nome e o CNPJ de cada empresa.",
        );
      }
    }
    if (pedido.acao === "acesso_da_equipe" || pedido.acao === "ajustar_marca") {
      exigir(
        entrada.operacoes.length === 1,
        "Revise a alteração de acesso ou marca separadamente.",
      );
      if (pedido.acao === "acesso_da_equipe")
        exigir(
          normal(texto).includes(normal(pedido.pessoa)),
          "Indique o nome completo do membro da equipe.",
        );
      if (pedido.acao === "ajustar_marca" && pedido.valor !== null)
        exigir(
          normal(texto).includes(normal(pedido.valor)),
          "Informe o nome ou código de cor que deseja usar.",
        );
    }
    if (pedido.acao === "cadastrar_pessoa")
      exigir(
        [pedido.nome, pedido.empresa].every((v) => normal(texto).includes(normal(v))),
        "Informe o nome da pessoa e da empresa.",
      );
    if (pedido.acao === "estado_alerta")
      exigir(normal(texto).includes(normal(pedido.titulo)), "Informe o título do alerta.");
    if (pedido.acao === "criar_modelo_proposta")
      exigir(normal(texto).includes(normal(pedido.nome)), "Indique o nome do modelo.");
    const dados = await lerBase(c, pedido);
    itens.push(
      passoNativo.parse({
        tipo: "operacao_empresa",
        pedido,
        id: randomUUID(),
        instante: new Date().toISOString(),
        ...dados,
      }),
    );
  }
  conferirLote(itens);
  return assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    publico: null,
    passos: itens,
    conferidos: [],
    vence: new Date(Date.now() + 900000).toISOString(),
  });
}
export async function revisarOperacao(c: Sessao, p: PassoNativo) {
  const base = await lerBase(c, p.pedido);
  exigir(base.alvo === p.alvo && base.base === p.base && base.anterior === p.anterior);
}
export async function gravarOperacao(c: Sessao, p: PassoNativo, antes: () => Promise<void>) {
  await revisarOperacao(c, p);
  exigir(!(await requireSupportWrite()), "A sessão de suporte não permite escrita.");
  const q = p.pedido;
  await antes();
  if (interna(q)) return gravarInterna(c, q, p);
  if (q.acao === "estado_alerta") {
    const { PATCH } = await import("@/app/api/v1/ai/inbox/[id]/route");
    const resposta = await PATCH(
      requisicao(c, "ai/inbox/" + p.alvo, { status: estadosDoAlerta[q.operacao] }, p.id, "PATCH"),
      { params: Promise.resolve({ id: p.alvo }) },
    );
    exigir(resposta.ok, "Confira a situação do alerta na central.");
    return p.alvo;
  }
  if (q.acao === "criar_modelo_proposta") {
    const { POST } = await import("@/app/api/v1/settings/proposal-templates/route");
    const resposta = await POST(requisicao(c, "settings/proposal-templates", documento(q), p.id));
    exigir(resposta.ok, "Não foi possível salvar o modelo. Confira as seções e o nome.");
    const salvo = await conferirModeloComercial(c, q);
    exigir((await resposta.json()).data?.slug === salvo.slug);
    return salvo.id;
  }
  if (ajusteDaTela(q)) return salvarAjuste(c, q, p.base);
  if (q.acao === "importar_empresas" || q.acao === "desfazer_importacao")
    return aplicarLote(c, q, p.alvo, p.quantidade);
  if (q.acao === "ajustar_marca") return salvarMarca(c, q, p.base);
  if (q.acao === "criar_cadencia") return salvarCadencia(c, q, p.id);
  if (q.acao === "acesso_da_equipe") {
    const revogar = q.operacao === "revogar";
    const { POST } = revogar
      ? await import("@/app/api/v1/team/[user_id]/revoke/route")
      : await import("@/app/api/v1/team/[user_id]/reactivate/route");
    const resposta = await POST(
      requisicao(c, "team/" + p.alvo + (revogar ? "/revoke" : "/reactivate"), {}, p.id),
      { params: Promise.resolve({ user_id: p.alvo }) },
    );
    exigir(resposta.ok, "Confira o acesso e o limite de vagas na tela da equipe.");
    return p.alvo;
  }
  let res: Response;
  if (q.acao === "cadastrar_pessoa") {
    const { POST } = await import("@/app/api/v1/people/route");
    res = await POST(
      requisicao(
        c,
        "people",
        {
          full_name: q.nome,
          company_id: p.alvo,
          job_title: q.cargo,
          department: q.departamento,
          is_decision_maker: q.decide,
          is_primary: false,
        },
        p.id,
      ),
    );
  } else if (q.acao === "criar_etapa") {
    const { POST } = await import("@/app/api/v1/pipelines/[id]/stages/route");
    res = await POST(
      requisicao(
        c,
        "pipelines/" + p.alvo + "/stages",
        { name: q.nome, expected_duration_hours: q.horas },
        p.id,
      ),
      { params: Promise.resolve({ id: p.alvo }) },
    );
  } else if (q.acao === "alterar_papel") {
    const { PATCH } = await import("@/app/api/v1/team/[user_id]/role/route");
    res = await PATCH(requisicao(c, "team/" + p.alvo + "/role", { role: q.papel }, p.id, "PATCH"), {
      params: Promise.resolve({ user_id: p.alvo }),
    });
  } else if (q.acao === "registrar_venda") {
    const { POST } = await import("@/app/api/v1/vendas/route");
    res = await POST(requisicao(c, "vendas", venda(q, p.alvo), p.id));
  } else {
    const { POST } = await import("@/app/api/v1/servicos/route");
    res = await POST(requisicao(c, "servicos", servico(q), p.id));
  }
  exigir(res.ok, "O CRM não confirmou a operação. Confira o registro antes de tentar de novo.");
  if (q.acao === "alterar_papel") return p.alvo;
  if (q.acao === "criar_etapa") return (await etapaSalva(c, p.alvo, q)).id;
  return z.uuid().parse((await res.json()).data?.id);
}
async function etapaSalva(
  c: Sessao,
  funil: string,
  q: Extract<TarefaNativa, { acao: "criar_etapa" }>,
) {
  const db = await createClient();
  const { data } = await db
    .from("crm_stages")
    .select("id,name,expected_duration_hours,is_won,is_lost")
    .eq("organization_id", c.org)
    .eq("pipeline_id", funil)
    .eq("name", q.nome)
    .eq("is_archived", false)
    .limit(2)
    .throwOnError();
  const e = unico(data, mudou);
  exigir(!e.is_won && !e.is_lost && e.expected_duration_hours === q.horas);
  return e;
}
export async function conferirOperacao(c: Sessao, p: PassoNativo, id: string) {
  const q = p.pedido;
  await acesso(c, q);
  const db = await createClient();
  let dados: unknown;
  if (interna(q)) dados = await conferirInterna(c, q, p, id);
  else if (q.acao === "estado_alerta") {
    const atual = await lerAlerta(c, q);
    exigir(atual.id === p.alvo && id === p.alvo && atual.status === estadosDoAlerta[q.operacao]);
    dados = atual;
  } else if (q.acao === "criar_modelo_proposta") dados = await conferirModeloComercial(c, q, id);
  else if (q.acao === "cadastrar_pessoa") dados = await conferirPessoa(c, q, id, p.alvo);
  else if (ajusteDaTela(q)) {
    const a = await lerAjuste(c, q);
    exigir(a.alvo === id && id === p.alvo && a.valor_anterior === valorDoAjuste(q));
    dados = a;
  } else if (q.acao === "ajustar_marca") {
    const { atual, base } = await marcaAtual(c);
    exigir(id === c.org && atual[q.campo] === novaMarca(atual, q)[q.campo]);
    dados = base;
  } else if (q.acao === "criar_cadencia") dados = await conferirCadencia(c, q, p.id, id);
  else if (q.acao === "acesso_da_equipe") {
    const x = await membro(c, q.pessoa, q.operacao === "revogar");
    exigir(x.user_id === p.alvo && id === p.alvo && x.role === p.anterior);
    dados = x;
  } else if (q.acao === "importar_empresas" || q.acao === "desfazer_importacao") {
    dados = await conferirImportacao(c, q, id, p.quantidade);
  } else if (q.acao === "alterar_papel") {
    const x = await membro(c, q.pessoa);
    exigir(id === p.alvo && x.user_id === id && x.role === q.papel);
    dados = x;
  } else if (q.acao === "criar_etapa") {
    const etapa = await etapaSalva(c, p.alvo, q);
    exigir(etapa.id === id);
    dados = etapa;
  } else if (q.acao === "registrar_venda") {
    const { data: x } = await db
      .from("vendas_registradas")
      .select("lead_id,valor_cents,currency,data,created_by")
      .eq("organization_id", c.org)
      .eq("id", id)
      .maybeSingle()
      .throwOnError();
    exigir(
      x &&
        x.lead_id === p.alvo &&
        x.valor_cents === q.valor_centavos &&
        x.currency === q.moeda &&
        x.data === q.dia &&
        x.created_by === c.usuario,
    );
    dados = x;
  } else {
    const { data: x } = await db
      .from("catalog_products")
      .select("codigo,nome,preco_cents,moeda")
      .eq("organization_id", c.org)
      .eq("id", id)
      .maybeSingle()
      .throwOnError();
    const detalhe = await detalheDoItem(db, c.org, id);
    exigir(
      x &&
        x.nome === q.nome &&
        x.codigo === q.codigo &&
        x.preco_cents === q.valor_centavos &&
        x.moeda === q.moeda &&
        detalhe &&
        detalhe.tipo === q.tipo &&
        detalhe.unidade === q.unidade &&
        detalhe.prazo_dias_uteis === q.prazo_dias_uteis &&
        !detalhe.ia_oferece,
    );
    dados = { x, revisao: detalhe.revision };
  }
  return { id, versao: p.instante, estado: hashDoCorpo(dados) };
}
