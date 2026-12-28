import "server-only";
import { z } from "zod";
import { ofertaDeQuartoSchema } from "@/lib/hotelaria/adaptadores/porta";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { modulosLigados } from "@/lib/instalacao/modulos";
import {
  crmHotelariaReservasDoHospede,
  crmHotelariaDisponibilidade,
} from "@/lib/mcp/tools/hotelaria";
import { crmGetHonorariosContrato, crmListHonorariosParcelas } from "@/lib/mcp/tools/honorarios";
import type { McpContext } from "@/lib/mcp/types";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import { localizarNegocio } from "./rotina-do-negocio";
import { contatoComercial } from "./venda-do-operador";
import { pedidosExternos, consultarFonte, type ReferenciasExternas } from "./fonte-do-operador";

const nome = z.string().trim().min(1).max(200);
const modulos = ["hotelaria", "honorarios", "banco_externo"] as const;
const telas = {
  hotelaria: "/app/hotelaria",
  honorarios: "/app/honorarios",
  banco_externo: "/app/integracao-dados",
};
export const consultaModulo = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.literal("situacao"), modulo: z.enum(modulos) }),
  z.strictObject({ acao: z.literal("reservas"), hospede: nome }),
  z.strictObject({
    acao: z.literal("quartos"),
    hotel: nome.nullable(),
    chegada: z.iso.date(),
    saida: z.iso.date(),
    adultos: z.int().min(1).max(20),
    criancas: z.int().min(0).max(20),
  }),
  z.strictObject({
    acao: z.enum(["contrato", "parcelas"]),
    negocio: nome,
    pessoa: nome.nullable(),
  }),
  ...pedidosExternos,
]);
type Pedido = z.infer<typeof consultaModulo>;
const moduloPorAcao = {
  reservas: "hotelaria",
  quartos: "hotelaria",
  contrato: "honorarios",
  parcelas: "honorarios",
  conexoes: "banco_externo",
  tabelas: "banco_externo",
  receitas: "banco_externo",
  ler_tabela: "banco_externo",
  usar_receita: "banco_externo",
} as const satisfies Record<Exclude<Pedido["acao"], "situacao">, keyof typeof telas>;
const recursoPorModulo = {
  hotelaria: "hotelaria_reservas",
  honorarios: "honorarios_contratos",
  banco_externo: "external_db_connections",
};
export const tituloDaConsulta = (p: Pedido) =>
  p.acao === "situacao"
    ? "Recursos opcionais"
    : {
        hotelaria: "Hotelaria",
        honorarios: "Honorários",
        banco_externo: "Integração de dados",
      }[moduloPorAcao[p.acao]];

const reservas = z.object({
  reservas: z.array(
    z.object({
      hotel: z.string(),
      status: z.string(),
      chegada: z.iso.date(),
      saida: z.iso.date(),
      quarto: z.string().nullable(),
      tipo_de_quarto: z.string().nullable(),
      adultos: z.number().nullable(),
      criancas: z.number().nullable(),
      valor_em_aberto_cents: z.number().nullable(),
      currency: z.string(),
    }),
  ),
});
const contrato = z.object({
  contrato: z
    .object({
      id: z.uuid(),
      modelo: z.string(),
      valor_fixo_cents: z.number().nullable(),
      percentual_exito: z.number().nullable(),
      repasse_advogado_pct: z.number().nullable(),
    })
    .nullable(),
});
const parcelas = z.object({
  parcelas: z.array(
    z.object({
      numero: z.number(),
      vencimento: z.iso.date(),
      valor_cents: z.number(),
      currency: z.string(),
      status: z.string(),
    }),
  ),
});
const disponibilidade = z.union([
  z.object({ hotel: z.string(), disponivel: z.boolean(), ofertas: z.array(ofertaDeQuartoSchema) }),
  z.object({
    motivo: z.literal("escolha_o_hotel"),
    hoteis: z.array(z.object({ nome: z.string() })),
  }),
  z.object({
    motivo: z.enum([
      "sem_hotel",
      "hotel_nao_encontrado",
      "sem_consulta_automatica",
      "consulta_falhou",
    ]),
  }),
]);

function destino(visiveis: string[], tela: string) {
  if (!visiveis.includes(tela))
    throw new Impedimento(
      "Esta tela não está disponível para seu perfil. Peça ao administrador da empresa para conferir seu acesso.",
    );
  return tela;
}

