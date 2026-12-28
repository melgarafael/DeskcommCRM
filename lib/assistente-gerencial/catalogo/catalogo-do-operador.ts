import "server-only";
import { dependenciasVisiveis } from "./configuracao-de-ia-schema";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { catalogEntry, deModuloDesligado, deCapacidadeDesligada } from "@/lib/mcp/tools/catalog";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { createAdminClient } from "@/lib/supabase/admin";
import { Impedimento, type ContextoPlano } from "./preparar-plano";
import type { DadosDoPlano, Passo } from "./plano";

import { operacoes, preparacao, type Operacao } from "./operacoes-revisaveis";
export type { Operacao } from "./operacoes-revisaveis";

export async function catalogoDoOperador(c: Pick<ContextoPlano, "usuario" | "org" | "requestId">) {
  const auth = await requireRole("manager", { resource: "metrics", requestId: c.requestId });
  if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
  const db = createAdminClient();
  const [modulos, capacidades] = await Promise.all([
    modulosLigados(db, c.org),
    capacidadesDaOrganizacao(db, c.org),
  ]);
  const visiveis = new Set(
    destinosDaInterface(
      auth.org.interface_settings,
      false,
      auth.org.role,
      modulos,
      capacidades,
    ).map((d) => d.href),
  );
  return operacoes
    .filter(
      (o) =>
        ((o.tela !== "/app/integrations/feegow" && o.tela !== "/app/integrations/amigo") ||
          visiveis.has("/app/contacts")) &&
        (!["sugerir_reativacao", "agendar_retorno", "cancelar_retorno", "iniciar_fluxo"].includes(
          o.id,
        ) ||
          visiveis.has("/app/contacts")) &&
        (!["anotar_caso", "resolver_caso"].includes(o.id) || visiveis.has("/app/inbox")) &&
        (!["editar_negocio", "participante", "encerrar_negocio", "retomar_negocio"].includes(
          o.id,
        ) ||
          visiveis.has("/app/contacts")) &&
        (o.id !== "tarefa_de_entrada" ||
          (visiveis.has("/app/kanban") && visiveis.has("/app/tasks"))) &&
        (o.id !== "meta_mensal" || visiveis.has("/app/metrics")) &&
        (o.id !== "editar_setor" || modulos.includes("setores")) &&
        (!["criar_entrada", "redirecionar_entrada"].includes(o.id) ||
          visiveis.has("/app/kanban")) &&
        visiveis.has(o.tela) &&
        dependenciasVisiveis(o.id, visiveis) &&
        roleAtLeast(auth.org.role, o.papel) &&
        (!o.mcp ||
          (!deModuloDesligado(o.mcp, modulos) && !deCapacidadeDesligada(o.mcp, capacidades))),
    )
    .map((o) => ({
      id: o.id,
      operacao: o.nome,
      preparar_com: preparacao[o.id],
      tela: o.tela,
      mcp: o.mcp,
      ...(o.id === "meta_mensal" && {
        destinos: [...visiveis].filter((tela) => tela === "/app/kanban"),
      }),
      ...(o.id === "rascunho_inbox" && {
        destinos: [...visiveis].filter((tela) => tela === "/app/templates"),
      }),
      ...(o.id === "marcar" && {
        destinos: [...visiveis].filter((tela) =>
          ["/app/inbox", "/app/contacts", "/app/kanban"].includes(tela),
        ),
      }),
      efeito:
        o.mcp && !["memoria", "estado_regra", "editar_instrucao_agente"].includes(o.id)
          ? catalogEntry(o.mcp)?.oQueToca
          : o.nome,
    }));
}
export async function conferirCatalogoDoPlano(c: ContextoPlano, dados: DadosDoPlano) {
  if (!dados.via_catalogo) return;
  const disponiveis = await catalogoDoOperador(c);
  const ids = new Set(disponiveis.map((o) => o.id));
  if (
    !dados.passos.every((p) => {
      const id = operacaoDoPasso(p);
      if (p.tipo === "meta_mensal" && p.funil)
        return disponiveis.find((o) => o.id === id)?.destinos?.includes("/app/kanban");
      if (
        (p.tipo === "vinculo_da_regra" ||
          p.tipo === "regra" ||
          (p.tipo === "rascunho" && p.fluxo_id)) &&
        !ids.has("fluxo")
      )
        return false;
      if (p.tipo === "publicacao" && p.seguinte && !ids.has("automacao")) return false;
      if (p.tipo === "apoio_inbox" && p.efeito.acao === "rascunho_inbox" && p.efeito.modelo)
        return disponiveis
          .find((o) => o.id === "rascunho_inbox")
          ?.destinos?.includes("/app/templates");
      if (p.tipo === "registro_comercial" && p.efeito.acao === "marcar") {
        const tela = {
          contato: "/app/contacts",
          negocio: "/app/kanban",
          conversa_selecionada: "/app/inbox",
        }[p.efeito.alvo.origem];
        return disponiveis.find((o) => o.id === "marcar")?.destinos?.includes(tela);
      }
      if (p.tipo === "cadastro_comercial" && p.produtos.some(Boolean) && !ids.has("produto"))
        return false;
      if (p.tipo === "responsavel_do_negocio" && p.diagnostico && !ids.has("automacao"))
        return false;
      return id && ids.has(id);
    })
  )
    throw new Impedimento("Sem permissão para esta operação.");
}

