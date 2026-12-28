import "server-only";
import { tool } from "ai";
import { z } from "zod";
import { Impedimento, type ContextoPlano } from "./preparar-plano";
import type { Referencia } from "../investigar";
import {
  pedidoDeRotina,
  pedidoDeEspera,
  alvoDoEnsaio,
  nomesDaRotina,
  pedidoDoAgente,
  pedidoDeEtiqueta,
  type Plano,
  type PedidoDeRotina,
} from "./plano";
import { proporRotina, reunirRascunhosDoPedido } from "./rotinas";
import { prepararEtiqueta } from "./etiqueta-da-regra";
import { proporAgente } from "./rascunho-do-agente";
import { proporVinculo, conferirRotina } from "./conferencia-da-rotina";
import { proporEspera, lerFluxo } from "./espera-do-fluxo";
import { proporPublicacao, pedidoDePublicacao } from "./publicacao-do-fluxo";
import { proporRetomada } from "./retomada";
import { ensaiarFluxo } from "./ensaio-do-fluxo";
import { ensaiarRegra, pedidoDeEnsaioDaRegra } from "./ensaio-da-regra";
import { integrarRevisao } from "./integrar";
import { conferirCatalogoDoPlano } from "./catalogo-do-operador";
export function ferramentasDeRotina({
  contextoDoRascunho,
  caminho,
  conversa_id,
  regras_do_diagnostico,
  acompanhamento_da_aba,
  podePropor,
  referencia,
  fontes,
  leituras,
  marcarLeitura,
  pedir,
}: {
  contextoDoRascunho: () => Promise<ContextoPlano>;
  caminho: string;
  conversa_id: string | null;
  regras_do_diagnostico?: string[];
  acompanhamento_da_aba?: string | null;
  podePropor: boolean;
  referencia: (f: Referencia) => void;
  fontes: Set<string>;
  leituras: unknown[];
  marcarLeitura: () => void;
  pedir: (aviso: string) => void;
}) {
  let revisao: Plano | undefined;
  let pedidosDePlano = 0;
  const partesDaRotina: PedidoDeRotina[] = [];
  const ferramentas = {
    conferir_rotina: tool({
      description:
        "Consulta os vínculos de configuração entre um agente, uma automação e um follow-up pelo nome exato dos três. Se falta um nome, pergunte.",
      inputSchema: nomesDaRotina,
      execute: async (pedido) => {
        try {
          const { leitura, referencias } = await conferirRotina(await contextoDoRascunho(), pedido);
          referencias.forEach(referencia);
          fontes.add("configuracao_da_rotina");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          if (!(e instanceof Impedimento)) throw e;
          return { estado: "indisponivel", motivo: e.message };
        }
      },
    }),
    ensaiar_rotina: tool({
      description:
        "Ensaia um evento novo na automação sem gravar. Em tarefa por etapa, compara negócios dentro e fora do filtro e informa o prazo e o responsável. Em acompanhamento, testa contatos fictícios e segue a primeira ação de iniciar fluxo alcançável. Use null para a regra se o editor dela estiver aberto. Mudança de etapa é lead.stage_changed. Use o evento técnico exato ou null para testar o gatilho salvo. Não invente códigos. Diga se a regra está pausada, se o filtro passa, qual fluxo seguiria e o tempo de espera quando disponível.",
      inputSchema: pedidoDeEnsaioDaRegra,
      execute: async (pedido) => {
        try {
          const { leitura, referencias } = await ensaiarRegra(
            await contextoDoRascunho(),
            caminho,
            pedido,
          );
          referencias.forEach(referencia);
          fontes.add("ensaio_da_rotina");
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          if (!(e instanceof Impedimento)) throw e;
          return { estado: "indisponivel", motivo: e.message };
        }
      },
    }),
    ensaiar_followup: tool({
      description:
        "Percorre o rascunho salvo pelo motor com relógio e contato fictícios. Consulta o fluxo aberto ou o nome exato. Os minutos são relativos ao início. Interrompe em efeitos externos, condições ou esperas que dependem do contexto.",
      inputSchema: alvoDoEnsaio,
      execute: async ({ nome }) => {
        try {
          const f = await lerFluxo(await contextoDoRascunho(), { nome, caminho });
          const leitura = { nome: f.nome, versao: f.versao, ...ensaiarFluxo(f.grafo) };
          fontes.add("ensaio_do_followup");
          referencia({
            nome: f.nome,
            href: "/app/ai/followups/" + f.id,
            estado: "Follow-up em rascunho",
            em: f.versao,
          });
          marcarLeitura();
          leituras.push(leitura);
          return leitura;
        } catch (e) {
          if (!(e instanceof Impedimento)) throw e;
          return { estado: "indisponivel", motivo: e.message };
        }
      },
    }),
    ...(podePropor
      ? {
          preparar_vinculo_da_regra: tool({
            description:
              "Prepara para revisão o acréscimo de iniciar um follow-up às ações de uma regra pausada. Requer o pedido explícito e os nomes exatos da rotina.",
            inputSchema: nomesDaRotina,
            execute: async (pedido) => {
              pedidosDePlano++;
              try {
                revisao = await proporVinculo(await contextoDoRascunho(), pedido);
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          preparar_etiqueta_da_regra: tool({
            description:
              "Revise a etiqueta de saída de uma regra do diagnóstico da Inbox ou do editor aberto. Use o nome exato indicado, ou null para a referência contextual. Marque somente_com_falha se o operador se refere à regra que falhou. A nova etiqueta deve vir do pedido.",
            inputSchema: pedidoDeEtiqueta,
            execute: async (pedido) => {
              pedidosDePlano++;
              try {
                revisao = await prepararEtiqueta(
                  await contextoDoRascunho(),
                  caminho,
                  conversa_id,
                  regras_do_diagnostico ?? [],
                  pedido,
                );
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          preparar_retomada: tool({
            description:
              "Prepara a retomada da inscrição indicada pelo diagnóstico da Inbox ou pelo dossiê aberto. Use quando a pessoa pedir que o acompanhamento volte a andar.",
            inputSchema: z.strictObject({}),
            execute: async () => {
              pedidosDePlano++;
              try {
                revisao = await proporRetomada(
                  await contextoDoRascunho(),
                  caminho,
                  conversa_id,
                  acompanhamento_da_aba,
                );
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          preparar_agente: tool({
            description:
              "Prepara a prévia ou o ajuste de instruções do rascunho vigente de um agente. Nome exato ou null se o editor está aberto. Para teste use uma fala fictícia. Para instrução, trecho null acrescenta ao final e trecho preenchido substitui somente a ocorrência única.",
            inputSchema: pedidoDoAgente,
            execute: async (pedido) => {
              pedidosDePlano++;
              try {
                revisao = await proporAgente(await contextoDoRascunho(), caminho, pedido);
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          propor_publicacao: tool({
            description:
              "Prepara a publicação do desenho SALVO. nome é exato ou null no editor aberto. Se o operador pediu também ativar uma regra existente, informe seu nome exato em ativar_regra. Caso contrário use null. Uma confirmação para publicar e uma para ativar.",
            inputSchema: pedidoDePublicacao,
            execute: async (pedido) => {
              pedidosDePlano++;
              try {
                revisao = await proporPublicacao(await contextoDoRascunho(), caminho, pedido);
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          propor_espera: tool({
            description:
              "Prepara a mudança de duração de uma única espera fixa do follow-up salvo. rotulo e minutos_atuais servem para identificar a etapa. Use null para dados desconhecidos. novos_minutos é a duração desejada.",
            inputSchema: pedidoDeEspera,
            execute: async (pedido) => {
              pedidosDePlano++;
              try {
                revisao = await proporEspera(await contextoDoRascunho(), caminho, pedido);
                return { estado: "aguardando_confirmacao" };
              } catch (e) {
                if (!(e instanceof Impedimento)) throw e;
                pedir(e.message);
                return { estado: "precisa_de_revisao" };
              }
            },
          }),
          propor_rotina: tool({
            description:
              "Em recursos, inclua apenas os rascunhos a criar. Em fluxos_existentes informe o nome exato dos acompanhamentos em rascunho já cadastrados que a pessoa quer usar. Com ajuste null, referencie esse nome no novo agente ou regra. Se a pessoa pediu mudar uma espera fixa, informe em ajuste o rótulo ou duração para identificar a espera e os novos minutos. Use o mesmo nome no vínculo. Pergunte se o alvo for ambíguo. Mantenha os demais passos do fluxo. Rascunhos novos sem ativação. Objetivo é o resultado pretendido em linguagem comum. Agente pausado sem canal. Em ferramentas inclua os IDs necessários retornados por consultar_implantacao. Pode associar um fluxo deste plano, com uso desligado, ou fluxo null. Follow-up manual com esperas sucessivas (minutos após o passo anterior), lembretes internos ao dono do negócio ou textos ao cliente. Para tarefa recorrente por entrada de captação específica use efeito tarefa_de_entrada, evento lead.created, nome exato da entrada, recorte com seu funil e etapa null. Em responsavel use o nome de um membro da equipe ou null só para o dono de cada negócio. Se faltar o destinatário, pergunte. Não amplie para o funil inteiro. Automação pausada por negócio criado, ganho, perdido ou movido para uma etapa. Em recorte informe o nome do funil existente e etapa null para filtrar só o funil. Para negócio movido para uma etapa use lead.stage_changed e nome exato da etapa de destino no funil. Use etiqueta null quando o único filtro pedido é o funil ou a etapa. Sem recorte é obrigatória a etiqueta do contato. Pode adicionar outra etiqueta, criar tarefa imediata para o dono do negócio do evento ou iniciar um fluxo novo ou existente incluído nesta revisão. Para tarefa imediata prefira a ação tarefa sem criar fluxo. Lembrete após espera no fluxo usa o negócio atualizado mais recentemente do contato. Se o dono exato for essencial e houver vários negócios possíveis, esclareça a limitação e confirme a escolha antes de propor. Use o mesmo nome do fluxo no vínculo. Nunca substitua condição de negócio, mensagem ou etiqueta recém-adicionada por essa condição de contato.",
            inputSchema: pedidoDeRotina,
            execute: async (pedido) => {
              partesDaRotina.push(pedido);
              return { estado: "recebido_para_revisao" };
            },
          }),
        }
      : {}),
  };
  return {
    ferramentas,
    temPedido: () => pedidosDePlano > 0 || partesDaRotina.length > 0,
    concluir: async () => {
      if (pedidosDePlano + Number(partesDaRotina.length > 0) !== 1)
        throw new Impedimento("Qual mudança você quer revisar primeiro?");
      const c = await contextoDoRascunho();
      if (partesDaRotina.length) {
        const pedido = reunirRascunhosDoPedido(partesDaRotina);
        const resultado = await proporRotina(c.org, c.usuario, c.requestId, pedido);
        if (!resultado.plano) throw new Impedimento(resultado.erro);
        revisao = resultado.plano;
      }
      if (!revisao) throw new Impedimento("Confira o pedido e a situação atual do registro.");
      await conferirCatalogoDoPlano(c, { ...revisao.dados, via_catalogo: true });
      fontes.add("rotina_revisada");
      return integrarRevisao(revisao);
    },
  };
}
