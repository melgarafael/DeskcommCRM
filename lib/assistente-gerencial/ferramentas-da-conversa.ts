import { z } from "zod";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { resumoDeOportunidades } from "./metricas";
import { tarefaProposta } from "./tarefa-proposta";
import { ferramentaDoManual } from "./manual-do-crm";
import { textoDoAssistente } from "./textos";
import type { Role } from "@/lib/auth/types";
import {
  consultarAvisos,
  consultarEspera,
  consultarHorarios,
  periodoDaAgenda,
} from "./consultas-da-agenda";
import {
  diagnosticarTela,
  resolverTelaSegura,
  type DiagnosticoDaTela,
  type TelaSegura,
} from "./contexto-da-tela";

export function ferramentasDaConversa(
  db: Parameters<typeof diagnosticarTela>[0],
  orgId: string,
  tela: TelaSegura,
  diagnostico: DiagnosticoDaTela | null,
  podeConsultarConexoes: boolean,
  papel: Role,
  destinos: readonly string[],
  idioma?: string | null,
) {
  const referencias = new Map<string, { rotulo: string; href: string }>();
  let trechoDoManual: string | undefined;
  const consultas = new Map<string, DiagnosticoDaTela>();
  const fontesAgenda = new Set<string>();
  const respostasAgenda = new Map<string, string>();
  const t = (texto: string, valores?: Record<string, string | number>) =>
    textoDoAssistente(texto, idioma, valores);
  let resumo: Awaited<ReturnType<typeof resumoDeOportunidades>> | null = null;
  const consultarIndicadores = tool({
    description: "Conta oportunidades criadas nos últimos 7, 30 ou 90 dias por situação atual. Para comparar, use comparar_anterior. As janelas têm a mesma duração e limites UTC, com fim exclusivo. A variação de contagem não demonstra a causa.",
    inputSchema: z.strictObject({ dias: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(), comparar_anterior: z.boolean().optional() }),
    execute: async ({ dias = 30, comparar_anterior }) => {
      resumo = null;
      try {
        const fim = new Date();
        const inicio = new Date(fim.getTime() - dias * 86400000);
        const atual = await resumoDeOportunidades(db, orgId, fim, dias);
        if (!comparar_anterior) {
          resumo = atual;
          return atual;
        }
        const anterior = await resumoDeOportunidades(db, orgId, inicio, dias);
        resumo = atual;
        return { atual, anterior, dias, inicio_atual: inicio.toISOString(),
          inicio_anterior: new Date(inicio.getTime() - dias * 86400000).toISOString(),
          variacao_de_volume: atual.total - anterior.total };
      } catch {
        return { estado: "indisponivel" };
      }
    },
  });
  const ferramentas = {
    consultar_horarios: tool({
      description:
        "Usa a mesma consulta de horários livres da Agenda. Informe o nome exato do tipo e um intervalo com fuso. Pergunte se faltarem dados. Com cobertura incompleta, não ofereça horário.",
      inputSchema: periodoDaAgenda,
      execute: async (entrada) => {
        fontesAgenda.add("horarios_da_agenda");
        const leitura = await consultarHorarios(db, orgId, entrada).catch(
          () => ({ estado: "indisponivel" }) as const,
        );
        let frase = t("Não consegui confirmar as vagas. Confira o tipo e o período na Agenda.");
        if (leitura.estado === "cobertura_incompleta")
          frase = t(
            "A disponibilidade externa está incompleta. Confira a sincronização antes de oferecer uma vaga.",
          );
        if ("total_no_periodo" in leitura && leitura.total_no_periodo != null) {
          const fuso = leitura.fuso_da_regra;
          const formato = new Intl.DateTimeFormat(idioma ?? "pt-BR", {
            timeZone: fuso,
            dateStyle: "short",
            timeStyle: "short",
          });
          const inicios = leitura.primeiros_horarios.map((s) => formato.format(new Date(s.inicio)));
          frase = t("Vagas no período: {total}.", { total: leitura.total_no_periodo });
          if (inicios.length)
            frase +=
              " " + t("Inícios em {fuso}: {horarios}.", { fuso, horarios: inicios.join(", ") });
          if (leitura.fuso_suposto) frase += " " + t("Foi usado o fuso padrão da agenda.");
        }
        respostasAgenda.set(
          `horarios:${entrada.nome}:${entrada.de}:${entrada.ate}`,
          entrada.nome + " — " + frase,
        );
        return leitura;
      },
    }),
    consultar_espera_ou_avisos: tool({
      description:
        "Verifica os totais atuais da lista de espera ou a configuração e o último registro de aviso de agendamento.",
      inputSchema: z.strictObject({ area: z.enum(["lista_de_espera", "avisos"]) }),
      execute: async ({ area }) => {
        if (area === "avisos" && !podeConsultarConexoes) {
          respostasAgenda.set(area, t("A consulta de avisos exige acesso administrativo."));
          return { estado: "acesso_restrito" };
        }
        fontesAgenda.add(area);
        const leitura = await (
          area === "avisos" ? consultarAvisos(db, orgId) : consultarEspera(db, orgId)
        ).catch(() => ({ estado: "indisponivel" }) as const);
        let frase = t("Não consegui conferir essa configuração da Agenda.");
        if (leitura.estado === "modulo_indisponivel")
          frase = t("A lista de espera está indisponível nesta organização.");
        if ("aguardando" in leitura && leitura.aguardando != null) {
          frase = leitura.configuracao_ativa
            ? t("A lista de espera está ligada.")
            : t("A lista de espera está desligada.");
          frase +=
            " " +
            t("Lista de espera: {aguardando} aguardando e {ofertas} com oferta.", {
              aguardando: leitura.aguardando,
              ofertas: leitura.com_oferta,
            });
        }
        if ("configuracao" in leitura && leitura.estado === "verificado") {
          frase = leitura.configuracao?.ligado
            ? t("Os avisos estão ligados.")
            : t("Os avisos estão desligados.");
          const ultima = leitura.ultima_entrega_registrada;
          frase +=
            " " +
            (ultima
              ? t("Último registro: {estado} em {data}.", {
                  estado: ultima.status,
                  data: ultima.created_at,
                })
              : t("Nenhuma entrega registrada."));
        }
        respostasAgenda.set(area, frase);
        return leitura;
      },
    }),
    consultar_manual: ferramentaDoManual(papel, destinos, tela.caminho, referencias, (r) => {
      trechoDoManual = [r.licao ?? r.titulo, r.passos?.[0] ?? r.descricao].join("\n\n");
    }),
    preparar_tarefa: tool({
      inputSchema: tarefaProposta,
      execute: async () => ({ estado: "aguarda_revisao" }),
    }),
    consultar_indicadores: consultarIndicadores,
    verificar_responsavel_agenda: tool({
      description:
        "Verifica o responsável de um tipo de agendamento pelo nome exato. Quando aplicável, oferece à pessoa a escolha de responsável.",
      inputSchema: z.strictObject({ nome: z.string().trim().min(1).max(160) }),
      execute: async ({ nome }) => {
        const { data, error } = await db
          .from("calendar_event_types")
          .select("id,name,is_active,service_enabled,default_owner_user_id")
          .eq("organization_id", orgId)
          .eq("name", nome)
          .limit(2);
        if (error) return { estado: "indisponivel" };
        if (!data?.length) return { estado: "nao_encontrado" };
        if (data.length > 1) return { estado: "nome_ambiguo" };
        const tipo = data[0]!;
        const pendente = tipo.is_active && !tipo.service_enabled && !tipo.default_owner_user_id;
        const leitura: DiagnosticoDaTela = {
          tipo: "agenda",
          estado: "verificado",
          problemas_encontrados: pendente ? ["Tipo ativo sem responsável padrão."] : [],
          verificacoes_indisponiveis: [],
          links_seguros: pendente
            ? [{ rotulo: tipo.name, href: `/app/settings/tenant/agenda#tipo-${tipo.id}` }]
            : [],
        };
        consultas.set("responsavel_agenda", leitura);
        if (!pendente) {
          respostasAgenda.set(
            "responsavel_agenda",
            tipo.name +
              " — " +
              (tipo.default_owner_user_id
                ? t("O tipo já tem responsável.")
                : t("Este tipo não permite definir um responsável por aqui.")),
          );
        }
        return {
          ativo: tipo.is_active,
          por_servico: tipo.service_enabled,
          tem_responsavel: Boolean(tipo.default_owner_user_id),
          pode_propor: pendente,
        };
      },
    }),
    consultar_configuracao: tool({
      inputSchema: z.strictObject({ area: z.enum(["agenda", "conexoes"]) }),
      execute: async ({ area }) => {
        if (area === "conexoes" && !podeConsultarConexoes) return { estado: "acesso_restrito" };
        const alvo = resolverTelaSegura(area === "agenda" ? "/app/agenda" : "/app/connections");
        const existente = consultas.get(area);
        if (existente) return existente;
        try {
          const resultado =
            alvo.caminho === tela.caminho && diagnostico
              ? diagnostico
              : await diagnosticarTela(db, orgId, alvo);
          if (resultado) consultas.set(area, resultado);
          return resultado ?? { estado: "indisponivel" };
        } catch {
          return { estado: "indisponivel" };
        }
      },
    }),
    verificar_recurso: tool({
      description: "Diagnostica um agente, follow-up ou automação da organização pelo nome exato.",
      inputSchema: z.strictObject({
        tipo: z.enum(["agente", "followup", "automacao"]),
        nome: z.string().trim().min(1).max(160),
      }),
      execute: async ({ tipo, nome }) => {
        try {
          const origens = {
            agente: { tabela: "ai_agents", caminho: "/app/ai/agents" },
            automacao: { tabela: "automation_rules", caminho: "/app/webhooks/automacoes" },
            followup: { tabela: "followup_flow_pointers", caminho: "/app/ai/followups" },
          } as const;
          const origem = origens[tipo];
          const consulta =
            tipo === "followup"
              ? db.from("followup_flow_pointers").select("id").neq("surface", "atendimento")
              : db.from(origem.tabela).select("id");
          const { data, error } = await consulta
            .eq("organization_id", orgId)
            .eq("name", nome)
            .limit(2);
          if (error) return { estado: "indisponivel" };
          if (!data?.length) return { estado: "nao_encontrado" };
          if (data.length > 1) return { estado: "nome_ambiguo" };
          const alvo = resolverTelaSegura(`${origem.caminho}/${data[0]!.id}`);
          const resultado = await diagnosticarTela(db, orgId, alvo);
          if (resultado) consultas.set(tipo, resultado);
          return resultado ?? { estado: "indisponivel" };
        } catch {
          return { estado: "indisponivel" };
        }
      },
    }),
  };
  return {
    ferramentas,
    consultas,
    fontesAgenda,
    respostasAgenda,
    referencias,
    resumo: () => resumo,
    trechoDoManual: () => trechoDoManual,
  };
}