export function operacaoDoPasso(p: Passo): Operacao | undefined {
  if (p.tipo === "configurar_atendimento" || p.tipo === "operacao_revisada") return p.efeito.acao;
  if (p.tipo === "etapa_do_funil" || p.tipo === "versao_do_agente") return p.pedido.acao;
  if (p.tipo === "rascunho") {
    if (p.conteudo.recurso === "automacao" && p.conteudo.efeito.acao === "tarefa_de_entrada")
      return "tarefa_de_entrada";
    return p.conteudo.recurso;
  }
  if (p.tipo === "agente")
    return p.operacao.tipo === "teste" ? "testar_agente" : "editar_instrucao_agente";
  if (p.tipo === "regra") return "estado_regra";
  if (p.tipo === "vinculo_da_regra" || p.tipo === "etiqueta_da_regra") return "automacao";
  if (
    p.tipo === "espera" ||
    p.tipo === "publicacao" ||
    p.tipo === "retomada" ||
    p.tipo === "usar_fluxo"
  )
    return "fluxo";
  if (p.tipo === "operacao_ia" || p.tipo === "apoio_inbox") return p.efeito.acao;
  if (p.tipo === "registro_comercial") return p.efeito.acao;
  if (p.tipo === "alteracao_amigo") return p.acao;
  if (p.tipo === "reserva_clinica")
    return p.vaga.selecao.provedor === "amigo" ? "reservar_amigo" : "reservar_feegow";
  if (p.tipo === "meta_mensal" || p.tipo === "ficha" || p.tipo === "editar_setor") return p.tipo;
  if (p.tipo === "configuracao_ia") return p.pedido.tipo;
  if (p.tipo === "responsavel_do_tipo") return p.tipo;
  if (p.tipo === "desfecho") return p.efeito.acao;
  if (p.tipo === "sugerir_campo" || p.tipo === "diagnostico_comercial") return p.tipo;
  if (p.tipo === "editar_tarefa" || p.tipo === "responsavel_do_negocio") return p.tipo;
  if (p.tipo === "compromisso") return p.alteracao.acao;
  if (p.tipo === "selecao_prospeccao") return p.tipo;
  if (p.tipo === "acao_campanha")
    return p.acao === "preparar" ? "preparar_publico" : "iniciar_campanha";
  if (p.tipo === "cadastro_comercial") return p.cadastro.tipo;
  if (p.tipo === "negocio") return p.origem ? "mover_negocio" : "negocio";
  if (
    p.tipo === "setor_da_conversa" ||
    p.tipo === "repasse" ||
    p.tipo === "nota_interna" ||
    p.tipo === "tarefa" ||
    p.tipo === "tratamento"
  )
    return p.tipo;
}
