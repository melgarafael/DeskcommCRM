/**
 * O TEXTO DO AVISO DE CASO — puro, sem `env`, sem client, sem DOM.
 *
 * ## O que ele é
 *
 * A mensagem que chega no WhatsApp da equipe quando a IA abre um caso:
 *
 *     🔔 Acme CRM: novo caso esperando você
 *
 *     Tipo: Pagamento
 *     Assunto: Desconto acima da política
 *     Cliente: Maria
 *     O que o cliente precisa: 15% de desconto no plano anual
 *     Por que a IA travou: a política permite até 10%
 *
 *     Caso: #0B1F
 *     Abrir: https://crm.exemplo.com.br/app/ai/cases?caso=<uuid>
 *
 *     Responder aqui não chega ao cliente — abra o link para responder.
 *
 * Com a opção «Responder casos por este WhatsApp» ligada, a última linha dá
 * lugar às instruções de resposta — CITAR a mensagem, ou `RESPONDER #0B1F` e
 * `PERGUNTAR #0B1F` com o código do caso (ver `montarAvisoDeCaso`).
 *
 * ## As decisões, cada uma com o motivo
 *
 * **A marca vem de FORA.** Quem resolve é `marcaDaSaida(orgId)`
 * (`lib/branding/saida.ts`), que é `async` e lê o banco — este módulo recebe o
 * nome já resolvido. Saída sem DOM é classe A da doutrina de marca própria: um
 * texto que carimbasse o nome do produto aqui apareceria no WhatsApp de todo
 * cliente de todo revendedor. `tests/unit/branding.test.ts` varre este arquivo.
 *
 * **O idioma é o da ORGANIZAÇÃO, não o de quem está logado.** Ninguém está
 * logado quando o aviso sai: o disparo é do dreno do `event_log`. Toda frase
 * fixa passa por `traduzir(texto, idioma)`, e a chave É o texto em português —
 * o mesmo contrato do dicionário da tela.
 *
 * **PRIMEIRO nome, só.** Decisão do dono (opção A): detalhes sem dado sensível.
 * O sobrenome identifica; o primeiro nome faz a equipe reconhecer de quem se
 * trata sem que a mensagem, se encaminhada, entregue uma pessoa.
 *
 * **Título, resumo e bloqueio passam por `sanitizarTextoDoLead`.** Eles são
 * escritos pelo MODELO a partir do que o lead disse: sem a limpeza, um link de
 * phishing, um CPF ou um telefone escritos pelo cliente sairiam daqui dentro de
 * uma mensagem assinada com a marca da empresa.
 *
 * **Linha sem conteúdo não aparece.** Um `Assunto: ` vazio AFIRMA que há assunto
 * e que ele é nada. A ausência da linha é a verdade disponível.
 *
 * **A última linha não é enfeite.** Com a opção desligada (o padrão), o número
 * do suporte só RECEBE — o corte da ingestão
 * (`lib/escalacao/numero-interno-de-aviso.ts`) descarta tudo o que chega dele,
 * de propósito. Sem essa linha, a primeira resposta da equipe vai para o vazio
 * e ninguém descobre por quê.
 *
 * **O corpo não leva UUID (#5377).** Ninguém digita 36 caracteres à mão no
 * celular sem errar — era essa a origem do comando errado. O texto identifica o
 * caso pelo CÓDIGO CURTO (`codigoCurtoDoCaso`) e a resposta se resolve pela
 * entrega do aviso que chegou naquele número (`comandoPeloCodigoDoAviso`): o
 * comando escrito à mão leva o MESMO código que o texto mostra (`RESPONDER
 * #0B1F …`), e é ele que diz de qual caso é a orientação. Sem o código, dois
 * avisos abertos no mesmo número faziam a orientação de um encerrar o outro.
 */
import { tipoDeCasoLabel } from "@/lib/ai/case-copy";
import { codigoCurtoDoCaso } from "./codigo-curto-do-caso";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { TETOS_DO_TEXTO_DO_LEAD, sanitizarTextoDoLead } from "./sanitizar-texto-do-lead";
import { ROTULO_DE_ANONIMIZADO } from "./rotulo-de-anonimizado";

/**
 * O rótulo que a cascata de LGPD grava no nome do contato anonimizado.
 *
 * Reexportado daqui porque era aqui que ele morava e os chamadores antigos
 * importam deste caminho; a FONTE agora é `./rotulo-de-anonimizado`, que também
 * alimenta o cartão da passagem sem arrastar o texto do aviso de caso (#6093).
 */
