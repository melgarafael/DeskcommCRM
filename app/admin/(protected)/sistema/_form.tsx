"use client";

import { useState, useTransition } from "react";

import { updateComportamento } from "@/app/actions/settings/updateComportamento";
import { updateModuloDaInstalacao } from "@/app/actions/settings/updateModuloDaInstalacao";
import { Badge } from "@/components/ui/badge";
import { BarraDeFiltros, FiltroDeLista } from "@/components/ui/barra-de-filtros";
import { Input } from "@/components/ui/input";
import { GrupoDeAjustes, LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { caminhoDaPorta, ondeOModuloAparece } from "@/lib/navigation/onde-o-modulo-aparece";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";
import type {
  ChaveDeOrcamentoDaInstalacao,
  ComportamentoDaInstalacao,
} from "@/lib/instalacao/comportamento";
import type { ModuloOpcional, MODULOS_OPCIONAIS_POR_FLAG } from "@/lib/instalacao/modulos";

/** Só os módulos que esta tela liga/desliga — nunca "honorarios" (módulo de
 * tabela, ADR-0002): `updateModuloDaInstalacao` não aceita esse valor, e o tipo
 * aqui existe pra isso dar erro em build, não silenciosamente em runtime. */
type ModuloPorFlag = (typeof MODULOS_OPCIONAIS_POR_FLAG)[number];

/** O marcador das frases da assinatura; fora do JSX porque não é prosa. */
const MOMENTO = "{momento}";

/**
 * O que as últimas entregas do WhatsApp disseram sobre a assinatura (doc 99,
 * opção A), com os instantes já formatados pelo servidor. `null` = a leitura
 * falhou, e a tela não diz nada. A regra do "sim" mora em
 * `lib/channels/assinatura-das-entregas.ts`.
 */
export interface AssinaturaNaTela {
  readonly assinadas: boolean | null;
  readonly ultimaAssinada: string | null;
  readonly ultimaSemAssinatura: string | null;
}

/**
 * Cada interruptor salva na hora, sem botão de confirmar — mesmo desenho do
 * formulário da política de cadastro, e pelo mesmo motivo: é reversível com um
 * clique e o registro de quem trocou (e de qual valor para qual) fica na trilha
 * de auditoria, que é onde a pergunta "por que a IA não parou?" é respondida.
 *
 * A gravação manda o estado INTEIRO das quatro chaves, e não só a que mudou: é
 * um `upsert` de uma linha só, e mandar o estado todo evita que duas telas
 * abertas se sobrescrevam em campos que ninguém tocou.
 */
export function FormularioDeComportamento({
  inicial,
  assinatura = null,
}: {
  inicial: ComportamentoDaInstalacao;
  assinatura?: AssinaturaNaTela | null;
}) {
  const t = useT();
  const [valores, setValores] = useState<ComportamentoDaInstalacao>(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();

  function trocar<K extends keyof ComportamentoDaInstalacao>(
    campo: K,
    valor: ComportamentoDaInstalacao[K],
  ) {
    const anterior = valores;
    setErro(null);
    // Otimista, e com volta explícita no erro: sem a volta, uma falha de
    // gravação deixaria a tela dizendo "desligado" com a proteção ligada — o
    // pior estado possível para uma configuração de comportamento.
    setValores({ ...valores, [campo]: valor });
    startTransition(async () => {
      const r = await updateComportamento({ ...valores, [campo]: valor });
      if (!r.ok) {
        setValores(anterior);
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : "Não deu para salvar. Tente de novo em instantes.",
          ),
        );
      }
    });
  }

  return (
    <GrupoDeAjustes
      titulo={t("Regras do atendimento")}
      descricao={t("Valem para todas as empresas desta instalação.")}
      rodape={
        erro ? (
          <p className="text-error-fg" role="alert">
            {erro}
          </p>
        ) : null
      }
    >
      <LinhaDeAjuste
        controleLargo
        id="orcamento_de_ia"
        rotulo={t("Proteção de gasto de IA")}
        htmlFor="orcamento-de-ia"
        descricao={t(
          "O que acontece quando uma empresa passa do teto de gasto que ela mesma definiu. Empresa sem teto não é afetada.",
        )}
        controle={
          <Select
            value={valores.orcamento_de_ia}
            onValueChange={(v) => trocar("orcamento_de_ia", v as ChaveDeOrcamentoDaInstalacao)}
            disabled={pendente}
          >
            <SelectTrigger
              id="orcamento-de-ia"
              className="sm:w-64"
              aria-label={t("Proteção de gasto de IA")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="on">{t("Respeita o teto de cada empresa")}</SelectItem>
              <SelectItem value="avisar">{t("Só avisa, nunca para a IA")}</SelectItem>
              <SelectItem value="off">{t("Desligada")}</SelectItem>
            </SelectContent>
          </Select>
        }
      />

      <LinhaDeAjuste
        id="assinatura_no_webhook"
        rotulo={t("Exigir assinatura nas entregas do canal")}
        htmlFor="assinatura-do-webhook"
        estado={
          assinatura?.assinadas === false && valores.exigir_assinatura_no_webhook ? (
            <Badge variant="warning">{t("Mensagens sendo recusadas")}</Badge>
          ) : null
        }
        descricao={t(
          "Recusa mensagem que chegue sem a assinatura do servidor do WhatsApp. Se o seu servidor não assina, ligar isto corta a entrada de mensagens.",
        )}
        controle={
          <Switch
            id="assinatura-do-webhook"
            checked={valores.exigir_assinatura_no_webhook}
            onCheckedChange={(v) => trocar("exigir_assinatura_no_webhook", v)}
            disabled={pendente}
            aria-label={t("Exigir assinatura nas entregas do canal")}
          />
        }
      >
        {assinatura && (
          <div className="text-sm text-text-muted" data-testid="assinatura-das-entregas">
            {assinatura.assinadas === null ? (
              <p>{t("Nenhuma entrega do WhatsApp na última semana para conferir a assinatura.")}</p>
            ) : assinatura.assinadas ? (
              <p>
                {t(
                  "As últimas entregas do WhatsApp chegaram assinadas: sim (última em {momento}).",
                ).replace(MOMENTO, assinatura.ultimaAssinada ?? "")}
              </p>
            ) : (
              <>
                <p>{t("As últimas entregas do WhatsApp chegaram assinadas: não.")}</p>
                {assinatura.ultimaAssinada && (
                  <p>
                    {t("Última assinada: {momento}.").replace(MOMENTO, assinatura.ultimaAssinada)}
                  </p>
                )}
              </>
            )}
            {assinatura.ultimaSemAssinatura && (
              <p>
                {t("Última sem assinatura: {momento}.").replace(
                  MOMENTO,
                  assinatura.ultimaSemAssinatura,
                )}
              </p>
            )}
            {assinatura.assinadas === true && !valores.exigir_assinatura_no_webhook && (
              <p className="font-medium text-text" role="status">
                {t("Pode ligar: o WhatsApp já assina.")}
              </p>
            )}
          </div>
        )}
      </LinhaDeAjuste>

      <LinhaDeAjuste
        controleLargo
        id="divulgacao_de_pagamento"
        rotulo={t("Divulgação de pagamento no atendimento")}
        htmlFor="divulgacao-de-pagamento"
        descricao={t(
          "O que fazer quando a IA esquece o texto de divulgação na primeira mensagem: o sistema acrescenta o texto, ou segura o envio até a IA reescrever.",
        )}
        controle={
          <Select
            value={valores.divulgacao_de_pagamento}
            onValueChange={(v) =>
              trocar(
                "divulgacao_de_pagamento",
                v as ComportamentoDaInstalacao["divulgacao_de_pagamento"],
              )
            }
            disabled={pendente}
          >
            <SelectTrigger
              id="divulgacao-de-pagamento"
              className="sm:w-64"
              aria-label={t("Divulgação de pagamento no atendimento")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="inject">{t("Acrescenta o texto")}</SelectItem>
              <SelectItem value="veto">{t("Segura o envio")}</SelectItem>
            </SelectContent>
          </Select>
        }
      />

      <LinhaDeAjuste
        id="promessa_semantica"
        rotulo={t("Conferência de promessa antes de enviar")}
        htmlFor="promessa-semantica"
        descricao={t(
          "Antes de cada envio, outra IA confere se a resposta promete algo que a empresa não cumpre. Custa uma chamada de IA por mensagem.",
        )}
        controle={
          <Switch
            id="promessa-semantica"
            checked={valores.promessa_semantica}
            onCheckedChange={(v) => trocar("promessa_semantica", v)}
            disabled={pendente}
            aria-label={t("Conferência de promessa antes de enviar")}
          />
        }
      />
    </GrupoDeAjustes>
  );
}

/**
 * Os MÓDULOS OPCIONAIS da instalação — desligados por padrão, e é aqui, e só
 * aqui, que se ligam (doc 24: liga/desliga de configuração geral tem tela, sem
 * `.env`). Mesmo desenho do cartão de cima: salva no clique, volta no erro.
 */
/** Cada módulo, como ele aparece aqui. O texto diz o que ligar ABRE, não só o nome. */
export const MODULOS_NA_TELA: ReadonlyArray<{
  modulo: ModuloPorFlag;
  id: string;
  rotulo: string;
  descricao: string;
  /**
   * Onde o módulo aparece quando ele NÃO cria porta no menu do CRM. Só os que
   * não têm porta declaram; para os outros, `OndeAparece` lê o caminho do
   * próprio menu (`ondeOModuloAparece`) e esta linha não existe.
   *
   * O texto é literal AQUI, e não lido de uma tabela em `lib/`, porque é a
   * forma que as duas catracas de espanhol conseguem ler — a mesma de
   * `descricao`, logo acima. `t()` sobre parâmetro destrinchado
   * (`([k, texto]) => t(texto)`) é reprovado por "parâmetro livre", e `t()`
   * sobre `const` local, por "chave montada em runtime". Quem garante que
   * nenhum módulo fica sem resposta é `tests/unit/porta-do-modulo-ligado.test.tsx`,
   * que cruza esta lista com as portas reais do menu.
   */
  foraDoMenu?: string;
  /**
   * Quando o módulo não cria porta própria mas LIBERA um painel dentro de uma tela que já existe,
   * aqui vai o `href` dessa tela — e o caminho é DERIVADO (`caminhoDaPorta`), nunca escrito.
   *
   * A primeira versão escrevia o caminho dentro do `foraDoMenu`, e errou: dizia
   * "Agente de IA › Credenciais" quando `/app/ai/credentials` também é só-no-hub. Caminho à mão
   * envelhece e ninguém percebe — hoje uma guarda proíbe `›` em `foraDoMenu`.
   */
  painelEm?: string;
}> = [
  {
    modulo: "banco_externo",
    id: "modulo-banco-externo",
    rotulo: "Banco de dados externo",
    descricao:
      "Ligado, cada empresa pode conectar o banco de outro sistema (um ERP, outro CRM) para o agente consultar. Isso guarda a senha daquele banco neste servidor e abre conexão com ele. Desligado, a tela, o menu e as ferramentas do agente somem.",
  },
  {
    modulo: "fluxos_atendimento",
    id: "modulo-fluxos-atendimento",
    rotulo: "Fluxos de atendimento",
    descricao:
      "Ligado, cada empresa pode montar roteiros de perguntas que a IA conduz durante a conversa (nome, CPF, interesse…), e as respostas aparecem na ficha do cliente. Desligado, a tela, o menu e o roteiro no atendimento da IA somem.",
  },
  {
    modulo: "propostas",
    id: "modulo-propostas",
    rotulo: "Propostas comerciais",
    descricao:
      "Ligado, cada empresa ainda precisa ligar o módulo de proposta comercial nas configurações dela — o caminho aparece abaixo. A IA levanta o que o cliente precisa, monta a proposta pelos modelos da empresa e o PDF sai pelo WhatsApp. Desligado, nenhuma empresa vê a tela, o menu nem as ferramentas do agente.",
  },
  {
    modulo: "crm_b2b",
    id: "modulo-crm-b2b",
    rotulo: "Empresas e pessoas (venda para empresas)",
    descricao:
      "Ligado, cada empresa ganha no CRM o cadastro de Empresas (razão social e CNPJ, com os dados públicos preenchidos pela BrasilAPI), as Pessoas que decidem dentro delas, com vários telefones, e a importação de planilha CSV ou Excel. Consultar um CNPJ manda o número para a BrasilAPI. Desligado, as telas e o menu somem.",
  },
  {
    modulo: "cobranca",
    id: "modulo-cobranca",
    rotulo: "Cobrança dos seus clientes",
    descricao:
      "Ligado, você cria planos e cobra as empresas hospedadas aqui, com teste grátis e suspensão automática de quem não paga. Empresas que já existem ficam isentas; você escolhe quem passa a pagar. Desligado, os limites dos planos deixam de valer e as empresas suspensas por falta de pagamento são liberadas; nada é cancelado no provedor de pagamento.",
    foraDoMenu: "Não cria porta no menu do CRM: a tela é Cobrança, aqui no Admin.",
  },
  {
    modulo: "login_codex",
    id: "modulo-login-codex",
    rotulo: "Login do Codex por assinatura",
    descricao:
      "Ligado, cada empresa vê em Credenciais o painel para conectar a própria conta do Codex. Desligado por padrão: sem este interruptor nada aparece para as empresas, e a reserva de chamada continua sendo a chave de API da organização.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera um painel em",
    painelEm: "/app/ai/credentials",
  },
  {
    modulo: "setores",
    id: "modulo-setores",
    rotulo: "Setores de atendimento",
    descricao:
      "Ligado, cada empresa ganha na Equipe a aba Setores, para agrupar os atendentes por área, e a aba Atendimento passa a mostrar e filtrar o setor de cada um. A conversa com setor definido vai só para quem atende aquele setor, dentro do horário dele; conversa sem setor continua indo pelo número. Desligado, a aba e a coluna somem e a distribuição volta a ser a de antes; os setores já cadastrados ficam guardados.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera uma aba em",
    painelEm: "/app/team",
  },
  {
    modulo: "avisos",
    id: "modulo-avisos",
    rotulo: "Avisos para a equipe",
    descricao:
      "Ligado, o administrador de cada empresa pode escrever um aviso com título e texto, e ele chega como notificação nos aparelhos da equipe que ativaram as notificações. Desligado, ninguém envia avisos; os já enviados ficam guardados.",
    foraDoMenu:
      "Não cria porta no menu do CRM: por enquanto o aviso é enviado pela API, em /api/v1/avisos.",
  },
  {
    modulo: "conferir_whatsapp",
    id: "modulo-conferir-whatsapp",
    rotulo: "Conferir WhatsApp na prospecção",
    descricao:
      "Ligado, a prospecção pergunta ao WhatsApp, pela conexão por QR da empresa, se cada telefone achado numa busca tem conta, e quem não tem sai da abordagem. A pergunta sai do número da empresa, para todo telefone achado, a qualquer hora; consulta em massa assim pode chamar a atenção do WhatsApp e arriscar o número. Desligado, nada é consultado e a abordagem segue como antes.",
    foraDoMenu: "Não cria porta no menu do CRM: a conferência aparece na lista de empresas em",
    painelEm: "/app/prospecting",
  },
  {
    modulo: "mcp_por_agente",
    id: "modulo-mcp-por-agente",
    rotulo: "Ferramentas externas por agente",
    descricao:
      "Ligado, a tela de cada agente ganha a seção Servidores MCP, para conectar sistemas de terceiros com chave fixa ou com o login de cada cliente, que autoriza a própria conta por um link na conversa. Desligado, a seção some, o agente deixa de usar esses servidores e os links de autorização param de abrir; o que já foi cadastrado fica guardado.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera uma seção na tela de cada agente, em",
    painelEm: "/app/ai/agents",
  },
  {
    modulo: "cold_call",
    id: "modulo-cold-call",
    rotulo: "Cold Call (fila de ligações)",
    descricao:
      "Ligado, cada empresa ganha no CRM a tela Cold Call: um funil próprio, a importação da lista e a ligação para um lead por vez, pelo canal de voz quando ele está pareado ou pelo discador do aparelho. Quem pediu para não ser incomodado, contato pessoal e contato anonimizado não recebem ligação. Desligado, a tela e o menu somem.",
  },
  {
    modulo: "status_whatsapp",
    id: "modulo-status-whatsapp",
    rotulo: "Status do WhatsApp por integração",
    descricao:
      "Ligado, um sistema conectado ao servidor MCP com token de escrita pode publicar uma imagem no Status de um número conectado por QR Code. A imagem sai de verdade e some em 24 horas. Numa lista de contatos, quem pediu para não ser incomodado fica de fora. Para todos os contatos, a conexão precisa guardar o histórico, e quem vê é decidido pelo WhatsApp, inclusive quem pediu para não ser incomodado. Desligado, a ferramenta some.",
    foraDoMenu:
      "Não cria porta no menu do CRM: a publicação é uma ferramenta do servidor MCP, sem tela própria.",
  },
  {
    modulo: "painel_atendimento",
    id: "modulo-painel-atendimento",
    rotulo: "Painel de atendimento",
    descricao:
      "Ligado, cada empresa ganha em Análise a tela Painel de atendimento: quem espera resposta, quem está em atendimento e quem foi atendido hoje, por número, com o que cada pessoa já vê no Inbox. Desligado, a tela e o menu somem, e nenhuma conversa muda.",
  },
  {
    modulo: "reservas_de_lugar",
    id: "modulo-reservas-de-lugar",
    rotulo: "Reservas de lugar",
    descricao:
      "Ligado, cada empresa pode cadastrar na agenda um lugar, como sala, mesa, camarote ou quadra, com capacidade em pessoas, e a reserva passa a escolher o lugar e dizer quantas pessoas vêm. Desligado, ninguém cria lugar novo; os lugares e as reservas que já existem ficam guardados, e reservar em lugar que já existe continua valendo — o serviço com lugar exige lugar na reserva.",
    foraDoMenu:
      "Não cria porta no menu do CRM: o lugar é cadastrado na configuração do serviço, na Agenda, e escolhido ao reservar.",
  },
  {
    modulo: "link_de_pagamento",
    id: "modulo-link-de-pagamento",
    rotulo: "Link de pagamento na conversa",
    descricao:
      "Ligado, cada empresa conecta a própria conta de recebimento e a equipe cobra o cliente dentro da conversa, por link e Pix. Quando ele paga, o sistema confere no meio de pagamento, marca a cobrança como paga e pode levar o negócio para a etapa de ganho. Desligado, ninguém cobra pela conversa e os avisos de pagamento são recusados; o que já foi registrado fica guardado.",
  },
  {
    modulo: "canal_bot",
    id: "modulo-canal-bot",
    rotulo: "Robô de mensagens (@BotFather)",
    descricao:
      "Ligado, cada empresa ganha em Conexões uma aba para conectar um robô criado no @BotFather, colando o token dele. As conversas privadas com o robô chegam ao Inbox e a resposta sai pelo mesmo robô; grupos e campanhas não passam por ele. Desligado, a aba some e ninguém conecta um robô novo; um robô já conectado segue atendendo, e para desconectá-lo basta ligar o módulo de novo.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera uma aba em",
    painelEm: "/app/connections",
  },
  {
    modulo: "canal_webchat",
    id: "modulo-canal-webchat",
    rotulo: "Chat no site",
    descricao:
      "Ligado, cada empresa ganha o chat para colocar na página do próprio site, e as conversas que começam nele chegam ao Inbox. Desligado, o chat não recebe conversas novas; as que já chegaram ficam guardadas.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera uma aba em",
    painelEm: "/app/connections",
  },
  {
    modulo: "campanha_por_email",
    id: "modulo-campanha-por-email",
    rotulo: "Campanha por e-mail (em construção)",
    descricao:
      "Este interruptor ainda não pode ser ligado: a campanha por e-mail guarda o assunto, o corpo e o público, mas esta versão não envia o e-mail nem tem o descadastro e a lista de quem pediu para não receber. Se ele já estiver ligado, dá para desligar: a opção E-mail some da nova campanha e as campanhas já criadas ficam guardadas.",
    foraDoMenu:
      "Não cria porta no menu do CRM: a opção E-mail aparece dentro de Campanhas, ao criar uma nova.",
  },
  {
    modulo: "revisao_por_km",
    id: "modulo-revisao-por-km",
    rotulo: "Revisão por quilometragem",
    descricao:
      "Ligado, o funil que declarar a régua de revisão por quilometragem passa a calcular a data prevista da próxima revisão quando o km do negócio é informado, pelo card, pela API, pelo MCP ou pela resposta do roteiro, e grava essa data no campo de data que o funil escolheu. Desligado, o km continua sendo gravado e nenhuma data é calculada; as datas já gravadas ficam como estão.",
    foraDoMenu:
      "Não cria porta no menu do CRM: a régua é declarada por funil, em pipelines.settings.revisao_por_km, e ainda não há tela para declará-la.",
  },
  {
    modulo: "faturacao_do_negocio",
    id: "modulo-faturacao-do-negocio",
    rotulo: "Faturamento do negócio",
    descricao:
      "Ligado, o negócio ganha a opção Faturar a: o próprio contato ou uma empresa, com razão social, número fiscal e endereço fiscal separado do de entrega. Desligado, a seção some da tela e a API recusa campos de faturamento; os dados já gravados ficam guardados.",
    foraDoMenu:
      "Não cria porta no menu do CRM: a seção aparece no diálogo do negócio e no dossiê, e a API aceita os campos de faturamento.",
  },
  {
    modulo: "menu_de_atendimento",
    id: "modulo-menu-de-atendimento",
    rotulo: "Menu de atendimento sem IA",
    descricao:
      "Ligado, a primeira mensagem de uma conversa sem dono recebe um menu com opções numeradas, escrito pela empresa, e o cliente escolhe por número: a conversa vai para a fila, para uma pessoa ou para um agente de IA, ou recebe um arquivo que já existe. Enquanto o menu espera a escolha, nenhuma resposta é gerada por IA — não há token gasto. Desligado, a entrada continua sendo da IA ou de quem atende, como hoje. A empresa ainda precisa ligar o menu em settings.menu_de_atendimento.ativa.",
    foraDoMenu:
      "Não cria porta no menu do CRM: o menu de atendimento é escrito em settings.menu_de_atendimento e ainda não tem tela de edição.",
  },
  {
    modulo: "agencias",
    id: "modulo-agencias",
    rotulo: "Agências administram clientes",
    descricao:
      "Ligado, a empresa que você habilitar como agência, no painel dela em Empresas, cria as empresas dos clientes dela e entra nelas para administrar, por até uma hora de cada vez e sempre com o nome da agência na auditoria. Só quem é administrador da agência entra, e só nas empresas que a própria agência criou. Desligado, ninguém entra pela agência, as telas somem e as sessões abertas param na hora; as empresas criadas e os vínculos ficam guardados.",
    foraDoMenu:
      "Não cria porta no menu do CRM: a empresa habilitada como agência ganha a tela Organizações clientes, em",
    painelEm: "/app/settings/organizacoes",
  },
  {
    modulo: "catalogo_por_feed",
    id: "modulo-catalogo-por-feed",
    rotulo: "Catálogo sincronizado por feed",
    descricao:
      "Ligado, a tela de Produtos de cada empresa ganha a seção Catálogo por feed, onde se cadastra o endereço do feed que o sistema de estoque da revenda publica. A cada 2 horas o servidor busca esse endereço, cria o produto novo, atualiza preço e estoque do que mudou e desativa o que saiu do feed, sem apagar nada. Desligado, a seção some, nenhum feed é buscado e nada no catálogo muda; os endereços já cadastrados ficam guardados.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera uma seção na tela de Produtos, em",
    painelEm: "/app/products",
  },
  {
    modulo: "loja_integrada",
    id: "modulo-loja-integrada",
    rotulo: "Loja Integrada",
    descricao:
      "Ligado, a tela de conexão entra no hub do CRM e no ⌘K, e a rota de webhook aceita os avisos de pedido da Loja Integrada; pedido criado, pago, enviado ou cancelado vira e atualiza a linha em Pedidos. Desligado, a tela e a porta somem e o webhook responde 404 sem receber nada; a conexão já salva fica guardada para quando o módulo voltar.",
  },
  {
    modulo: "canal_sms",
    id: "modulo-canal-sms",
    rotulo: "Canal de SMS",
    descricao:
      "Ligado, cada empresa ganha em Conexões uma aba para conectar um número de SMS, com a conta e a chave do fornecedor. As mensagens que chegam ao número caem no Inbox, e a resposta sai pelo mesmo número, também pela IA, pelos follow-ups e pelas automações; campanhas não passam por ele. Desligado, a aba some e ninguém conecta um número novo; um número já conectado segue atendendo até a empresa desconectá-lo.",
    foraDoMenu: "Não cria porta no menu do CRM: ele libera uma aba em",
    painelEm: "/app/connections",
  },
  {
    modulo: "yampi",
    id: "modulo-yampi",
    rotulo: "Conector nativo Yampi",
    descricao:
      "Ligado, libera a tela de integração da Yampi, o receptor de webhooks e os gatilhos de pedidos, PIX pendente, pagamento recusado, rastreio e carrinho abandonado nas automações. Desligado, quem não usa Yampi não vê a tela nem os gatilhos, e o receptor recusa webhooks com 404.",
  },
  {
    modulo: "ramais",
    id: "modulo-ramais",
    rotulo: "Ramal por pessoa",
    descricao:
      "Ligado, cada pessoa cadastra o ramal que tem no PABX da empresa e passa a atender e ligar pelo CRM, no navegador. Precisa da telefonia (Asterisk) instalada e no ar. Desligado, a opção some das telas e os ramais são retirados do Asterisk; o que foi cadastrado continua guardado.",
    foraDoMenu:
      "Não tem página própria: cada pessoa usa Meu ramal no Perfil, e o administrador cuida da equipe em",
    painelEm: "/app/settings/voip-trunk",
  },
];

/**
 * ONDE O MÓDULO APARECE — a frase que faltava na tela do interruptor.
 *
 * O defeito: quem administra a instalação ligava um módulo aqui, ia ao CRM, não
 * achava nada e concluía que o interruptor não funcionou. Às vezes com razão
 * (dois módulos não criam porta nenhuma no menu do CRM), às vezes sem — a porta
 * existia, dentro de Configurações, onde ninguém procurou.
 *
 * O caminho é LIDO DO MENU (`ondeOModuloAparece`), nunca escrito aqui: uma
 * segunda lista de endereços divergiria na primeira tela que mudasse de grupo, e
 * a tela passaria a mandar o operador para o lugar errado com ar de certeza.
 */
function OndeAparece({
  modulo,
  ligado,
  foraDoMenu,
  painelEm,
}: {
  modulo: ModuloPorFlag;
  ligado: boolean;
  /** JÁ TRADUZIDO por quem chama — ver o comentário no sítio da chamada. */
  foraDoMenu?: string;
  /** `href` da tela que hospeda o painel; o caminho até ela é derivado aqui. */
  painelEm?: string;
}) {
  const t = useT();
  const portas = ondeOModuloAparece(modulo);

  // Sem porta E sem texto declarado é o único estado que a tela não sabe narrar;
  // aí ela cala, em vez de inventar um caminho e mandar o operador procurar no
  // lugar errado. O invariante de `tests/unit/porta-do-modulo-ligado.test.tsx`
  // reprova esse estado na raiz, para nenhum módulo novo chegar assim.
  if (portas.length === 0) {
    if (!foraDoMenu) return null;
    const painel = painelEm ? caminhoDaPorta(painelEm) : null;
    return (
      <p className="text-sm wrap-anywhere text-text-muted">
        {foraDoMenu}
        {painel ? (
          <>
            {" "}
            <span className="font-medium text-text">
              {t(painel.grupo)} › {painel.hub ? <>{t(painel.hub)} › </> : null}
              {t(painel.label)}
            </span>
            .
          </>
        ) : null}
      </p>
    );
  }

  return (
    <p className="text-sm wrap-anywhere text-text-muted">
      {t(ligado ? "Aparece no menu em:" : "Ao ligar, aparece no menu em:")}{" "}
      {portas.map((porta, i) => (
        <span key={porta.href}>
          {i > 0 && ", "}
          <span className="font-medium text-text">
            {/*
              O PASSO DO HUB aparece quando a porta não sobe ao menu lateral — e ele é o conserto
              do relato "liguei e não aparece no CRM": sem ele o texto dizia "CRM › Empresas" e
              mandava procurar no menu diário, onde a porta não está.

              Cada passo passa por `t()` no SÍTIO, sobre o campo do parâmetro de iteração: é a
              forma que a catraca do espanhol resolve. Um array de passos com `t(passo)` seria
              reprovado como "parâmetro livre".
            */}
            {/* Portas vizinhas dividem o caminho: ele aparece uma vez, na primeira. */}
            {i > 0 &&
            portas[i - 1]!.grupo === porta.grupo &&
            portas[i - 1]!.hub === porta.hub ? null : (
              <>
                {t(porta.grupo)} › {porta.hub ? <>{t(porta.hub)} › </> : null}
              </>
            )}
            {t(porta.label)}
          </span>
        </span>
      ))}
    </p>
  );
}

export function FormularioDeModulos({
  ligados,
  escondidos,
  suspensasPorCobranca,
  numerosNoTimeHumano = 0,
  resumos = {},
}: {
  ligados: readonly ModuloOpcional[];
  /** Módulos que ainda não se ligam nesta versão e estão desligados: ficam sem interruptor. */
  escondidos: readonly ModuloOpcional[];
  /** Spec da cobrança §7(h): quantas o desligar libera. `null` = a contagem falhou. */
  suspensasPorCobranca: number | null;
  /** Números que a IA atende hoje e passam a tocar só na equipe ao ligar "Ramal por pessoa". */
  numerosNoTimeHumano?: number | null;
  /**
   * A linha curta de cada módulo, já traduzida: é o `oQueFaz` do catálogo de
   * recursos, o mesmo que a empresa lê. Vem da página para o catálogo inteiro
   * não ir ao navegador. Sem ela, vale a descrição completa.
   */
  resumos?: Partial<Record<ModuloOpcional, string>>;
}) {
  const t = useT();
  const [estado, setEstado] = useState<ReadonlySet<ModuloOpcional>>(new Set(ligados));
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();
  const [busca, setBusca] = useState("");
  const [situacao, setSituacao] = useState<"ligados" | "desligados" | undefined>(undefined);

  const semAcento = (texto: string) =>
    texto
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const procurado = semAcento(busca.trim());
  const oferecidos = MODULOS_NA_TELA.filter((m) => !escondidos.includes(m.modulo));
  const visiveis = oferecidos.filter(
    (m) =>
      (situacao === undefined || estado.has(m.modulo) === (situacao === "ligados")) &&
      (procurado === "" || semAcento(`${t(m.rotulo)} ${t(m.descricao)}`).includes(procurado)),
  );

  function trocar(modulo: ModuloPorFlag, valor: boolean) {
    setErro(null);
    const alternar = (ligar: boolean) =>
      setEstado((atual) => {
        const proximo = new Set(atual);
        if (ligar) proximo.add(modulo);
        else proximo.delete(modulo);
        return proximo;
      });
    alternar(valor);
    startTransition(async () => {
      const r = await updateModuloDaInstalacao({ modulo, ligado: valor });
      if (!r.ok) {
        alternar(!valor);
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : r.error === "liberacao_falhou"
                ? "A cobrança continua ligada: não deu para liberar as empresas suspensas por falta de pagamento, e nada foi mudado. Tente desligar de novo em instantes."
                : "Não deu para salvar. Tente de novo em instantes.",
          ),
        );
      }
    });
  }

  return (
    <div className="space-y-4">
      <BarraDeFiltros
        onLimpar={
          (busca !== "" || situacao !== undefined) &&
          (() => {
            setBusca("");
            setSituacao(undefined);
          })
        }
      >
        <Input
          type="search"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder={t("Buscar módulo")}
          aria-label={t("Buscar módulo")}
          className="sm:w-72"
        />
        <FiltroDeLista
          rotulo={t("Filtrar por situação")}
          todos={t("Todos os módulos")}
          valor={situacao}
          opcoes={[
            { valor: "ligados", rotulo: t("Ligados") },
            { valor: "desligados", rotulo: t("Desligados") },
          ]}
          onTrocar={setSituacao}
        />
        <p className="text-sm text-text-muted sm:ml-auto" aria-live="polite">
          {t("{ligados} de {total} ligados")
            .replace("{ligados}", String(oferecidos.filter((m) => estado.has(m.modulo)).length))
            .replace("{total}", String(oferecidos.length))}
        </p>
      </BarraDeFiltros>

      {erro && (
        <p className="text-sm text-error-fg" role="alert">
          {erro}
        </p>
      )}

      <GrupoDeAjustes>
        {visiveis.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-text-muted">
            {t("Nenhum módulo com esse filtro.")}
          </p>
        ) : null}
        {visiveis.map((m) => (
          <LinhaDeAjuste
            key={m.modulo}
            id={m.modulo}
            rotulo={t(m.rotulo)}
            htmlFor={m.id}
            descricao={resumos[m.modulo] ?? t(m.descricao)}
            controle={
              <Switch
                id={m.id}
                checked={estado.has(m.modulo)}
                onCheckedChange={(valor) => trocar(m.modulo, valor)}
                disabled={pendente}
                aria-label={t(m.rotulo)}
              />
            }
          >
            <OndeAparece
              modulo={m.modulo}
              ligado={estado.has(m.modulo)}
              /* Traduzido AQUI, e não dentro de `OndeAparece`: a catraca do
                 espanhol recusa `t()` sobre parâmetro de função (seria dado de
                 runtime, que não está em dicionário nenhum) e aceita
                 `t(m.campo)` sobre a linha do módulo — a mesma forma de
                 `t(m.descricao)`, logo acima. O componente recebe texto pronto. */
              foraDoMenu={m.foraDoMenu ? t(m.foraDoMenu) : undefined}
              painelEm={m.painelEm}
            />
            {resumos[m.modulo] ? (
              <details className="text-sm text-text-muted">
                <summary className="w-fit cursor-pointer rounded-sm text-accent hover:underline">
                  {t("O que muda ao ligar e desligar")}
                </summary>
                <p className="max-w-3xl pt-1">{t(m.descricao)}</p>
              </details>
            ) : null}
            {m.modulo === "cobranca" && estado.has("cobranca") && suspensasPorCobranca !== 0 && (
              <p className="text-sm text-warning-fg">
                {suspensasPorCobranca === null
                  ? t(
                      "Não deu para contar as empresas suspensas por falta de pagamento. Desligar libera todas.",
                    )
                  : `${t("Empresas suspensas por falta de pagamento que serão liberadas ao desligar:")} ${suspensasPorCobranca}`}
              </p>
            )}
            {m.modulo === "ramais" && !estado.has("ramais") && numerosNoTimeHumano !== 0 && (
              <p className="text-sm text-warning-fg">
                {t(
                  'Ao ligar, a IA deixa de atender os números em "Time humano": eles passam a tocar só na equipe. Para manter a IA, mude o modo em Conexões › Telefonia.',
                )}
                {numerosNoTimeHumano === null
                  ? null
                  : ` ${t("Números nesse modo:")} ${numerosNoTimeHumano}`}
              </p>
            )}
          </LinhaDeAjuste>
        ))}
      </GrupoDeAjustes>
    </div>
  );
}
