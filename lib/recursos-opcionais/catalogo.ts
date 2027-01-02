/**
 * OS RECURSOS OPCIONAIS — a lista única de tudo que se liga e desliga.
 *
 * ─── O defeito que ela fecha ────────────────────────────────────────────────
 *
 * Pedido do mantenedor (doc 73, desenho no doc 80): "estamos acumulando muitas
 * coisas opcionais e até agora não entendi onde ficam os lugares para
 * ativar/desativar". Não existia um lugar que as juntasse: os módulos do
 * servidor moravam numa tela chamada "Comportamento", as chaves de cada empresa
 * em pelo menos nove telas, e as que dependem do servidor em tela nenhuma.
 *
 * ─── O que esta lista É, e o que ela NÃO é ──────────────────────────────────
 *
 * É o MAPA: o que cada recurso faz, quem decide, o padrão, onde se liga e, onde
 * dá para ler, se está ligado. As duas telas que a projetam
 * (`/admin/sistema` e `/app/settings/recursos`) só mostram e levam até lá.
 *
 * NÃO é um segundo caminho de escrita. Quem liga continua sendo a tela do
 * assunto (`href`); duas telas gravando a mesma chave acabariam discordando.
 *
 * ─── Por que ninguém esquece de pôr um recurso aqui ─────────────────────────
 *
 * Os módulos da instalação saem DIRETO de `MODULOS_OPCIONAIS`: o texto de cada
 * um é um `Record<ModuloOpcional, …>`, então módulo novo sem texto não compila.
 * E `tests/unit/recursos-opcionais-catalogo.test.ts` reprova porta com
 * `modulo:`/`capacidade:` no menu que não esteja aqui — o mesmo mecanismo que
 * impede tela sem porta.
 *
 * Os textos são a CHAVE em português do dicionário (`lib/i18n/dicionario.ts`);
 * quem desenha passa por `t()`/`traduzir()`.
 */