async function quartos(c: ContextoPlano, ctx: McpContext, p: Extract<Pedido, { acao: "quartos" }>) {
  if (p.saida <= p.chegada) throw new Impedimento("Informe uma saída posterior à chegada.");
  let propriedade_id: string | undefined;
  if (p.hotel) {
    const { data } = await ctx.supabase
      .from("hotelaria_propriedades")
      .select("id")
      .eq("organization_id", c.org)
      .eq("ativa", true)
      .ilike("nome", termo(p.hotel))
      .limit(2)
      .throwOnError();
    propriedade_id = unico(data, "Confirme o nome de um único hotel ativo.").id;
  }
  const { chegada, saida, adultos, criancas } = p;
  const r = disponibilidade.parse(
    await crmHotelariaDisponibilidade.handler(
      { propriedade_id, chegada, saida, adultos, criancas },
      ctx,
    ),
  );
  if ("ofertas" in r)
    return {
      ...r,
      ofertas: r.ofertas.slice(0, 20),
      parcial: r.ofertas.length > 20,
      chegada,
      saida,
      adultos,
      criancas,
    };
  if (r.motivo === "escolha_o_hotel")
    return { ...r, orientacao: "Pergunte em qual hotel consultar." };
  return {
    ...r,
    orientacao:
      r.motivo === "sem_consulta_automatica"
        ? "Este sistema não consulta vagas. Confirme com a recepção."
        : "Peça ao administrador da empresa para conferir a integração do hotel e repita a consulta. A disponibilidade é desconhecida.",
  };
}

export async function consultarModulo(
  c: ContextoPlano,
  p: Pedido,
  visiveis: string[],
  refs: ReferenciasExternas,
) {
  const modulo = p.acao === "situacao" ? p.modulo : moduloPorAcao[p.acao];
  const recurso = p.acao === "quartos" ? "hotelaria_propriedades" : recursoPorModulo[modulo];
  const auth = await acesso(c, p.acao === "situacao" ? "recursos_opcionais" : recurso);
  const db = createAdminClient();
  // A leitura da empresa já aplica o teto da instalação. Só o diagnóstico precisa separá-los.
  const ligado =
    modulo === "hotelaria"
      ? await hotelariaLigada(db, c.org)
      : (await modulosLigados(db, c.org)).includes(modulo) &&
        (modulo !== "honorarios" || (await moduloDaEmpresaLigado(db, c.org, modulo)));
  if (p.acao === "situacao") {
    const tela = destino(visiveis, "/app/settings/recursos");
    const instalado = ligado || (await modulosLigados(db)).includes(modulo);
    let acessivel = ligado && visiveis.includes(telas[modulo]);
    if (acessivel) {
      try {
        await acesso(c, recurso);
      } catch (erro) {
        if (!(erro instanceof Impedimento)) throw erro;
        acessivel = false;
      }
    }
    return {
      tela,
      modulo,
      instalado,
      ligado,
      acessivel,
      orientacao: !instalado
        ? "Instalação não confirmada. Peça ao administrador da instalação para conferir o módulo."
        : !ligado
          ? "Peça ao administrador da empresa para conferir a ativação e repita a consulta."
          : !acessivel
            ? "Peça ao administrador da empresa para conferir seu acesso."
            : "Tela disponível. Consulte os dados para verificar a integração.",
    };
  }
  if (!ligado)
    throw new Impedimento("Módulo indisponível. Confira a situação do módulo antes de repetir.");
  const tela = destino(visiveis, telas[modulo]);
  const ctx: McpContext = {
    organizationId: c.org,
    role: auth.org.role,
    actor: { type: "user", id: c.usuario, role: auth.org.role },
    requestId: c.requestId,
    supabase: db,
    apiTokenId: "assistente-gerencial",
  };
  if (p.acao === "quartos") return { tela, ...(await quartos(c, ctx, p)) };
  if (p.acao === "reservas") {
    destino(visiveis, "/app/contacts");
    const contact_id = await contatoComercial(c, p.hospede);
    const r = reservas.parse(await crmHotelariaReservasDoHospede.handler({ contact_id }, ctx));
    return { tela, ...r, limite: 10, possivelmente_parcial: r.reservas.length === 10 };
  }
  if ("negocio" in p) {
    destino(visiveis, "/app/kanban");
    destino(visiveis, "/app/contacts");
    if (p.acao === "parcelas") await acesso(c, "honorarios_parcelas");
    const caso = await localizarNegocio(c, { pessoa: p.pessoa, negocio: p.negocio, regra: null });
    const r = contrato.parse(await crmGetHonorariosContrato.handler({ lead_id: caso.id }, ctx));
    if (!r.contrato) return { tela, contrato: null };
    const { id, ...dados } = r.contrato;
    if (p.acao === "contrato") return { tela, contrato: dados };
    const lista = parcelas.parse(
      await crmListHonorariosParcelas.handler({ contrato_id: id }, ctx),
    ).parcelas;
    return {
      tela,
      parcelas: lista.slice(0, 40),
      parcial: lista.length > 40,
      total_de_parcelas: lista.length,
    };
  }
  return { tela, ...(await consultarFonte(c, ctx, p, refs)) };
}
