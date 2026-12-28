import { consultaModulo, consultarModulo, tituloDaConsulta } from "./modulos-do-operador";
import type { ReferenciasExternas } from "./fonte-do-operador";
import { Impedimento } from "../preparar-plano";
import { pedidoEtapa, pedidoVersao } from "./mudancas-schema";
import { proporMudanca } from "./mudancas";
import {
  consultaDeTratamento,
  consultarTratamento,
  validarCorrecao,
} from "./tratamento-do-contato";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { descobrirCatalogo } from "./catalogo-do-operador";
import { reunirGrupos } from "./grupos-do-objetivo";
import {
  incluirAjustesRevisados,
  objetivoPorGrupos,
  prepararObjetivo,
} from "./objetivo-do-operador";
import { proporAcaoCampanha } from "./acao-de-campanha";
import { proporSetor } from "./setor-da-equipe";
import { consultarIntegracaoClinica } from "./leituras-da-clinica";
import type { ConsultasAmigo } from "./paciente-da-clinica";
import { proporAmigo } from "./alteracao-amigo";
import { consultaClinica, pedidoClinico, leiturasDaClinica, pedidoAmigo } from "./clinica-schema";
import { consultarClinica, indisponivel, type VagasClinicas } from "./agenda-clinica";
import { proporConsulta } from "./reserva-clinica";
import { proporOperacoes } from "./operacao-revisada";
import { pedidosDeOperacao } from "./operacao-revisada-schema";
import { consultarGestao, nomesDaGestao } from "./gestao-da-empresa";
import { proporMeta } from "./meta-mensal";
import { leituraDeGestao, pedidoDeMeta, pedidoDeSetor } from "./gestao-da-empresa-schema";
import { proporResponsavel } from "./responsavel-da-agenda";
import { consultarConfiguracao } from "./configuracao-de-ia";
import { alvoDoNegocio, pedidoResponsavelDoNegocio } from "./responsavel-do-negocio-schema";
import { consultaOportunidade } from "./oportunidade-schema";
import { consultarOportunidade, fontesDaOportunidade } from "./oportunidade-do-operador";
import { consultaVenda, consultarVenda, type ProdutosConsultados } from "./venda-do-operador";
import { fontesInbox, consultarApoio, telaInbox } from "./leitura-do-apoio";
import { consultaOperacao, pedidoOperacao } from "./operacao-ia-schema";
import { consultarOperacao, fontesOperacao, telaOperacao } from "./leitura-da-operacao";
import { proporOperacao } from "./revisao-da-operacao";
import { pedidoAtendimento, consultaAtendimento } from "./apoio-inbox-schema";
import { proporApoio } from "./apoio-da-inbox";
import { consultarRegistro, type RegistrosConsultados } from "./leitura-do-registro";
import { lerRegistro, ajusteRegistro } from "./registro-comercial-schema";
import { proporRegistro } from "./revisao-do-registro";
import { consultarTarefas, type TarefasConsultadas } from "./tarefas-da-equipe";
import { consultaTarefas } from "./tarefas-da-equipe-schema";
import { examinarNegocio } from "./rotina-do-negocio";
import { proporResponsavelDoNegocio } from "./responsavel-do-negocio";
import { pedidoDesfecho } from "./desfecho-schema";
import { proporDesfecho } from "./desfecho-do-operador";
import { consultarAgenda, proporAgenda } from "./agenda-do-operador";
import { leituraAgenda, pedidoAgenda } from "./agenda-do-operador-schema";
import { proporSelecao } from "./selecao-da-prospeccao";
import { selecionarProspeccao, acaoCampanha } from "./cadastro-comercial-schema";
import { consultarComercial, pedidoConsultaComercial } from "./consulta-comercial";
import { consultaDaFila, consultarFila } from "./fila-do-operador";

import type { Referencia } from "../investigar";
import type { Plano } from "./plano";
import { integrarRevisao } from "./integrar";