import { type Role, visibilidadeRestritaAoAtendente } from "@/lib/auth/types";
import { MODULOS_AINDA_NAO_LIGAVEIS, MODULOS_OPCIONAIS, MODULOS_OPCIONAIS_POR_FLAG, MODULOS_SO_DA_INSTALACAO, type ModuloOpcional } from "@/lib/instalacao/modulos";
import { moduloDoCatalogo } from "@/lib/modulos/catalogo";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import { vendaPeloCanalLigada } from "@/lib/conversoes/venda-pelo-canal";
import { bloqueioDeChamadasLigado } from "@/lib/organizacao/bloqueio-de-chamadas";
import { lerConfigDoJev } from "@/lib/ai/decisao/config";
import { capacidadesLigadas, type CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { assumirPreencheCarteira, conversaFicaComQuemAtendeu } from "@/lib/schemas/routing";
import { avisoDeQuemAtende } from "@/lib/atendimento/aviso-de-quem-atende";
import { configAssinatura } from "@/lib/messaging/assinatura";
import { regraDaOrganizacao } from "@/lib/agenda/colegas-na-agenda";

/** Quem decide: o servidor inteiro, a empresa, cada agente, ou o arquivo do servidor. */
export type NivelDoRecurso = "instalacao" | "organizacao" | "agente" | "servidor";

/**
 * `varia`: vale por número, etapa ou agente — não há um "ligado" da empresa.
 * `nao_verificado`: o estado mora na tela do recurso e esta lista não o lê. Vale
 * para a EMPRESA; recurso do servidor não pode usá-lo (ver `RecursoOpcional`).
 * `sem_resposta`: configurado, mas o serviço de fora não respondeu agora.
 * `nao_lido`: a leitura falhou agora. Nunca vira "desligado" — "não sei"
 * disfarçado de "desligado" faz procurar um interruptor quando o problema é o banco.
 */
export type EstadoDoRecurso =
  | "ligado"
  | "desligado"
  | "varia"
  | "nao_verificado"
  | "nao_lido"
  | "sem_resposta";

/** O que um detector de servidor responde. `null` = a leitura falhou. */
export type DeteccaoDoServidor = boolean | "sem_resposta" | null;

export type QuemDecide = "dono_do_servidor" | "admin" | "manager";

/** O que as leituras precisam. `null` = aquela fonte não respondeu. */
export interface FontesDeEstado {
  modulos: readonly ModuloOpcional[] | null;
  /** `organizations.settings` da empresa ativa. */
  settings: Record<string, unknown> | null;
  /** Detecção dos recursos do servidor, por `id`. Ausente/`null` = não detectado. */
  servidor: Readonly<Record<string, DeteccaoDoServidor>>;
  /**
   * A telefonia está em uso NESTA organização (#1290) — o mesmo sinal que decide
   * o item Chamadas no menu (`lib/telefonia/em-uso.ts`): o tronco SIP salvo.
   * `null` = não lido. Booleano porque a leitura compartilhada falha fechada e
   * não distingue "desligada" de "não li" — igual a `modulosLigados()`.
   */
  telefonia: boolean | null;
}

/**
 * A REGRA DE TODO RECURSO DO SERVIDOR (`nivel: "servidor"`), cobrada em
 * `tests/unit/recursos-opcionais-catalogo.test.ts`:
 *
 *   1. tem detector (`peloServidor` aqui + `detectar` em `estado.ts`). "Não dá
 *      para ver daqui" não é estado: ou o app lê, ou o recurso não entra na lista;
 *   2. diz como ligar por UM de dois caminhos: `href`, a tela que configura, ou
 *      `variaveis`, os nomes que vão no ambiente do app. Sem nenhum dos dois, só
 *      quem escreveu o código saberia ligar;
 *   3. `comoLigar` completa o caminho, e não supõe por onde o sistema foi
 *      instalado: kit, Portainer e Coolify leem a mesma linha.
 */
export interface RecursoOpcional {
  id: string;
  nome: string;
  oQueFaz: string;
  nivel: NivelDoRecurso;
  padrao: "ligado" | "desligado" | "varia";
  quemDecide: QuemDecide;
  /** Onde se liga. `null` = não há tela (só o arquivo do servidor). */
  href: string | null;
  /** O módulo da instalação — o próprio (nível instalação) ou o que o recurso exige. */
  modulo?: ModuloOpcional;
  capacidade?: CapacidadeDaOrganizacao;
  /** Só `servidor`: o que fazer, em uma linha. */
  comoLigar?: string;
  /** Só `servidor`: as variáveis de ambiente que o ligam. Nomes, nunca valores. */
  variaveis?: readonly string[];
  ler?: (f: FontesDeEstado) => EstadoDoRecurso;
}

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

const varia = (): EstadoDoRecurso => "varia";

/** Leitura de uma chave de `organizations.settings`. Nunca lança (quem chama embrulha). */
function peloSettings(ligado: (s: Record<string, unknown>) => boolean) {
  return (f: FontesDeEstado): EstadoDoRecurso =>
    f.settings === null ? "nao_lido" : ligado(f.settings) ? "ligado" : "desligado";
}

function peloServidor(id: string) {
  return (f: FontesDeEstado): EstadoDoRecurso => {
    const v = f.servidor[id];
    if (v === "sem_resposta") return v;
    return v === true ? "ligado" : v === false ? "desligado" : "nao_lido";
  };
}

/** Nome e linha de cada módulo. `Record` exaustivo: módulo novo sem texto não compila. */
const TEXTO_DO_MODULO: Record<ModuloOpcional, { nome: string; oQueFaz: string }> = {
  banco_externo: {
    nome: "Banco de dados externo",
    oQueFaz: "O agente consulta o banco de outro sistema da empresa, como um ERP ou outro CRM.",
  },
  fluxos_atendimento: {
    nome: "Fluxos de atendimento",
    oQueFaz: "A IA conduz um roteiro de perguntas na conversa e grava as respostas na ficha do cliente.",
  },
  propostas: {
    nome: "Propostas comerciais",
    oQueFaz: "A IA monta a proposta pelos modelos da empresa e o PDF sai pelo WhatsApp.",
  },
  crm_b2b: {
    nome: "Empresas e pessoas (venda para empresas)",
    oQueFaz: "Cadastro de empresas por CNPJ, das pessoas que decidem nelas e importação de planilha.",
  },
  cadencias: { nome: "Cadências de e-mail", oQueFaz: "Sequências de e-mail opcionais por negócio, com descadastro e rastreio autorizado." },
  honorarios: {
    nome: "Honorários",
    oQueFaz: "Contratos de honorários com parcelas e o controle do que já foi pago.",
  },
  // #1907 item 4 — a linha do catálogo de recursos opcionais (#1876): a
  // comanda, o caixa e as comissões. Módulo de tabela, então o `href` do mapa
  // (`MODULOS_OPCIONAIS_POR_FLAG`) já aponta para `/admin/modulos`.
  financeiro: {
    nome: "Comandas",
    oQueFaz: "A comanda do atendimento: itens, forma de pagamento, comissões e fidelidade.",
  },
  catalogo_servicos: {
    nome: "Catálogo de serviços",
    oQueFaz: "Itens do catálogo que são serviço, com variações, prazo e sinal — e o agente responde com esses valores.",
  },
  lista_de_espera: {
    nome: "Lista de espera da agenda",
    oQueFaz: "Quando um horário abre, a vaga é oferecida a uma pessoa por vez, entre quem aceitou ser avisado.",
  },
  feegow: {
    nome: "Feegow",
    oQueFaz: "Consulta horários e marca consultas particulares na agenda Feegow.",
  },
  amigo: {
    nome: "Amigo (sistema de clínicas)",
    oQueFaz: "A agenda passa a usar o sistema de clínicas Amigo: pacientes, vagas e consultas vêm de lá, e a IA marca pelo Amigo.",
  },
  studio: { nome: "Assistente do CRM", oQueFaz: "Oferece a conversa flutuante, o Studio visual e a IA nos editores de follow-up e automação." },
  hotelaria: {
    nome: "Hotelaria (hotéis, resorts e pousadas)",
    oQueFaz: "Reservas de qualquer sistema de hotel chegam por webhook ou API: o hóspede vira contato, a reserva entra no funil e a jornada anda pelas automações.",
  },
  trabalhadores: {
    nome: "Trabalhadores de IA",
    oQueFaz: "Uma equipe de IA que lê as conversas, mostra o que encontrou com provas e prepara melhorias para alguém aprovar.",
  },
  ouvidoria: {
    nome: "Ouvidoria",
    oQueFaz: "Reclamações, denúncias, elogios e sugestões com protocolo próprio, lidas só por administradores e fora do funil.",
  },
  cobranca: {
    nome: "Cobrança dos seus clientes",
    oQueFaz: "Você cria planos e cobra as empresas desta instalação, com teste grátis e suspensão de quem não paga. Quem já existe fica isento até você escolher.",
  },
  login_codex: {
    nome: "Login do Codex por assinatura",
    oQueFaz:
      "Conecta a assinatura do ChatGPT (o mesmo login do Codex): cada empresa conecta a própria conta, em Credenciais, com a chave de API da mesma empresa como reserva. Desligado por padrão.",
  },
  setores: {
    nome: "Setores de atendimento",
    oQueFaz:
      "Agrupa os atendentes da Equipe por área e distribui as conversas que têm setor definido entre quem atende aquela área, dentro do horário do setor. Conversa sem setor continua indo pelo número, como antes.",
  },
  avisos: {
    nome: "Avisos para a equipe",
    oQueFaz: "O administrador da empresa escreve um aviso e ele chega como notificação nos aparelhos da equipe.",
  },  conferir_whatsapp: {
    nome: "Conferir WhatsApp na prospecção",
    oQueFaz: "Antes de abordar, pergunta ao WhatsApp se o telefone da empresa achada tem conta, e tira da abordagem quem não tem.",
  },
  mcp_por_agente: {
    nome: "Ferramentas externas por agente",
    oQueFaz:
      "Cada agente conecta os próprios servidores de ferramentas externas, e o cliente pode autorizar, pela conversa, o acesso à conta dele num sistema de terceiro.",
  },
  cold_call: {
    nome: "Cold Call (fila de ligações)",
    oQueFaz: "Uma fila para ligar para uma lista de leads, um por vez, com roteiro e o resultado de cada ligação movendo o lead no funil.",
  },
  status_whatsapp: {
    nome: "Status do WhatsApp por integração",
    oQueFaz: "Publica uma imagem no Status de um número conectado por QR Code, a pedido de um sistema conectado ao servidor MCP, para uma lista de contatos ou para todos.",
  },
  painel_atendimento: {
    nome: "Painel de atendimento",
    oQueFaz: "Uma tela com três colunas, por número: quem espera resposta, quem está em atendimento e quem foi atendido hoje.",
  },
  reservas_de_lugar: {
    nome: "Reservas de lugar",
    oQueFaz: "A agenda reserva um lugar, como sala, mesa, camarote ou quadra, com capacidade em pessoas, e a reserva escolhe qual lugar.",
  },
  link_de_pagamento: {
    nome: "Link de pagamento na conversa",
    oQueFaz:
      "Cada empresa conecta a conta em que recebe e a equipe cobra o cliente dentro da conversa, por link e Pix; quando ele paga, o sistema confere no meio de pagamento, marca a cobrança como paga e pode fechar o negócio.",
  },
  canal_bot: {
    nome: "Robô de mensagens (@BotFather)",
    oQueFaz: "Cada empresa conecta em Conexões um robô criado no @BotFather, e as conversas privadas com ele chegam ao Inbox.",
  },
  canal_webchat: {
    nome: "Chat no site",
    oQueFaz: "Cada empresa cola um chat na página do próprio site, e as conversas que começam nele chegam ao Inbox.",
  },
  campanha_por_email: {
    nome: "Campanha por e-mail (em construção)",
    oQueFaz: "A base da campanha por e-mail: assunto, corpo e público. Ainda não pode ser ligada, porque falta o envio com descadastro.",
  },
  revisao_por_km: {
    nome: "Revisão por quilometragem",
    oQueFaz: "O km informado no negócio vira a data prevista da próxima revisão, no campo de data que o funil escolheu.",
  },
  faturacao_do_negocio: {
    nome: "Faturamento do negócio",
    oQueFaz: "O negócio registra para quem a venda é faturada: o próprio contato ou uma empresa, com razão social, número fiscal e endereço fiscal.",
  },
  agencias: {
    nome: "Agências administram clientes",
    oQueFaz: "Uma empresa-agência cria as empresas dos clientes dela e entra nelas para administrar, sem login separado em cada uma; tudo o que faz lá fica registrado com o nome da agência.",
  },
  catalogo_por_feed: {
    nome: "Catálogo sincronizado por feed",
    oQueFaz:
      "O catálogo acompanha sozinho o feed que o sistema de estoque da revenda publica: a cada 2 horas cria, atualiza e desativa produtos, sem apagar nenhum.",
  },
  canal_sms: {
    nome: "Canal de SMS",
    oQueFaz: "Cada empresa conecta em Conexões um número de SMS, e as mensagens dele chegam ao Inbox e são respondidas pelo mesmo número.",
  },
  menu_de_atendimento: {
    nome: "Menu de atendimento sem IA",
    oQueFaz: "A primeira mensagem recebe um menu com opções numeradas e o cliente escolhe por número — fila, pessoa, agente de IA ou arquivo —, e nenhuma resposta é gerada por IA antes da escolha.",
  },
  loja_integrada: {
    nome: "Loja Integrada",
    oQueFaz: "Os pedidos da Loja Integrada entram no CRM e mudam de status quando a loja avisa que foram pagos, enviados ou cancelados.",
  },
  yampi: {
    nome: "Conector nativo Yampi",
    oQueFaz:
      "Recebe webhooks da Yampi (pedidos, PIX pendente, pagamento recusado, rastreio e carrinho abandonado) e dispara automações no CRM e WhatsApp.",
  },
};

/**
 * Onde a EMPRESA usa o módulo: a primeira porta do menu que o declara. Lido do
 * menu, e não escrito aqui, para não haver segunda lista de endereços.
 */
export function portaDoModuloNaEmpresa(modulo: ModuloOpcional): { href: string; minRole?: Role } | null {
  const porta = (NAV_CATALOG as readonly NavMetadata[]).find((d) => d.modulo === modulo);
  return porta ? { href: porta.href, minRole: porta.minRole } : null;
}

const porFlag = (modulo: ModuloOpcional) => (MODULOS_OPCIONAIS_POR_FLAG as readonly ModuloOpcional[]).includes(modulo);

/** Módulo de tabela (ADR-0002) fora de `CATALOGO_DE_MODULOS` não se instala ainda
 * (`instalarModulo` o recusa): a linha mandaria a `/admin/modulos`, onde ele não está.
 * A linha volta sozinha quando o slug entra no catálogo. */
function moduloTemLinha(modulo: ModuloOpcional): boolean {
  return porFlag(modulo) || moduloDoCatalogo(modulo) !== undefined;
}

const MODULOS: RecursoOpcional[] = MODULOS_OPCIONAIS.filter(moduloTemLinha).map((modulo) => ({
  id: `modulo:${modulo}`,
  ...TEXTO_DO_MODULO[modulo],
  nivel: "instalacao" as const,
  padrao: "desligado" as const,
  quemDecide: "dono_do_servidor" as const,
  // Módulo por chave liga em /admin/sistema; módulo de tabela (ADR-0002) se instala em /admin/modulos.
  href: porFlag(modulo) ? "/admin/sistema" : "/admin/modulos",
  modulo,
  ler: (f: FontesDeEstado): EstadoDoRecurso =>
    f.modulos === null ? "nao_lido" : f.modulos.includes(modulo) ? "ligado" : "desligado",
}));

const DA_INSTALACAO: RecursoOpcional[] = [
  {
    id: "orcamento_de_ia",
    nome: "Proteção de gasto de IA",
    oQueFaz: "Decide o que acontece quando uma empresa passa do teto de gasto de IA.",
    nivel: "instalacao",
    padrao: "ligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/sistema",
  },
  {
    id: "assinatura_no_webhook",
    nome: "Exigir assinatura nas entregas do canal",
    oQueFaz: "Recusa a entrega de mensagem do WhatsApp que não vier assinada.",
    nivel: "instalacao",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/sistema",
  },
  {
    id: "divulgacao_de_pagamento",
    nome: "Divulgação de pagamento no atendimento",
    oQueFaz: "Acrescenta o texto de divulgação à primeira mensagem, ou bloqueia o envio sem ele.",
    nivel: "instalacao",
    padrao: "ligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/sistema",
  },
  {
    id: "promessa_semantica",
    nome: "Conferência de promessa antes de enviar",
    oQueFaz: "Cada envio da IA é conferido para não prometer o que a empresa não cumpre.",
    nivel: "instalacao",
    padrao: "ligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/sistema",
  },
  {
    id: "cadastro",
    nome: "Quem pode criar conta",
    oQueFaz: "Cadastro aberto, só por convite ou com aprovação.",
    nivel: "instalacao",
    padrao: "ligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/cadastro",
  },
  {
    id: "destinos_internos",
    nome: "Destinos internos",
    oQueFaz: "Libera endereços da rede interna, como um modelo de IA rodando na própria máquina.",
    nivel: "instalacao",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/destinos-internos",
  },
];

const DO_SERVIDOR: RecursoOpcional[] = [
  {
    id: "email",
    nome: "E-mail",
    oQueFaz: "Sem ele não sai convite de equipe, recuperação de senha nem entrega de dados da LGPD.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/email",
    comoLigar: "Cadastre o servidor de e-mail ou o serviço externo na tela de E-mail.",
    ler: peloServidor("email"),
  },
  {
    id: "google_agenda",
    nome: "Google Agenda",
    oQueFaz: "Cada pessoa conecta a própria agenda do Google na Agenda.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/google",
    comoLigar: "Cadastre o app do Google na tela Google Agenda.",
    ler: peloServidor("google_agenda"),
  },
  {
    id: "microsoft_agenda",
    nome: "Agenda do Outlook",
    oQueFaz: "Cada pessoa conecta a própria agenda do Outlook, e o horário ocupado lá não é oferecido aqui.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/microsoft",
    comoLigar: "Cadastre o aplicativo da Microsoft na tela Agenda do Outlook.",
    ler: peloServidor("microsoft_agenda"),
  },
  {
    id: "meta",
    nome: "API Oficial da Meta",
    oQueFaz: "Permite conectar números pela API oficial do WhatsApp.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/meta",
    comoLigar: "Cadastre o app da Meta na tela API Oficial (Meta).",
    ler: peloServidor("meta"),
  },
  {
    id: "graph_parceiro",
    nome: "WhatsApp oficial por parceiro",
    oQueFaz: "Um segundo fornecedor de WhatsApp oficial, numa aba própria em Conexões.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar: "A variável e o passo a passo estão no bloco do parceiro, no arquivo .env.example.",
    ler: peloServidor("graph_parceiro"),
  },
  {
    id: "whatsapp_qr_hospedado",
    nome: "WhatsApp por QR em provedor hospedado",
    oQueFaz:
      "Conectar o WhatsApp por QR Code numa instância fora da VPS. Os dados da conversa passam por servidor de terceiro: a instância do WhatsApp roda no provedor hospedado, fora da VPS.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar:
      "No arquivo de ambiente do servidor, ligue o canal de QR hospedado (bloco dele no .env.example) e reinicie o app. Sem isso o canal não existe; a conexão pela tela entra na próxima fatia.",
    ler: peloServidor("whatsapp_qr_hospedado"),
  },
  {
    id: "voz_whatsapp",
    nome: "Chamada de voz pelo WhatsApp",
    oQueFaz: "Fazer e receber chamada de voz pelo número. Depois, cada empresa aceita o risco e liga.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar: "Precisa do serviço de voz no ar, que sobe com voz em COMPOSE_PROFILES.",
    variaveis: ["WACALLS_API_BASE_URL", "WACALLS_API_TOKEN"],
    ler: peloServidor("voz_whatsapp"),
  },
  {
    // Liga, desliga e troca de endereço na própria linha de `/admin/sistema`
    // (`lib/video/servidor.ts`); `JITSI_SERVER_URL` no `.env` é só o piso.
    id: "videochamada_jitsi",
    nome: "Videochamada (Jitsi Meet)",
    oQueFaz:
      "O botão Vídeo da conversa abre uma sala, e o contato entra pelo link, sem instalar nada.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: "/admin/sistema",
    ler: peloServidor("videochamada_jitsi"),
  },
  {
    id: "telefonia_sip",
    nome: "Telefonia por SIP",
    oQueFaz: "Atender e ligar por telefone de verdade, com agente de voz.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar:
      "Precisa do Asterisk no ar, que sobe com telefonia em COMPOSE_PROFILES. Depois, cada empresa cadastra a linha em Configurações › Trunk SIP.",
    variaveis: ["ARI_URL", "ARI_USERNAME", "ARI_PASSWORD"],
    ler: peloServidor("telefonia_sip"),
  },
  {
    id: "nuvemshop",
    nome: "Nuvemshop",
    oQueFaz: "Conecta a loja Nuvemshop da empresa: pedidos e clientes.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar: "Os valores vêm do aplicativo criado no painel de parceiros da Nuvemshop.",
    variaveis: ["NUVEMSHOP_APP_ID", "NUVEMSHOP_CLIENT_ID", "NUVEMSHOP_CLIENT_SECRET"],
    ler: peloServidor("nuvemshop"),
  },
  {
    id: "google_ads",
    nome: "Google Ads",
    oQueFaz: "Permite às empresas devolver a venda ao anúncio do Google.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar: "Os valores vêm do Google Cloud e da conta de administrador do Google Ads.",
    variaveis: ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_OAUTH_CLIENT_ID", "GOOGLE_ADS_OAUTH_CLIENT_SECRET"],
    ler: peloServidor("google_ads"),
  },
  {
    id: "web_push",
    nome: "Notificação com a aba fechada",
    oQueFaz: "Os alertas chegam na bandeja do computador mesmo com o sistema fechado.",
    nivel: "servidor",
    padrao: "ligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar:
      "Só funciona em endereço com https. Gere o par de chaves uma vez com: npx web-push generate-vapid-keys. Quem instalou pelo kit não precisa gerar: rode bash hostgator-setup-kit/update.sh. Depois, cada pessoa ativa em Configurações › Notificações.",
    variaveis: ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"],
    ler: peloServidor("web_push"),
  },
  {
    id: "transcricao",
    nome: "Transcrição de áudio por outro serviço",
    oQueFaz: "Manda a transcrição dos áudios para um serviço compatível que você escolher.",
    nivel: "servidor",
    padrao: "desligado",
    quemDecide: "dono_do_servidor",
    href: null,
    comoLigar: "Aponte para um serviço compatível com a API de áudio da OpenAI.",
    variaveis: ["TRANSCRIPTION_BASE_URL", "TRANSCRIPTION_API_KEY", "TRANSCRIPTION_MODEL"],
    ler: peloServidor("transcricao"),
  },
];

const DA_EMPRESA: RecursoOpcional[] = [
  {
    id: "assistente_da_empresa",
    nome: "Assistente do CRM nesta empresa",
    oQueFaz: "Habilita o Studio visual e a IA nos editores de follow-up e automação.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/tenant",
    modulo: "studio",
    capacidade: "assistente_do_crm",
    ler: (f) => {
      if (f.settings === null || f.modulos === null) return "nao_lido";
      return capacidadesLigadas(f.settings, f.modulos).includes("assistente_do_crm") ? "ligado" : "desligado";
    },
  },
  // `href: null` até a tela de configuração da hotelaria existir (T6 do plano
  // docs/superpowers/plans/2026-12-03-hotelaria.md, `/app/settings/hotelaria`):
  // link para tela que não existe é o defeito que o catálogo proíbe.
  { id: "hotelaria_da_empresa", nome: "Hotelaria da empresa", oQueFaz: "Esta empresa recebe reservas de hotéis, resorts ou pousadas. Desligada, nenhuma tela, gatilho ou ferramenta da IA de hotelaria aparece para ela.", nivel: "organizacao", padrao: "desligado", quemDecide: "admin", href: "/app/settings/hotelaria", modulo: "hotelaria", capacidade: "hotelaria", ler: (f) => f.settings === null || f.modulos === null ? "nao_lido" : capacidadesLigadas(f.settings, f.modulos).includes("hotelaria") ? "ligado" : "desligado" },
  { id: "trabalhadores_da_empresa", nome: "Trabalhadores de IA da empresa", oQueFaz: "Esta empresa usa a equipe de IA. Desligada, nenhuma tela dela aparece e nenhuma conversa é lida.", nivel: "organizacao", padrao: "desligado", quemDecide: "admin", href: "/app/settings/trabalhadores", modulo: "trabalhadores", capacidade: "trabalhadores", ler: (f) => f.settings === null || f.modulos === null ? "nao_lido" : capacidadesLigadas(f.settings, f.modulos).includes("trabalhadores") ? "ligado" : "desligado" },
  { id: "cadencias_da_empresa", nome: "Cadências de e-mail da empresa", oQueFaz: "Sequências opcionais com inscrição manual e descadastro, usando o e-mail da instalação.", nivel: "organizacao", padrao: "desligado", quemDecide: "admin", href: "/app/settings/cadencias", modulo: "cadencias", capacidade: "cadencias", ler: (f) => f.settings === null || f.modulos === null ? "nao_lido" : capacidadesLigadas(f.settings, f.modulos).includes("cadencias") ? "ligado" : "desligado" },
  {
    // #5178 — o interruptor da EMPRESA nos três módulos de TABELA. Vem logo
    // depois das cadências porque é o mesmo nível (a empresa decide) e a mesma
    // chave de leitura (`capacidadesLigadas`), mas o padrão é outro: `ligado`,
    // porque a instalação já os tem e a empresa só desce.
    id: "honorarios_da_empresa",
    nome: "Honorários desta empresa",
    oQueFaz: "O modelo de cobrança de cada caso e o calendário de parcelas para esta empresa.",
    nivel: "organizacao",
    padrao: "ligado",
    quemDecide: "admin",
    href: "/app/settings/modulos",
    modulo: "honorarios",
    capacidade: "honorarios",
    ler: (f) =>
      f.settings === null || f.modulos === null
        ? "nao_lido"
        : capacidadesLigadas(f.settings, f.modulos).includes("honorarios")
          ? "ligado"
          : "desligado",
  },
  {
    id: "comandas_da_empresa",
    nome: "Comandas desta empresa",
    oQueFaz: "O balcão de vendas, com o que foi feito, por quem, e quanto o cliente paga.",
    nivel: "organizacao",
    padrao: "ligado",
    quemDecide: "admin",
    href: "/app/settings/modulos",
    modulo: "financeiro",
    capacidade: "comandas",
    ler: (f) =>
      f.settings === null || f.modulos === null
        ? "nao_lido"
        : capacidadesLigadas(f.settings, f.modulos).includes("comandas")
          ? "ligado"
          : "desligado",
  },
  {
    id: "servicos_da_empresa",
    nome: "Serviços desta empresa",
    oQueFaz: "O catálogo de serviços com hora marcada, projeto ou plano recorrente.",
    nivel: "organizacao",
    padrao: "ligado",
    quemDecide: "admin",
    href: "/app/settings/modulos",
    modulo: "catalogo_servicos",
    capacidade: "servicos",
    ler: (f) =>
      f.settings === null || f.modulos === null
        ? "nao_lido"
        : capacidadesLigadas(f.settings, f.modulos).includes("servicos")
          ? "ligado"
          : "desligado",
  },
  {
    id: "conversa_fica_com_quem_atendeu",
    nome: "A conversa fica com quem atendeu",
    oQueFaz: "Quem responde vira dono da conversa, e a IA se cala até alguém devolver.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => conversaFicaComQuemAtendeu(s)),
  },
  {
    id: "assumir_preenche_carteira",
    nome: "Assumir a conversa dá a carteira ao cliente sem dono",
    oQueFaz: "Quem assume a conversa de um cliente sem carteira passa a ser o dono dele.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => assumirPreencheCarteira(s)),
  },
  {
    id: "ia_volta_sozinha",
    nome: "A IA volta sozinha sem resposta da equipe",
    oQueFaz: "Devolve a conversa ao agente depois de um tempo sem resposta de uma pessoa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => typeof objeto(s.routing)?.handoff_return_after_minutes === "number"),
  },
  {
    id: "atendente_so_ve_os_seus",
    nome: "Atendente só vê os seus",
    oQueFaz: "Restringe o que cada atendente enxerga nas conversas e no funil.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => visibilidadeRestritaAoAtendente(s.visibility_mode)),
  },
  {
    id: "assinatura_do_emissor",
    nome: "Quem fala aparece na mensagem",
    oQueFaz: "Põe o nome do atendente ou da IA em negrito na linha de cima da mensagem ao cliente.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => {
      const c = configAssinatura(s);
      return c.humanos || c.ia;
    }),
  },
  {
    id: "aviso_de_quem_atende",
    nome: "Avisar o cliente quem vai atender",
    oQueFaz: "Envia ao cliente uma frase com o nome de quem assumiu ou recebeu a conversa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => avisoDeQuemAtende(s)?.ativo === true),
  },
  {
    id: "etapa_move_o_card",
    nome: "Para onde o card vai em cada passo",
    oQueFaz: "Diz ao agente para qual etapa do funil levar o negócio quando qualifica ou agenda.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/tenant/pipelines",
    ler: varia,
  },
  {
    id: "etapa_avisa_na_central",
    nome: "Avisar a equipe quando o negócio entra na etapa",
    oQueFaz: "Abre um aviso na Central quando um card entra naquela etapa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/tenant/pipelines",
    ler: varia,
  },
  {
    id: "conversoes_meta",
    nome: "Reportar vendas à Meta",
    oQueFaz: "Devolve ao anúncio da Meta as vendas que ele trouxe.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/conversoes",
  },
  {
    id: "venda_pelo_canal",
    nome: "Enviar vendas pelo canal da conversa",
    oQueFaz: "Sem conexão direta com a Meta, a venda sai pelo provedor do canal da conversa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/conversoes",
    ler: peloSettings((s) => vendaPeloCanalLigada(s)),
  },
  {
    id: "conversoes_google",
    nome: "Reportar vendas ao Google Ads",
    oQueFaz: "Devolve a venda ao Google Ads, com o telefone protegido e só nas etapas escolhidas.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/conversoes",
  },
  {
    id: "captura_de_origem",
    nome: "Endereço de captura de origem",
    oQueFaz: "Um link que registra de qual campanha veio quem chama no WhatsApp.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/conversoes",
  },
  {
    id: "cliente_pela_agenda",
    nome: "Quem tem horário marcado vira cliente",
    oQueFaz: "O contato com agendamento ganha a marca de cliente sozinho.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/tenant/agenda",
    ler: peloSettings((s) => objeto(s.crm)?.cliente_pela_agenda === true),
  },
  {
    id: "cliente_pela_venda",
    nome: "Quem já comprou volta pelo funil de clientes",
    oQueFaz:
      "Contato com negócio ganho e nenhum aberto entra no funil de clientes, não no de captação.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/atendimento",
    ler: peloSettings((s) => objeto(s.crm)?.cliente_pela_venda === true),
  },
  {
    id: "colegas_mexem_na_agenda",
    nome: "Atendentes podem mexer na agenda dos colegas",
    oQueFaz: "Qualquer atendente marca e remarca na agenda de outro.",
    nivel: "organizacao",
    padrao: "ligado",
    quemDecide: "manager",
    href: "/app/settings/tenant/agenda",
    // Mesma régua do banco (`fn_regra_dos_colegas_na_agenda`): só o `false` explícito desliga, e o
    // modo por setor (#5304) vale para uns e não para outros — é "varia", nunca "ligado".
    ler: (f) => {
      if (f.settings === null) return "nao_lido";
      const { modo } = regraDaOrganizacao(f.settings);
      return modo === "setores" ? "varia" : modo === "todos" ? "ligado" : "desligado";
    },
  },
  {
    id: "conta_de_email_da_empresa",
    nome: "Conta de e-mail da empresa",
    oQueFaz:
      "Os e-mails das automações saem pela conta Resend da empresa, com o endereço dela. Convites, recuperação de senha e LGPD continuam no envio do sistema.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/marca",
  },
  {
    id: "aviso_no_whatsapp",
    nome: "Receber avisos no WhatsApp",
    oQueFaz: "Os avisos da Central chegam num número de WhatsApp da equipe.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/ai/cases/avisos",
  },
  {
    id: "acesso_da_ia_por_numero",
    nome: "Acesso da IA por número",
    oQueFaz: "Em cada número, a IA atende todo mundo, só números de teste, ninguém, ou só quem veio de uma origem.",
    nivel: "organizacao",
    padrao: "varia",
    quemDecide: "admin",
    href: "/app/connections",
    ler: varia,
  },
  {
    id: "protecao_de_envio",
    nome: "Proteção de envio por número",
    oQueFaz: "Janelas de resposta e de disparo, ritmo, teto diário, envio aos domingos e aquecimento de cada número.",
    nivel: "organizacao",
    padrao: "varia",
    quemDecide: "admin",
    href: "/app/connections",
    ler: varia,
  },
  {
    id: "grupos_na_inbox",
    nome: "Grupos na caixa de entrada",
    oQueFaz: "Em cada número, escolhe quais grupos do WhatsApp aparecem nas conversas.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/connections",
    ler: varia,
  },
  {
    id: "mfa_obrigatorio",
    nome: "Verificação em duas etapas obrigatória",
    oQueFaz: "Exige a verificação em duas etapas de quem administra a empresa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/security",
    ler: peloSettings((s) => objeto(s.security)?.mfa_required === true),
  },
  {
    id: "voz_da_empresa",
    nome: "Chamada de voz da empresa",
    oQueFaz: "A empresa aceita o risco e liga a chamada de voz pelo WhatsApp, se o servidor oferecer.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/security",
  },
  {
    id: "bloqueio_de_chamadas",
    nome: "Bloquear chamadas recebidas",
    oQueFaz: "Recusa sozinha a ligação de voz que chega no WhatsApp dos números da empresa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/security",
    ler: peloSettings(bloqueioDeChamadasLigado),
  },
  {
    id: "tronco_sip",
    nome: "Tronco SIP",
    oQueFaz: "As credenciais do provedor de telefonia da empresa, se o servidor tiver telefonia.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/voip-trunk",
  },
  {
    id: "jev",
    nome: "Decisões rápidas por outro provedor",
    oQueFaz: "Uma segunda inteligência decide as partes rápidas do atendimento.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/ai/providers",
    ler: peloSettings((s) => lerConfigDoJev(s).ligado),
  },
  {
    id: "base_com_google",
    nome: "Base de conhecimento com o Google",
    oQueFaz: "Prepara a base de conhecimento com a chave do Google em vez da OpenAI. Trocar refaz a base.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/ai/knowledge/sources",
    // Sem escolha gravada, a família vem da chave cadastrada — e esta lista não lê chave.
    ler: (f) => {
      if (f.settings === null) return "nao_lido";
      const familia = objeto(f.settings.base_de_conhecimento)?.familia;
      return familia === "google" ? "ligado" : familia === "openai" ? "desligado" : "nao_verificado";
    },
  },
  {
    id: "mapas",
    nome: "Endereço aproximado do pino",
    oQueFaz: "Com uma chave do Google, o pino de localização do cliente chega com rua e cidade aproximadas.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    // A chave mora em `map_provider_credentials`, e esta lista não lê chave: o estado fica na tela.
    href: "/app/ai/providers",
  },
  {
    id: "teto_de_gasto",
    nome: "Teto de gasto de IA",
    oQueFaz: "Teto mensal, aviso, e se a IA para ao chegar nele.",
    nivel: "organizacao",
    padrao: "varia",
    quemDecide: "manager",
    href: "/app/ai/usage",
  },
  {
    id: "interface",
    nome: "Quais menus aparecem",
    oQueFaz: "Interface completa, simplificada ou só as portas escolhidas.",
    nivel: "organizacao",
    padrao: "varia",
    quemDecide: "admin",
    href: "/app/settings/tenant",
  },
  {
    id: "extensoes",
    nome: "Extensões",
    oQueFaz: "Pacotes de fora do núcleo, instalados e ativados por empresa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/extensions",
  },
  {
    /**
     * O par da empresa para a telefonia (#1290), no molde de
     * `propostas_da_empresa`: `telefonia_sip` é o profile do servidor, que o app
     * não lê; ESTA linha é o que a empresa fez — salvou o tronco em
     * `/app/settings/voip-trunk`. É o mesmo sinal que o menu lê para mostrar (ou
     * esconder) Chamadas: uma régua, dois lugares.
     */
    id: "telefonia_da_empresa",
    nome: "Telefonia da empresa",
    oQueFaz:
      "Com o servidor preparado para telefonia, a empresa salva o tronco SIP da operadora e passa a ver as ligações em Chamadas.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/voip-trunk",
    capacidade: "telefonia",
    ler: (f) => (f.telefonia === null ? "nao_lido" : f.telefonia ? "ligado" : "desligado"),
  },
  {
    // #4075 — não é chave que se liga: é a conta social conectada em Conexões.
    // Esta lista não lê a conexão; o estado mora na tela de Conexões.
    id: "rede_social_da_empresa",
    nome: "Rede social conectada",
    oQueFaz:
      "Com uma conta do Instagram conectada, o editor de automações oferece o gatilho de comentário com palavra-chave num post.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/connections",
    capacidade: "rede_social",
    ler: () => "nao_verificado",
  },
  {
    // ADR-0009 — como a rede social: o sinal é a conta conectada, que esta lista não lê.
    id: "recebimento_da_empresa",
    nome: "Conta para receber dos clientes",
    oQueFaz: "Com a conta da empresa conectada em Receber pagamentos, a equipe cobra o cliente dentro da conversa.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/pagamentos",
    modulo: "link_de_pagamento",
    capacidade: "recebimento_conectado",
    ler: () => "nao_verificado",
  },
  {
    id: "apresentacao_do_catalogo",
    nome: "Apresentação do catálogo pela IA",
    oQueFaz:
      "Cada produto pode ter uma apresentação em texto ou áudio, com fotos e preço, que o atendente de IA envia em sequência quando o cliente pede.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/tenant",
    capacidade: "apresentacao_do_catalogo",
    ler: peloSettings((s) => capacidadesLigadas(s, []).includes("apresentacao_do_catalogo")),
  },
  {
    id: "capacidade_do_produto",
    nome: "Capacidade do produto",
    oQueFaz:
      "Um campo a mais no catálogo para 128GB, 1TB ou 500ml. O atendente de IA passa a achar o produto por ele, mesmo quando o nome não repete a capacidade.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "admin",
    href: "/app/settings/tenant",
    capacidade: "capacidade_do_produto",
    ler: peloSettings((s) => capacidadesLigadas(s, []).includes("capacidade_do_produto")),
  },
  {
    id: "nota_da_equipe",
    nome: "Nota nas conversas da equipe",
    oQueFaz:
      "Lê as conversas que a sua equipe conduz sem o agente e anota compromissos, objeções e a chance de compra do negócio. Cada leitura gasta IA; a empresa liga por conta própria e há teto diário de leituras.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/automacoes",
    capacidade: "nota_da_equipe",
    ler: peloSettings((s) => capacidadesLigadas(s, []).includes("nota_da_equipe")),
  },
  {
    id: "propostas_da_empresa",
    nome: "Proposta comercial da empresa",
    oQueFaz: "Com o módulo do servidor ligado, a empresa liga as propostas para si.",
    nivel: "organizacao",
    padrao: "desligado",
    quemDecide: "manager",
    href: "/app/settings/tenant/proposals",
    modulo: "propostas",
    capacidade: "propostas",
    ler: (f) =>
      f.settings === null || f.modulos === null
        ? "nao_lido"
        : capacidadesLigadas(f.settings, f.modulos).includes("propostas")
          ? "ligado"
          : "desligado",
  },
];