export { ROTULO_DE_ANONIMIZADO };

export interface AvisoDeCaso {
  /** O nome da marca já resolvido por `marcaDaSaida(orgId)`. */
  marca: string;
  /** O idioma da ORGANIZAÇÃO (`organizations.locale`), já normalizado. */
  idioma: Idioma;
  /** `agent_cases.kind` — vocabulário ABERTO, com fallback para "Outro". */
  kind: string | null;
  /** `agent_cases.source`: 'agent' | 'guardrail_autofallback' (aberto em runtime). */
  source: string | null;
  title: string | null;
  summary: string | null;
  blocker: string | null;
  /** Id completo do caso — o comando do WhatsApp precisa apontar sem ambiguidade. */
  caseId: string;
  /** `contacts.name` inteiro — o corte para o primeiro nome é feito aqui. */
  nomeDoCliente: string | null;
  /** O link já montado pelo servidor. É o ÚNICO link do texto. */
  link: string;
  /** Só ensina comandos quando a organização habilitou o opt-in. */
  respostaWhatsappHabilitada?: boolean;
  /** Só ensina a citar quando a ingestão da conexão lê a citação (#5257). */
  citacaoHabilitada?: boolean;
  atualizacao?: { eventId: string; info: string; ask: string };
}

/**
 * O primeiro token do nome — exceto no rótulo de anonimizado, que sai inteiro.
 *
 * `Cliente Anonimizado #0b1f7a2e` cortado no primeiro token viraria "Cliente",
 * e aí a equipe leria um aviso sobre alguém chamado Cliente em vez de ver que a
 * pessoa pediu para ser esquecida. A exceção é estreita e olha o PREFIXO do
 * rótulo que a cascata grava — não tenta adivinhar nada além disso.
 */
export function primeiroNome(nome: string | null | undefined): string | null {
  if (typeof nome !== "string") return null;
  const limpo = nome.trim().replace(/\s+/g, " ");
  if (limpo === "") return null;
  if (limpo.startsWith(ROTULO_DE_ANONIMIZADO)) return limpo;
  return limpo.split(" ")[0] ?? null;
}

/** Monta a mensagem. Função total: nunca lança, nunca devolve vazio. */
export function montarAvisoDeCaso(aviso: AvisoDeCaso): string {
  const t = (texto: string): string => traduzir(texto, aviso.idioma);
  const failSafe = aviso.source === "guardrail_autofallback";

  const linhas: string[] = [`🔔 ${aviso.marca}: ${t(aviso.atualizacao ? "atualização do caso esperando você" : "novo caso esperando você")}`, ""];

  // O código curto é a única forma de o texto nomear o caso: o UUID fica de
  // fora do corpo e continua sendo o que a entrega do aviso guarda.
  const codigo = codigoCurtoDoCaso(aviso.caseId);
  if (codigo) linhas.push(`${t("Caso")}: ${codigo}`);

  linhas.push(`${t("Tipo")}: ${t(tipoDeCasoLabel(aviso.kind ?? "outro"))}`);

  // No caso de fail-safe o `title` é fixo e genérico (o motor o escreve quando a
  // IA prometeu algo e não pôde cumprir) — a frase própria diz mais do que ele.
  const assunto = failSafe
    ? t("A IA prometeu algo e travou")
    : sanitizarTextoDoLead(aviso.title, TETOS_DO_TEXTO_DO_LEAD.title);
  if (assunto) linhas.push(`${t("Assunto")}: ${assunto}`);

  const cliente = primeiroNome(aviso.nomeDoCliente);
  if (cliente) linhas.push(`${t("Cliente")}: ${cliente}`);

  const precisa = sanitizarTextoDoLead(aviso.summary, TETOS_DO_TEXTO_DO_LEAD.summary);
  if (precisa) {
    // A ETIQUETA é a defesa barata contra phishing no caso de fail-safe: ali o
    // `summary` é montado sem revisão — trecho copiado da conversa (#3725) ou a
    // frase barrada da IA — e sem a etiqueta chega à equipe com cara de
    // afirmação do sistema. Declarado como citação, volta a ser o que é.
    if (failSafe) linhas.push(t("(montado automaticamente; confira na conversa)"));
    linhas.push(`${t("O que o cliente precisa")}: ${precisa}`);
  }

  const travou = sanitizarTextoDoLead(aviso.blocker, TETOS_DO_TEXTO_DO_LEAD.blocker);
  if (travou) linhas.push(`${t("Por que a IA travou")}: ${travou}`);

  if (aviso.atualizacao) {
    const pergunta = sanitizarTextoDoLead(aviso.atualizacao.ask, TETOS_DO_TEXTO_DO_LEAD.blocker);
    const resposta = sanitizarTextoDoLead(aviso.atualizacao.info, TETOS_DO_TEXTO_DO_LEAD.summary);
    if (pergunta) linhas.push(`${t("Pergunta da equipe")}: ${pergunta}`);
    if (resposta) linhas.push(`${t("Nova informação do cliente")}: ${resposta}`);
  }
  linhas.push("", `${t("Abrir")}: ${aviso.link}`, "");
  if (aviso.respostaWhatsappHabilitada) {
    // Citar é o gesto que NÃO tem como errar: o caso vem da mensagem citada.
    // O comando escrito à mão continua existindo para quem não consegue citar,
    // e leva o CÓDIGO da linha `Caso:` — é ele que diz de qual caso é a
    // orientação quando o número tem dois avisos abertos (#5377).
    if (aviso.citacaoHabilitada) {
      linhas.push(t("Responda citando esta mensagem, só com a orientação."));
      linhas.push(t("Para perguntar ao cliente, comece a resposta com ?."));
    }
    const instrucao = t(
      "Sem citação, envie RESPONDER {codigo} e a orientação, ou PERGUNTAR {codigo} e a pergunta ao cliente.",
    );
    linhas.push(
      codigo
        ? instrucao.split("{codigo}").join(codigo)
        : t("Sem citação, envie RESPONDER e a orientação, ou PERGUNTAR e a pergunta ao cliente."),
    );
    linhas.push(t("A IA usa sua orientação e o histórico para continuar o atendimento."));
  } else {
    linhas.push(t("Responder aqui não chega ao cliente — abra o link para responder."));
  }

  return linhas.join("\n");
}

