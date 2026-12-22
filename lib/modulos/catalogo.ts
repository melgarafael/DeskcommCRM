/**
 * O catálogo de módulos instaláveis (ADR-0002, D3).
 *
 * Não há uma segunda lista para divergir da real: `fn_modulo_instalar` só aceita um slug cuja
 * `fn_<slug>_provisionar()` EXISTE no banco (`to_regprocedure`), e é essa checagem que decide
 * de verdade. Este array é só a vitrine — nome e descrição para a tela do administrador da
 * instalação escolher o que instalar. Um módulo aqui sem provisionadora no banco falharia com
 * `extension_module_unknown` ao tentar instalar, nunca silenciosamente.
 */
export interface ModuloCatalogo {
  slug: string;
  nome: string;
  descricao: string;
}

export const CATALOGO_DE_MODULOS: readonly ModuloCatalogo[] = [
  {
    slug: "feegow",
    nome: "Feegow (agenda de clínicas)",
    descricao: "Consulta horários e marca consultas particulares na agenda Feegow da clínica.",
  },
  {
    slug: "cadencias",
    nome: "Cadências de e-mail",
    descricao: "Sequências de e-mail por negócio, com envio pela instalação, descadastro e abertura somente com consentimento. Contribuição de Marcelo (@lmarceloc), PR #1738.",
  },
  {
    slug: "honorarios",
    nome: "Honorários (advocacia)",
    descricao:
      "Contrato de honorários (fixo, êxito ou misto) e o calendário de parcelas, ligado ao caixa " +
      "do núcleo. Para escritórios de advocacia que cobram por caso.",
  },
  {
    // #1907 item 4 — sem esta linha `service.ts:84` recusava o slug fora do
    // catálogo (`extension_module_unknown`) e não havia como instalar a
    // comanda em lugar nenhum: as telas e as rotas ficariam mortas para
    // sempre, mesmo com a provisionadora pronta.
    slug: "financeiro",
    // As cinco tabelas da comanda nascem SÓ onde o módulo é instalado (ADR-0002
    // D2/D3). O texto abaixo é o que quem administra lê em `/admin/modulos`.
    nome: "Comandas",
    descricao:
      "A comanda do atendimento: itens, forma de pagamento, comissões e fidelidade. O caixa " +
      "continua no sistema mesmo sem este módulo. Toda instalação anterior a esta versão " +
      "continua com Comandas ligada.",
  },
  {
    slug: "lista_de_espera",
    nome: "Lista de espera da agenda",
    descricao:
      "Quando um horário abre, a vaga é oferecida a uma pessoa por vez, entre quem aceitou ser " +
      "avisado. Cada empresa escolhe os prazos da oferta antes de ligar.",
  },
  {
    // Doc 212 (A/A): o detalhe de serviço nasce só aqui; o preço segue no item
    // do catálogo, como em todo produto.
    slug: "catalogo_servicos",
    nome: "Catálogo de serviços",
    descricao:
      "Itens do catálogo que são serviço: hora marcada, projeto ou plano recorrente, com " +
      "variações, prazo e sinal. O agente passa a responder 'a partir de', sinal e prazo. " +
      "O preço continua o do item do catálogo.",
  },
  {
    // #3611: volta ao catálogo junto com a tela de gestão (#3636) — antes dela,
    // instalar daria uma tabela que ninguém conseguia abrir.
    slug: "ouvidoria",
    nome: "Ouvidoria",
    descricao:
      "Registro de manifestações (reclamações, denúncias, elogios, sugestões) com protocolo " +
      "próprio, leitura restrita a administradores e sem cartão no funil. Quem não instala " +
      "o módulo não carrega a tabela.",
  },
  {
    // #4227 (doc 356): integração de um fornecedor, para um nicho — módulo
    // desligado de fábrica, como cadências. Sem instalar, nenhuma tabela, tela,
    // rota, ferramenta da IA ou robô existe.
    slug: "amigo",
    nome: "Amigo (sistema de clínicas)",
    descricao:
      "Liga a agenda ao sistema de clínicas Amigo: pacientes, convênios, vagas e consultas vêm de lá, " +
      "e a IA marca, remarca e cancela pelo Amigo. Cada empresa cadastra o próprio token. " +
      "Contribuição de @jadsonlsouza, PR #4227.",
  },
  {
    // Migration 9636: desligado de fábrica e, depois de instalado, ainda
    // desligado por empresa (`settings.hotelaria.ativa`).
    slug: "hotelaria",
    nome: "Hotelaria (hotéis, resorts e pousadas)",
    descricao:
      "Reservas de qualquer sistema de hotel (PMS) chegam por webhook ou API, com tradutor de campos " +
      "na tela: o hóspede vira contato, a reserva entra no funil e a jornada de mensagens anda pelas " +
      "automações. Sem instalar, não existe tabela, tela, rota, ferramenta da IA nem robô de hotelaria.",
  },
  {
    // Issue #4058, fatia 2: o pagamento na conversa vira módulo de TABELA
    // (ADR-0002). Sem instalar, `pagamento_envios` e `pagamento_comprovantes`
    // não existem; instalado, cada empresa ainda liga em
    // `settings.pagamento_na_conversa.ativa`.
    slug: "link_de_pagamento",
    nome: "Pagamento na conversa",
    descricao:
      "Gera a cobrança no gateway da própria empresa, envia o link na conversa e registra o pagamento e o comprovante pelo aviso do provedor. Sem instalar, não existe tabela, tela nem rota do pagamento na conversa.",
  },
  {
    slug: "studio",
    nome: "Assistente do CRM",
    descricao: "Permite que cada empresa habilite a IA nos editores de follow-up e automação.",
  },
];

export function moduloDoCatalogo(slug: string): ModuloCatalogo | undefined {
  return CATALOGO_DE_MODULOS.find((m) => m.slug === slug);
}