const DE_CADA_AGENTE: RecursoOpcional[] = [
  {
    id: "passagem_por_assunto_juridico",
    nome: "Passagem por assunto jurídico",
    oQueFaz:
      "Por agente e decidido pelo admin: passar a conversa para uma pessoa quando o cliente falar de assunto jurídico (Procon, advogado, processo). Desligada, assunto jurídico passa a ser o trabalho normal deste agente e não é, sozinho, motivo de passagem — quem pede para falar com uma pessoa continua sendo passado. É OUTRA chave: a \"chamar uma pessoa\" de \"Ajustes de cada agente\" liga e desliga a ferramenta inteira; esta só tira a passagem por assunto jurídico.",
    nivel: "agente",
    padrao: "ligado",
    quemDecide: "admin",
    href: "/app/ai/agents",
    ler: varia,
  },
  {
    id: "ajustes_do_agente",
    nome: "Ajustes de cada agente",
    oQueFaz:
      "Ligar e desligar, #on/#off pelo celular, mensagens curtas, chamar uma pessoa, filtros de gatilho, ferramentas e voz.",
    nivel: "agente",
    padrao: "varia",
    quemDecide: "manager",
    href: "/app/ai/agents",
    ler: varia,
  },
  {
    id: "roteiro_nao_recomeca",
    nome: "Roteiro que não recomeça",
    oQueFaz: "Em cada roteiro, quem já respondeu não é perguntado de novo.",
    nivel: "agente",
    padrao: "varia",
    quemDecide: "manager",
    href: "/app/ai/atendimento",
    modulo: "fluxos_atendimento",
    ler: varia,
  },
];