type Contexto = {
  org: string;
  usuario: string;
  requestId: string;
  caminho: string;
  conversa_id: string | null;
  ultimaMensagem: string;
  fuso?: string;
  podePropor: boolean;
  destinos: () => Promise<string[]>;
  referencia: (origem: Referencia) => void;
  fontes: Set<string>;
  leituras: unknown[];
  pedir: (aviso: string) => void;
  marcarLeitura: () => void;
};
// Mapas de referências duram um turno. O provedor não escolhe IDs fora do que consultou.
export function ferramentasDaConta({
  org,
  usuario,
  requestId,
  caminho,
  conversa_id,
  ultimaMensagem,
  fuso,
  podePropor,
  destinos,
  referencia,
  fontes,
  leituras,
  pedir,
  marcarLeitura,
}: Contexto) {
  const contextoDoRascunho = async () => ({ org, usuario, requestId, db: await createClient() });
  let visiveis: ReturnType<typeof destinos> | undefined;
  let pedidosDePlano = 0;
  const ajustesAvulsos = new Map<number, Plano | Plano[]>();
  const objetivosPreparados = new Map<number, Plano[]>();
  function registrarImpedimento(estado: string, motivo: string, fonte = "agenda_e_canais") {
    const resultado = { estado, motivo };
    fontes.add(fonte);
    leituras.push(resultado);
    marcarLeitura();
    return resultado;
  }
  const recusaDaAgenda = registrarImpedimento;
  const consultasAmigo: ConsultasAmigo = new Map();
  const vagasClinicas: VagasClinicas = new Map();
  const fontesExternas: ReferenciasExternas = new Map();
  const fontesComerciais = fontesDaOportunidade();
  const produtosConsultados: ProdutosConsultados = new Map();
  const registros: RegistrosConsultados = new Map();
  const tarefasConsultadas: TarefasConsultadas = new Map();
  const negociosConsultados = new Map<string, string>();
  const casosDaConsulta = new Map<string, string>();
  const conversasDaConsulta = new Set<string>();
  const fontesDaOperacao = fontesOperacao(registros);
  const apoio = fontesInbox(
    conversasDaConsulta,
    casosDaConsulta,
    caminho === "/app/inbox" ? conversa_id : null,
  );
  if (caminho === "/app/inbox" && conversa_id) conversasDaConsulta.add(conversa_id);

  const ferramentas = {
    consultar_clinica: tool({
      description:
        "Agenda geral e aniversariantes do Amigo são exclusivos de pessoas. Confere configuração, catálogo, convênios, profissionais, calendário, cadastro, médicos do paciente, consultas e horários livres. Não reserva. Use null nos filtros de catálogo desconhecidos.",
      inputSchema: z.strictObject({
        pedido: z.discriminatedUnion("acao", [...consultaClinica.options, ...leiturasDaClinica]),
      }),
      execute: async ({ pedido }) => {
        try {
          const c = await contextoDoRascunho();
          const r =
            pedido.acao === "situacao" || pedido.acao === "catalogo" || pedido.acao === "vagas"
              ? await consultarClinica(c, pedido, vagasClinicas)
              : await consultarIntegracaoClinica(c, pedido, consultasAmigo);
          referencia({ nome: pedido.provedor === "amigo" ? "Amigo" : "Feegow", href: r.tela });
          fontes.add("agenda_e_canais");
          marcarLeitura();
          leituras.push(r);
          return r;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : indisponivel,
          );
        }
      },
    }),
    consultar_modulo: tool({
      description:
        "Confere módulos, reservas do hóspede, quartos disponíveis, contrato e parcelas de honorários por negócio, conexões, tabelas e receitas prontas do banco externo. Somente leitura.",
      inputSchema: z.strictObject({ pedido: consultaModulo }),
      execute: async ({ pedido }) => {
        try {
          const r = await consultarModulo(
            await contextoDoRascunho(),
            pedido,
            await (visiveis ??= destinos()),
            fontesExternas,
          );
          referencia({ nome: tituloDaConsulta(pedido), href: r.tela });
          fontes.add("gestao_da_empresa");
          marcarLeitura();
          leituras.push(r);
          return r;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento
              ? e.message
              : "Falha na consulta. Peça ao administrador da empresa para conferir a integração e consulte de novo.",
            "gestao_da_empresa",
          );
        }
      },
    }),
    consultar_gestao_da_empresa: tool({
      description:
        "Para uso e gastos do assistente nos últimos 30 dias use consumo_assistente. Informe chamadas sem preço, nunca trate custo ausente como zero ou parcial como total. Consulta metas (mes YYYY-MM, destino com escopo empresa ou funil com nome), realizado e saldo sem somar escopos, módulos da empresa (modulos, busca null para listar), conversão por funil e período (de e ate inclusivos ou ambos null), versões de agente e diferenças da publicada (numero null para a mais recente), contagem de negócios, previsão de vendas, totais do Radar, membros e convites da equipe, pedidos de privacidade em aberto, contatos novos por anúncio de primeiro toque no intervalo de datas inclusivas da empresa, setores da equipe, situação da conexão Nuvemshop ou recursos opcionais pelo nome. Retorna o recorte da tela.",
      inputSchema: z.strictObject({ pedido: leituraDeGestao }),
      execute: async ({ pedido }) => {
        try {
          const resultado = await consultarGestao(
            await contextoDoRascunho(),
            pedido,
            await (visiveis ??= destinos()),
          );
          referencia({
            nome: nomesDaGestao[pedido.area],
            href: resultado.tela,
            ...(pedido.area === "loja_nuvemshop" && { abrirEmOutraAba: true }),
          });
          fontes.add("gestao_da_empresa");
          marcarLeitura();
          leituras.push(resultado);
          return resultado;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "gestao_da_empresa",
          );
        }
      },
    }),
    consultar_agenda_e_canais: tool({
      description:
        "Com agenda_contato lista os compromissos da pessoa por até sete dias. Com agenda_profissional consulta as vagas do tipo pelo nome e pelo responsável solicitado. Consulta o compromisso pelo título e início atual opcional, o tipo de agendamento com seu responsável padrão, a grade livre em até sete dias, a conexão de calendário da própria conta, a conexão de canal por nome ou as últimas chamadas SIP. Releia após autorização pessoal. Se a pessoa pediu para mudar a data ou hora de um compromisso existente, use revisar_compromisso com a ação remarcar. Não pare na consulta da vaga.",
      inputSchema: z.strictObject({ pedido: leituraAgenda }),
      execute: async ({ pedido }) => {
        try {
          const resultado = await consultarAgenda(
            await contextoDoRascunho(),
            pedido,
            await (visiveis ??= destinos()),
          );
          referencia({
            nome:
              resultado.tela === "/app/connections"
                ? "Conexões"
                : resultado.tela === "/app/calls"
                  ? "Chamadas"
                  : "Agenda",
            href: resultado.tela,
            ...((pedido.area === "agenda_pessoal" || pedido.area === "conexao") && {
              abrirEmOutraAba: true,
            }),
          });
          if (
            pedido.area === "agenda_pessoal" &&
            "contas" in resultado &&
            resultado.contas &&
            (resultado.contas.length === 0 ||
              resultado.contas.some((c) =>
                ["token_expired", "scope_missing", "disconnected"].includes(c.status),
              ))
          ) {
            referencia(
              pedido.provedor === "google_calendar"
                ? {
                    nome: "Conectar Google",
                    href: "/api/v1/agenda/google/connect",
                    abrirEmOutraAba: true,
                  }
                : {
                    nome: "Conectar Outlook",
                    href: "/api/v1/agenda/microsoft/connect",
                    abrirEmOutraAba: true,
                  },
            );
          }
          fontes.add("agenda_e_canais");
          marcarLeitura();
          leituras.push(resultado);
          return resultado;
        } catch (e) {
          return recusaDaAgenda(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
          );
        }
      },
    }),
    consultar_configuracao_de_ia: tool({
      description:
        "Consulta materiais e estado da indexação, memórias ativas, rascunhos de agentes ou intenções do roteador. Use nome exato ou null para uma amostra de até vinte registros.",
      inputSchema: z.strictObject({
        tipo: z.enum(["memoria", "material", "acervo", "roteador"]),
        nome: z.string().trim().min(1).max(120).nullable(),
      }),
      execute: async ({ tipo, nome }) => {
        let resultado;
        try {
          resultado = await consultarConfiguracao(
            await contextoDoRascunho(),
            tipo,
            nome,
            await (visiveis ??= destinos()),
          );
        } catch (e) {
          resultado = {
            estado: "consulta_indisponivel",
            motivo: e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
          };
        }
        fontes.add("configuracao_de_ia");
        marcarLeitura();
        leituras.push(resultado);
        return resultado;
      },
    }),
    consultar_oportunidade: tool({
      description:
        "Modelos de proposta, análise registrada do site, diagnóstico da ficha ou campos do negócio a sugerir a partir de um arquivo. Use nomes exatos e null quando opcional.",
      inputSchema: consultaOportunidade,
      execute: async ({ consulta }) => {
        try {
          const telas = await (visiveis ??= destinos());
          const leitura = await consultarOportunidade(
            await contextoDoRascunho(),
            consulta,
            telas,
            fontesComerciais,
            referencia,
          );
          fontes.add("consulta_comercial");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "consulta_comercial",
          );
        }
      },
    }),
    consultar_venda: tool({
      description:
        "Consulta produtos ativos, até dez pedidos recentes de um contato ou os anexos de um negócio. Nome exato de contato e título exato do negócio. Use null para campos opcionais.",
      inputSchema: consultaVenda,
      execute: async ({ consulta }) => {
        try {
          const telas = await (visiveis ??= destinos());
          const leitura = await consultarVenda(
            await contextoDoRascunho(),
            consulta,
            telas,
            produtosConsultados,
            referencia,
          );
          fontes.add("consulta_comercial");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "consulta_comercial",
          );
        }
      },
    }),
    consultar_operacao_ia: tool({
      description:
        "Consulta respostas_rapidas por título exato (null lista) e escopo, avisos_do_aparelho pelo nome do canal com exemplo ou null, canais, entradas, destino_entrada por nome exato (funil e etapa da captação), formulários, regras e disparos, melhorias, materiais, acervo por agente, acompanhamentos publicados e retornos de uma ficha.",
      inputSchema: z.strictObject({ consulta: consultaOperacao }),
      execute: async ({ consulta }) => {
        try {
          const telas = await (visiveis ??= destinos());
          const tela = telaOperacao[consulta.fonte];
          const leitura = await consultarOperacao(
            await contextoDoRascunho(),
            consulta,
            telas,
            fontesDaOperacao,
          );
          referencia({
            nome:
              tela === "/app/templates"
                ? "Respostas rápidas"
                : tela === "/app/webhooks"
                  ? "Webhooks"
                  : tela === "/app/connections"
                    ? "Conexões"
                    : tela === "/app/ai/evolution"
                      ? "Evolução da IA"
                      : tela === "/app/ai/followups"
                        ? "Follow-ups"
                        : "Conhecimento",
            href: tela,
          });
          fontes.add("configuracao_de_ia");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "configuracao_de_ia",
          );
        }
      },
    }),
    consultar_atendimento: tool({
      description:
        "Para diagnosticar quais ferramentas da IA falharam ou foram bloqueadas use turnos_da_ia com conversa selecionada ou previamente consultada. Consulta conversas, histórico, casos, fila, equipe disponível e respostas rápidas sem enviar mensagens.",
      inputSchema: z.strictObject({ consulta: consultaAtendimento }),
      execute: async ({ consulta }) => {
        try {
          const telas = await (visiveis ??= destinos());
          const tela = telaInbox(consulta);
          const leitura = await consultarApoio(await contextoDoRascunho(), consulta, telas, apoio);
          referencia({
            nome:
              tela === "/app/templates"
                ? "Respostas rápidas"
                : tela === "/app/ai/cases"
                  ? "Casos"
                  : "Inbox",
            href: tela,
          });
          fontes.add("fila_de_atendimento");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "fila_de_atendimento",
          );
        }
      },
    }),
    consultar_registro_comercial: tool({
      description:
        "Consulta uma ficha, negócio, conversa atual ou marcadores em uso. Distingue situação aberta, ganha e perdida. Devolve referência temporária do registro.",
      inputSchema: z.strictObject({ consulta: lerRegistro }),
      execute: async ({ consulta }) => {
        try {
          const telas = await (visiveis ??= destinos());
          const { tela, ...leitura } = await consultarRegistro(
            await contextoDoRascunho(),
            consulta,
            telas,
            registros,
            caminho === "/app/inbox" ? conversa_id : null,
          );
          referencia({
            nome:
              consulta.fonte === "contato"
                ? "Contatos"
                : consulta.fonte === "negocio"
                  ? "Funis"
                  : "Inbox",
            href: tela,
          });
          fontes.add("consulta_comercial");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "consulta_comercial",
          );
        }
      },
    }),
    consultar_tarefas_da_equipe: tool({
      description:
        "Busca até 20 tarefas por trecho do título, situação e responsável. Para pessoa use nome exato, nos demais casos pessoa null. A referência de edição vale só neste turno.",
      inputSchema: consultaTarefas,
      execute: async (filtro) => {
        try {
          const telas = await (visiveis ??= destinos());
          if (!telas.includes("/app/tasks"))
            throw new Impedimento("Sem permissão para esta operação.");
          const leitura = await consultarTarefas(
            await contextoDoRascunho(),
            filtro,
            tarefasConsultadas,
          );
          referencia({ nome: "Tarefas", href: "/app/tasks" });
          fontes.add("consulta_comercial");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "consulta_comercial",
          );
        }
      },
    }),
    consultar_rotina_do_negocio: tool({
      description:
        "Confere o negócio pelo título e contato opcional. Com a regra informada, compara os dois eventos mais recentes no recorte e os respectivos recibos. Para verificar só o responsável, use regra null.",
      inputSchema: alvoDoNegocio,
      execute: async (pedido) => {
        try {
          const telas = await (visiveis ??= destinos());
          if (
            !telas.includes("/app/kanban") ||
            !telas.includes("/app/contacts") ||
            (pedido.regra && !telas.includes("/app/webhooks"))
          )
            throw new Impedimento("Sem permissão para esta operação.");
          const { x, leitura, diagnostico } = await examinarNegocio(
            await contextoDoRascunho(),
            pedido,
            { referencia, fuso: fuso },
          );
          negociosConsultados.set(
            JSON.stringify(alvoDoNegocio.parse(pedido)),
            JSON.stringify([x.id, x.updated_at, diagnostico?.evento]),
          );
          fontes.add("consulta_comercial");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          return registrarImpedimento(
            "consulta_indisponivel",
            e instanceof Impedimento ? e.message : "Falha ao reler o CRM.",
            "consulta_comercial",
          );
        }
      },
    }),
    consultar_comercial: tool({
      description:
        "Consulta registros comerciais visíveis. Para achar um negócio aberto pelo nome da pessoa use area negocios_do_contato. negocios busca pelo título do cartão. Nome exato ou null para amostra. Em uma campanha identificada lê os recibos registrados.",
      inputSchema: pedidoConsultaComercial,
      execute: async (pedido) => {
        let resultado;
        try {
          resultado = await consultarComercial(
            await contextoDoRascunho(),
            pedido,
            await (visiveis ??= destinos()),
          );
        } catch (e) {
          resultado = {
            fonte: pedido.area,
            estado: e instanceof Impedimento ? "acesso_indisponivel" : "leitura_indisponivel",
          };
        }
        fontes.add("consulta_comercial");
        marcarLeitura();
        leituras.push(resultado);
        return resultado;
      },
    }),
    consultar_fila: tool({
      description:
        "Consulta a espera da Inbox, o bloqueio registrado em Casos, o risco comercial do Radar ou os destinos manuais da equipe. Use conversa null para a lista ou selecionada para a conversa aberta na Inbox, inclusive se encerrada. Use somente referências retornadas para encaminhar.",
      inputSchema: consultaDaFila.extend({
        conversa: z.union([z.uuid(), z.literal("selecionada")]).nullable(),
      }),
      execute: async (entrada) => {
        try {
          const selecionada = entrada.conversa === "selecionada";
          if (selecionada && (caminho !== "/app/inbox" || !conversa_id))
            throw new Impedimento("Abra a conversa na Inbox para conferir o atendimento.");
          const pedido = { ...entrada, conversa: selecionada ? conversa_id : entrada.conversa };
          const tela =
            pedido.fonte === "radar"
              ? "/app/radar"
              : pedido.fonte === "casos"
                ? "/app/ai/cases"
                : "/app/inbox";
          const telas = await (visiveis ??= destinos());
          if (!telas.includes(tela)) throw new Impedimento("Sem permissão para esta operação.");
          if (pedido.conversa && !conversasDaConsulta.has(pedido.conversa))
            throw new Impedimento("Escolha a conversa na Inbox ou consulte primeiro a fila.");
          const leitura = await consultarFila(await contextoDoRascunho(), pedido);
          for (const item of leitura.casos ?? []) casosDaConsulta.set(item.caso, item.conversa);
          const encontrados = [
            ...(leitura.aguardando ?? []),
            ...(leitura.casos ?? []),
            ...(leitura.negocios ?? []),
            ...(leitura.sem_proximo_passo ?? []),
          ];
          for (const item of encontrados) {
            if (item.conversa) conversasDaConsulta.add(item.conversa);
          }
          fontes.add("fila_de_atendimento");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          if (!(e instanceof Impedimento)) {
            const falha = { estado: "leitura_indisponivel", fonte: entrada.fonte };
            leituras.push(falha);
            fontes.add("fila_de_atendimento");
            marcarLeitura();
            return falha;
          }
          pedir(e.message);
          return { estado: "consulta_indisponivel" };
        }
      },
    }),
    consultar_nome_de_preferencia: tool({
      description:
        "Consulta como um contato identificado pelo nome exato prefere ser chamado. Se a pessoa informou o e-mail cadastrado para distinguir homônimos, use-o; caso contrário use null.",
      inputSchema: consultaDeTratamento,
      execute: async (pedido) => {
        try {
          const leitura = await consultarTratamento(await contextoDoRascunho(), pedido);
          fontes.add("ficha_do_contato");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          if (!(e instanceof Impedimento)) throw e;
          pedir(e.message);
          return { estado: "consulta_indisponivel" };
        }
      },
    }),
    descobrir_operacoes: tool({
      description:
        "Descobre quais operações podem ser combinadas na revisão da conta atual, inclusive de outras telas. Retorna tela, efeito e equivalência MCP quando existe. Consulta somente.",
      inputSchema: z.strictObject({}),
      execute: async () => {
        const { operacoes, empresa } = await descobrirCatalogo({ org, usuario, requestId });
        fontes.add("operacoes_da_conta");
        marcarLeitura();
        const resultado = {
          ...(empresa.length > 0 && {
            empresa: {
              operacoes: empresa,
              ...(podePropor && { preparar_com: "preparar_operacoes_da_empresa" }),
            },
          }),
          operacoes: podePropor
            ? operacoes
            : operacoes.map(({ id, operacao, tela, efeito }) => ({ id, operacao, tela, efeito })),
        };
        leituras.push(resultado);
        return resultado;
      },
    }),

    ...(podePropor
      ? {
          revisar_operacao_ia: tool({
            description:
              "Prepara uma mudança de atendimento. Para sugerir_reativacao use a referência do negócio aberto de consultar_registro_comercial. Para agendar_retorno, cancelar_retorno ou iniciar_fluxo use a referência do contato dessa consulta. Para um prazo relativo a agora informe em_horas e deixe quando como null. Para cancelar ou inscrever, consulte também retornos ou fluxos em consultar_operacao_ia.",
            inputSchema: z.strictObject({ pedido: pedidoOperacao }),
            execute: async ({ pedido }) => {
              const ordem = ++pedidosDePlano;
              try {
                const revisao = await proporOperacao(
                  await contextoDoRascunho(),
                  pedido,
                  fontesDaOperacao,
                  apoio,
                );

                ajustesAvulsos.set(ordem, revisao);
                fontes.add("configuracao_de_ia");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e instanceof Impedimento
                    ? e.message
                    : "Confira o pedido e a situação atual do registro.",
                  "configuracao_de_ia",
                );
              }
            },
          }),
          revisar_apoio_inbox: tool({
            description:
              "Prepara um rascunho, arquivo, nota ou resolução de caso sem enviar mensagem para confirmação individual. Não executa.",
            inputSchema: z.strictObject({ pedido: pedidoAtendimento }),
            execute: async ({ pedido }) => {
              const ordem = ++pedidosDePlano;
              try {
                const revisao = await proporApoio(await contextoDoRascunho(), pedido, apoio);

                ajustesAvulsos.set(ordem, revisao);
                fontes.add("fila_de_atendimento");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e instanceof Impedimento ? e.message : "Confira a conversa e o caso.",
                  "fila_de_atendimento",
                );
              }
            },
          }),
          revisar_registro_comercial: tool({
            description:
              "Prepara uma alteração comercial por referência para confirmação individual. Para encerrar como perdido use o valor de motivos_de_perda correspondente ao motivo informado pela pessoa. Se faltar ou houver dúvida, pergunte. Para retomar um negócio perdido use retomar_negocio.",
            inputSchema: z.strictObject({ pedido: ajusteRegistro }),
            execute: async ({ pedido }) => {
              const ordem = ++pedidosDePlano;
              try {
                const revisao = await proporRegistro(
                  await contextoDoRascunho(),
                  pedido,
                  registros,
                  tarefasConsultadas,
                  ultimaMensagem,
                );

                ajustesAvulsos.set(ordem, revisao);
                fontes.add("consulta_comercial");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e instanceof Impedimento
                    ? e.message
                    : "Confira os dados e as regras do cadastro.",
                  "consulta_comercial",
                );
              }
            },
          }),
          revisar_alteracao_amigo: tool({
            description:
              "Revisa cadastro, vínculo, correção de nome, confirmação de presença, remarcação ou cancelamento no Amigo. Não executa.",
            inputSchema: z.strictObject({ pedido: pedidoAmigo }),
            execute: async ({ pedido }) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporAmigo(
                  await contextoDoRascunho(),
                  pedido,
                  consultasAmigo,
                  vagasClinicas,
                );
                ajustesAvulsos.set(ordem, plano);
                fontes.add("agenda_e_canais");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e instanceof Impedimento ? e.message : indisponivel,
                );
              }
            },
          }),
          revisar_reserva_clinica: tool({
            description:
              "Prepara uma reserva externa com a referência da vaga consultada neste turno e os nomes do contato e do paciente. Requer revisão humana.",
            inputSchema: pedidoClinico,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporConsulta(
                  await contextoDoRascunho(),
                  pedido,
                  vagasClinicas,
                );
                ajustesAvulsos.set(ordem, plano);
                fontes.add("agenda_e_canais");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e instanceof Impedimento ? e.message : indisponivel,
                );
              }
            },
          }),
          revisar_meta_mensal: tool({
            description:
              "Só com pedido explícito de gravar ou corrigir uma meta mensal. Mês YYYY-MM. Destino empresa ou funil pelo nome exato. Nunca converta meta individual em coletiva. vendas_ganhas usa quantidade inteira e moeda null. valor_vendido usa alvo em centavos e moeda ISO da empresa. Pergunte se faltar mês, indicador ou escopo. Uma chamada por meta. Não grava.",
            inputSchema: pedidoDeMeta,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporMeta(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("gestao_da_empresa");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                return registrarImpedimento("revisao_indisponivel", e.message, "gestao_da_empresa");
              }
            },
          }),
          revisar_setor_da_equipe: tool({
            description:
              "Prepara mudança de nome ou descrição de um setor existente da equipe. Valor nulo em descrição significa apagar o texto e deve ter sido pedido.",
            inputSchema: pedidoDeSetor,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporSetor(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("gestao_da_empresa");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                return registrarImpedimento("revisao_indisponivel", e.message, "gestao_da_empresa");
              }
            },
          }),
          revisar_responsavel_da_agenda: tool({
            description:
              "Prepara a escolha do responsável padrão de um tipo de agendamento existente. A mudança afeta a configuração do tipo. Informe os nomes exatos.",
            inputSchema: z.strictObject({
              tipo: z.string().trim().min(1).max(200),
              pessoa: z.string().trim().min(1).max(200),
            }),
            execute: async ({ tipo, pessoa }) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporResponsavel(await contextoDoRascunho(), tipo, pessoa);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("agenda");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                return recusaDaAgenda("revisao_indisponivel", e.message);
              }
            },
          }),
          revisar_operacao: tool({
            description:
              "Revisa alterações independentes. Respostas rápidas são textos da Inbox, sem envio. Para editar consulte antes por título exato e escopo, use null nos campos preservados. Pergunte se é pessoal ou da equipe se faltar. Para incluir ou remover uma exceção de pausa consulte avisos_do_aparelho com o trecho literal enviado pelo usuário e o canal. Para criar_entrada ou redirecionar_entrada, informe nome da entrada, funil e etapa existentes. Consulte destino_entrada antes de redirecionar e use a referência entrada. A criação e a troca deixam a captação pausada. Não peça segredos. Para pausar ou reativar captação use nome e entrada de consultar_operacao_ia (fonte entradas). Para editar negócio aberto consulte consultar_rotina_do_negocio com os mesmos negocio, pessoa e regra null. Valor único em centavos na moeda consultada, fechamento previsto AAAA-MM-DD. Preencha com null cada campo a preservar. Agrupe os campos do mesmo negócio em uma ação.",
            inputSchema: pedidosDeOperacao,
            execute: async ({ acoes }) => {
              const ordem = ++pedidosDePlano;
              try {
                const planos = await proporOperacoes(
                  await contextoDoRascunho(),
                  acoes,
                  fontesDaOperacao.entradas,
                  negociosConsultados,
                  fontesDaOperacao.atendimento,
                  ultimaMensagem,
                );
                ajustesAvulsos.set(ordem, planos);
                fontes.add("operacoes_da_conta");
                return { estado: "aguardando_confirmacao", quantidade: planos.length };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          revisar_etapa_do_funil: tool({
            description:
              "Acrescente ao final, renomeie ou arquive uma etapa aberta vazia de funil existente. Consulte o funil e use nomes exatos. Não move negócios.",
            inputSchema: pedidoEtapa,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporMudanca(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("operacoes_da_conta");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          revisar_versao_do_agente: tool({
            description:
              "Apenas a pedido explícito. Requer administrador e confirmação individual. Use o nome e o número da versão indicados pela pessoa. Publica o rascunho vigente ou restaura e publica uma cópia de versão anterior. Para testar, use preparar_agente.",
            inputSchema: pedidoVersao,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporMudanca(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("operacoes_da_conta");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          revisar_responsavel_do_negocio: tool({
            description:
              "Atribui ou troca o vendedor em negócio aberto. Antes use consultar_rotina_do_negocio com o mesmo negócio, pessoa e regra. Para troca explicitamente solicitada informe em substituir o nome do vendedor atual consultado. Para negócio sem dono use substituir null. Use os mesmos dados consultados neste turno, com a regra se for uma correção. Pergunte quem deve assumir se faltar o nome.",
            inputSchema: pedidoResponsavelDoNegocio,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const { responsavel, substituir, ...alvo } = pedido;
                const chave = JSON.stringify(alvoDoNegocio.parse(alvo));
                const versao = negociosConsultados.get(chave);
                if (!versao)
                  throw new Impedimento("Consulte primeiro o negócio e a regra envolvidos.");
                const proposta = await proporResponsavelDoNegocio(await contextoDoRascunho(), {
                  ...alvo,
                  responsavel,
                  substituir,
                });
                const passo = proposta.dados.passos[0];
                if (
                  passo?.tipo !== "responsavel_do_negocio" ||
                  JSON.stringify([passo.id, passo.versao, passo.diagnostico?.evento]) !== versao
                )
                  throw new Impedimento("Os dados mudaram. Peça uma nova revisão.");
                ajustesAvulsos.set(ordem, proposta);
                fontes.add("operacoes_da_conta");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e.message,
                  "consulta_comercial",
                );
              }
            },
          }),
          revisar_desfecho: tool({
            description:
              "Prepara o encerramento seguro ou a reabertura de uma conversa, ou o encerramento definitivo de um caso sem resposta com nota obrigatória. Use só referências consultadas.",
            inputSchema: z.strictObject({ pedido: pedidoDesfecho }),
            execute: async ({ pedido }) => {
              const ordem = ++pedidosDePlano;
              try {
                if (
                  !conversasDaConsulta.has(pedido.conversa) ||
                  (pedido.acao === "encerrar_caso" &&
                    casosDaConsulta.get(pedido.caso) !== pedido.conversa)
                )
                  throw new Impedimento(
                    "Consulte o atendimento e escolha o item certo antes de continuar.",
                  );
                const plano = await proporDesfecho(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("fila_de_atendimento");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                return registrarImpedimento(
                  "revisao_indisponivel",
                  e.message,
                  "fila_de_atendimento",
                );
              }
            },
          }),
          revisar_compromisso: tool({
            description:
              "Para mudar um compromisso existente use esta ferramenta. Com a ação remarcar, preencha novo_inicio com o horário pedido. A ferramenta já verifica disponibilidade e duração. Também prepara confirmação, presença, falta ou cancelamento para revisão. Use propor_plano só para uma reserva nova. Identifique o compromisso pelo título e, em caso de homônimos, pelo início atual. Use instantes com fuso. Um cancelamento exige o motivo informado pela pessoa.",
            inputSchema: z.strictObject({ pedido: pedidoAgenda }),
            execute: async ({ pedido }) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporAgenda(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("agenda");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                return recusaDaAgenda("revisao_indisponivel", e.message);
              }
            },
          }),
          selecionar_empresas_da_prospeccao: tool({
            description:
              "Seleciona ou desmarca empresas nomeadas em uma lista de prospecção em rascunho, após revisão. Não aborda as empresas.",
            inputSchema: selecionarProspeccao,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporSelecao(await contextoDoRascunho(), pedido);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("consulta_comercial");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          revisar_acao_de_campanha: tool({
            description:
              "Revisão independente da lista ou do início de uma campanha existente. Informe o nome exato. Gravar um rascunho não autoriza iniciar.",
            inputSchema: z.strictObject({
              nome: z.string().trim().min(1).max(160),
              acao: acaoCampanha,
            }),
            execute: async ({ nome, acao }) => {
              const ordem = ++pedidosDePlano;
              try {
                const plano = await proporAcaoCampanha(await contextoDoRascunho(), nome, acao);
                ajustesAvulsos.set(ordem, plano);
                fontes.add("consulta_comercial");
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          preparar_objetivo: tool({
            description:
              "Para diagnostico_comercial ou sugerir_campo use somente a referencia de consultar_oportunidade nesta resposta (fonte diagnostico ou campos, respectivamente). A consulta de registro comercial não fornece essa referência. Para ações independentes de áreas diferentes inclua também metas (mesmas regras de revisar_meta_mensal) e operacoes (ações de revisar_operacao) na mesma chamada. Para roteadores use as palavras exatas do pedido na descrição de cada intenção e nos exemplos, sem inventar condições. Prepara cadastros, alterações comerciais, tarefas, materiais, memória, vínculos de IA, roteadores, repasses e campanhas. Inclua TODOS os grupos comerciais em grupos_comerciais numa só chamada. Se os passos, destinos ou prazos diferem entre clientes, use um grupo por público distinto. Conte os grupos antes de propor. Cada contato aparece em um único grupo. Para vincular uma tarefa ao cartão existente sem criá-lo ou movê-lo, use usar_negocio com o funil antes da tarefa. Em tarefa, para_vendedor=true usa o vendedor do cartão anterior de cada contato. Para pessoa indicada use responsavel com nome exato, sem para_vendedor. Para si omita ambos. Consulte primeiro os registros e produtos. Para mover um negócio use um grupo por nomes do contato e passo mover_negocio, com funil e etapa de destino. O servidor confere se há só um negócio aberto da pessoa no funil, sem exigir título. Para corrigir telefone, e-mail ou nome de preferência use o público do grupo por nomes com uma única pessoa e passos com tipo tratamento, campo phone_number, email ou display_name e depois igual ao valor informado na mensagem, com telefone internacional. Para vários campos do mesmo contato inclua um passo por campo no mesmo grupo. Para homônimos use cadastro com nome e email. A troca do e-mail que distingue homônimos exige a ficha. Em pessoas, se_ausente=cadastrar só com pedido explícito. Use null para blocos não solicitados. Criação de agente, fluxo ou regra usa preparar_implantacao. Para tarefa por entrada específica use propor_rotina com tarefa_de_entrada. Não grava.",
            inputSchema: objetivoPorGrupos,
            execute: async (pedido) => {
              const ordem = ++pedidosDePlano;
              try {
                for (const op of pedido.grupos_comerciais?.flatMap((g) => g.passos) ?? []) {
                  if (op.tipo === "tratamento")
                    validarCorrecao(op.campo, op.depois, ultimaMensagem);
                }
                if (pedido.atendimentos?.some((p) => !conversasDaConsulta.has(p.conversa))) {
                  throw new Impedimento(
                    "Consulte a conversa que será encaminhada antes de preparar a revisão.",
                  );
                }
                const contexto = await contextoDoRascunho();
                const { metas, operacoes, grupos_comerciais, objetivo, ...blocos } = pedido;
                const temBase =
                  grupos_comerciais?.length || Object.values(blocos).some((b) => b?.length);
                const base = temBase
                  ? await prepararObjetivo(
                      contexto,
                      caminho,
                      fuso,
                      { ...blocos, objetivo, comercial: grupos_comerciais },
                      tarefasConsultadas,
                      produtosConsultados,
                      fontesComerciais,
                    )
                  : [];
                const extras = operacoes?.length
                  ? await proporOperacoes(
                      contexto,
                      operacoes,
                      fontesDaOperacao.entradas,
                      negociosConsultados,
                      fontesDaOperacao.atendimento,
                      ultimaMensagem,
                    )
                  : [];
                for (const meta of metas ?? []) extras.push(await proporMeta(contexto, meta));
                if (metas?.length) fontes.add("gestao_da_empresa");
                const grupos = incluirAjustesRevisados(base, extras, objetivo);
                if (!grupos.length)
                  throw new Impedimento("Qual mudança você quer revisar primeiro?");
                objetivosPreparados.set(ordem, grupos);

                fontes.add("operacoes_da_conta");
                return { estado: "aguardando_confirmacao", grupos: grupos.length };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
        }
      : {}),
  };

  return {
    ferramentas,
    temPedido: () => pedidosDePlano > 0,
    concluir: () => {
      if (!pedidosDePlano) return [];
      if (pedidosDePlano !== ajustesAvulsos.size + objetivosPreparados.size)
        throw new Impedimento("Qual mudança você quer revisar primeiro?");
      const base = reunirGrupos(objetivosPreparados);
      const ajustes = [...ajustesAvulsos].sort(([a], [b]) => a - b).flatMap(([, p]) => p);
      const grupos =
        ajustes.length === 1 && !base.length
          ? ajustes
          : incluirAjustesRevisados(base, ajustes, base[0]?.dados.objetivo);
      if (!grupos.length) throw new Impedimento("Qual mudança você quer revisar primeiro?");
      return grupos.map(integrarRevisao);
    },
  };
}