/**
 * A MENSAGEM DO BOTÃO "ENVIAR AVISO DE TESTE".
 *
 * Mora aqui, e não na rota, pelo mesmo motivo do texto de cima: **um dono para
 * o que sai sem DOM**. A marca chega resolvida por `marcaDaSaida(orgId)` e o
 * idioma é o da organização — uma mensagem de teste carimbada com o nome do
 * produto apareceria no WhatsApp da equipe de todo cliente de todo revendedor,
 * e `tests/unit/branding.test.ts` varre este arquivo.
 *
 * Ela **NÃO** imita um caso. Repetir "novo caso esperando você" num teste
 * ensinaria a equipe a ler aquele cabeçalho como ruído — e o primeiro caso de
 * verdade seria ignorado. Ela diz o que é, diz o que vai chegar quando for
 * real, e repete a única linha que o teste precisa ensinar: responder ali não
 * chega a ninguém.
 *
 * O link é o da lista de casos e é a razão de o teste exigir endereço público:
 * é ele que prova, no celular de quem recebeu, que o link do aviso abre.
 */
export function montarAvisoDeTeste(entrada: {
  marca: string;
  idioma: Idioma;
  /** O link já montado pelo servidor — a lista de casos desta instalação. */
  link: string;
  /** Com a opção ligada, o teste ensina que a resposta ao AVISO DO CASO funciona. */
  respostaWhatsappHabilitada?: boolean;
}): string {
  const t = (texto: string): string => traduzir(texto, entrada.idioma);
  return [
    `🔔 ${entrada.marca}: ${t("teste de aviso")}`,
    "",
    t("Se esta mensagem chegou, os avisos de caso estão configurados e funcionando."),
    "",
    t(
      "Quando o atendimento automático travar, chega aqui o tipo do assunto, o primeiro nome do cliente, o que ele precisa e um link para abrir o atendimento.",
    ),
    "",
    `${t("Abrir")}: ${entrada.link}`,
    "",
    entrada.respostaWhatsappHabilitada
      ? t(
          "Para orientar a IA, responda ao aviso de um caso com RESPONDER ou PERGUNTAR, o código do caso e a sua mensagem. Responder a esta mensagem de teste não chega a ninguém.",
        )
      : t("Responder aqui não chega ao cliente — abra o link para responder."),
  ].join("\n");
}