export const RECURSOS_OPCIONAIS: readonly RecursoOpcional[] = [
  ...MODULOS,
  ...DA_INSTALACAO,
  ...DO_SERVIDOR,
  ...DA_EMPRESA,
  ...DE_CADA_AGENTE,
];

/**
 * A linha do recurso dentro do painel, com aba e âncora (o `id` da linha é o do
 * recurso). `null` = ele tem tela própria no menu, ou não é da instalação.
 */
export function enderecoDoRecursoNoAdmin(r: RecursoOpcional): string | null {
  if (r.id.startsWith("modulo:")) return `${r.href}#${r.modulo}`;
  if (r.nivel === "instalacao" && r.href === "/admin/sistema") return `/admin/sistema?aba=regras#${r.id}`;
  if (r.nivel === "servidor" && (r.href === null || r.href === "/admin/sistema")) {
    return `/admin/sistema?aba=servidor#${r.id}`;
  }
  return null;
}

/**
 * Os módulos que a EMPRESA vê em Configurações › Recursos opcionais: todos os da
 * instalação, menos os que são decisão só de quem administra o servidor
 * (`MODULOS_SO_DA_INSTALACAO`) e os que ninguém consegue ligar ainda
 * (`MODULOS_AINDA_NAO_LIGAVEIS`): "desligado por quem administra o servidor"
 * faria a empresa pedir um interruptor que o servidor não oferece.
 */
export const MODULOS_DA_EMPRESA: readonly RecursoOpcional[] = RECURSOS_OPCIONAIS.filter(
  (r) =>
    r.nivel === "instalacao" &&
    !!r.modulo &&
    !MODULOS_SO_DA_INSTALACAO.includes(r.modulo) &&
    !MODULOS_AINDA_NAO_LIGAVEIS.includes(r.modulo),
);

/**
 * O estado de um recurso. NUNCA lança: leitura que explode vira `nao_lido`,
 * nunca "desligado" (falha aberta na informação). Recurso que exige um módulo
 * desligado no servidor fica desligado, seja qual for a chave da empresa.
 */
export function estadoDoRecurso(recurso: RecursoOpcional, fontes: FontesDeEstado): EstadoDoRecurso {
  try {
    if (recurso.modulo && recurso.nivel !== "instalacao") {
      if (fontes.modulos === null) return "nao_lido";
      if (!fontes.modulos.includes(recurso.modulo)) return "desligado";
    }
    return recurso.ler ? recurso.ler(fontes) : "nao_verificado";
  } catch {
    return "nao_lido";
  }
}

/** O rótulo de cada estado, na voz da tela. Chave do dicionário. */
export const ROTULO_DO_ESTADO: Record<EstadoDoRecurso, string> = {
  ligado: "Ligado",
  desligado: "Desligado",
  varia: "Varia em cada item",
  nao_verificado: "Veja na tela dele",
  nao_lido: "Não consegui ler agora",
  sem_resposta: "Configurado, sem resposta",
};

export const ROTULO_DE_QUEM_DECIDE: Record<QuemDecide, string> = {
  dono_do_servidor: "Quem administra o servidor",
  admin: "Administrador da empresa",
  manager: "Gerente ou administrador",
};

export const ROTULO_DO_PADRAO: Record<RecursoOpcional["padrao"], string> = {
  ligado: "Padrão: ligado",
  desligado: "Padrão: desligado",
  varia: "Padrão: varia",
};
