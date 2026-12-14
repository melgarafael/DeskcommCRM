/**
 * Schemas do chat no site que a rota de quem administra aceita (spec 36, F1).
 *
 * A lista de origens e a chave são colunas (`webchat_allowed_origins`, `webchat_public_key`),
 * com CHECK no banco; a aparência e os textos vivem em `channel_sessions.metadata.webchat` e
 * são lidos só por este schema. Zod aqui é a régua de quem ESCREVE; o CHECK do banco é a régua
 * de quem grava por fora da rota.
 *
 * ─── O tema mora numa chave IRMÃ, e não dentro de `webchat` ────────────────
 *
 * O tema por canal (bolha, cor secundária, fonte, linha Online, avatar grande, indicador de
 * digitação) fica em `channel_sessions.metadata.webchat_tema`, lido por `temaDoChatSchema`.
 *
 * O motivo é a volta de versão. `configuracaoDoChatSchema` é `.strict()`, e quem lê
 * (`conexao.ts`, `conexao-pela-chave.ts`) troca a configuração inteira por `{}` quando ela não
 * passa. Uma versão ANTERIOR do CRM que encontrasse campo de tema dentro de `webchat` perderia
 * título, cor, saudação, coleta e aberturas de uma vez, e o primeiro salvar de quem administra
 * regravaria `{}` por cima, apagando até a pausa. Com o tema na chave irmã, a versão anterior
 * simplesmente não o enxerga, e `webchat` continua com exatamente as chaves que ela aceita.
 *
 * REGRA: campo novo de aparência entra em `temaDoChatSchema`, nunca em
 * `configuracaoDoChatSchema`. Quem cobra é `config.test.ts`, com a cópia do schema da versão
 * anterior ("régua da versão anterior").
 */
import { z } from "zod";

import { env } from "@/lib/env";
import { TETO_ANONIMO_MAXIMO } from "../teto-do-anonimo";
import { enderecoDaPropriaMaquina } from "@/lib/webhooks/url-publica";

import { ICONES_DE_ATALHO } from "./icones-de-atalho";
import { ESCOLHAS_DE_TEXTO_SOBRE_COR } from "./texto-sobre-cor";

export { ICONES_DE_ATALHO, type IconeDeAtalho } from "./icones-de-atalho";

export const MAXIMO_DE_ORIGENS = 20;

/** Formato padrão da janela do chat. */
export const FORMATO_PADRAO = "bolha" as const;

/** Posição padrão da janela do chat. */
export const POSICAO_PADRAO = "direita" as const;

/** Mesmo padrão de `fn_webchat_origens_validas`: https, host, porta opcional, sem caminho. */
const ORIGEM_HTTPS =
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/i;
/** A exceção de loopback é desta rota, não do banco: depende da instalação. */
const ORIGEM_LOCALHOST = /^http:\/\/localhost(:[0-9]{1,5})?$/i;

/**
 * Versão do texto do aviso de privacidade que o visitante aceita na primeira mensagem (LGPD).
 * Quem mostra o texto é a tela do widget; o servidor só grava a versão que o widget mandou.
 */
export const TEXTO_DO_AVISO_VERSAO = "v1";

const campoDaColeta = z.enum(["oculto", "opcional", "obrigatorio"]);

/** Cor no formato `#rrggbb`. A mesma régua da `cor` do chat. */
const corHex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** URL de imagem que vai para o site do cliente ou para a janela: só https, até 300 caracteres. */
const urlDeImagemHttps = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((v) => {
    try {
      return new URL(v).protocol === "https:";
    } catch {
      return false;
    }
  });

/** O que a conexão pede do visitante no primeiro contato. Campo ausente vale `opcional`. */
export type ModoDeColeta = z.infer<typeof campoDaColeta>;

export const configuracaoDoChatSchema = z
  .object({
    titulo: z.string().trim().min(1).max(60).optional(),
    saudacao: z.string().trim().min(1).max(500).optional(),
    cor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    coleta: z
      .object({
        nome: campoDaColeta,
        telefone: campoDaColeta,
        email: campoDaColeta,
      })
      .partial()
      .strict()
      .optional(),
    /**
     * Pausa do chat (F2). Fica na configuração, não em `channel_sessions.status`: o status
     * da conexão mexe em saúde do canal, vagas do plano e seletores. Pausado, a conexão pública
     * some (`conexaoPor` devolve `null`) e a organização continua vendo a conexão para retomar.
     */
    pausado: z.boolean().optional(),
    /**
     * Formato da janela do chat (F2-B). "bolha" (o que já existe), "painel"
     * (mesma bolha, chat aberto vira painel colado na lateral, altura da tela),
     * "embutido" (sem bolha: iframe dentro do elemento marcado por
     * data-webchat-alvo) e "pagina" (bolha, clique abre /chat/<chave> numa
     * nova aba). Ausente = "bolha".
     */
    formato: z.enum(["bolha", "painel", "embutido", "pagina"]).optional(),
    /**
     * Posição da janela (F2-B). "direita" ou "esquerda". Vale para "bolha",
     * "painel" e "pagina". Ausente = "direita".
     */
    posicao: z.enum(["direita", "esquerda"]).optional(),
    /**
     * URL da imagem do avatar da janela (F2-B, Tarefa 10a). Somente https, no
     * máximo 300 caracteres. Ausente ou "" = sem avatar.
     */
    avatar_url: z
      .string()
      .trim()
      .max(300)
      .refine((v) => {
        if (v === "") return true; // "" = tirar o avatar (a aba manda em branco)
        try {
          return new URL(v).protocol === "https:";
        } catch {
          return false;
        }
      })
      .optional(),
    /**
     * Abrir a janela sozinho após N segundos (F2-B, Tarefa 10a). 0 desliga.
     * Intervalo 0 a 120.
     */
    auto_abrir_segundos: z.number().int().min(0).max(120).optional(),
    /**
     * Tocar som ao chegar uma resposta (F2-B, Tarefa 10a).
     */
    som: z.boolean().optional(),
    /**
     * Respostas rápidas do visitante (F2-B, Tarefa 10a). Até 5 strings, cada
     * uma de 1 a 80 caracteres após trim.
     */
    respostas_rapidas: z.array(z.string().trim().min(1).max(80)).max(5).optional(),
    /**
     * Aberturas pelo botão (chat de teste da Macro, 10/12). Cada botão escolhe o agente de IA que
     * ABRE a conversa: o clique grava a mensagem de abertura (texto fixo, sem modelo) como saída
     * do agente e prende a conversa nele (`transferirAgenteDaConversa`). Com aberturas, cada carga
     * da janela é um visitante novo. O agente precisa ser membro do roteador ativo da conexão.
     * O `texto` e o `agent_id` nunca vão para a página: a janela recebe só os rótulos.
     */
    aberturas: z
      .array(
        z
          .object({
            botao: z.string().trim().min(1).max(80),
            agent_id: z.string().uuid(),
            texto: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .min(1)
      .max(5)
      .optional(),
    /**
     * Teto de respostas da IA para visitante anônimo (F4). Inteiro de 1 a 200; a entrada fora
     * disso é recusada (422). Ausente = padrão 20, aplicado por `tetoDoAnonimoDoCanal`, que também
     * trata um valor já gravado e inválido como 20: nunca "sem teto". Quem deixa telefone ou
     * e-mail sai deste teto.
     */
    teto_anonimo: z
      .number()
      .int()
      .min(1)
      .max(TETO_ANONIMO_MAXIMO)
      .optional(),
  })
  .strict();

export type ConfiguracaoDoChat = z.infer<typeof configuracaoDoChatSchema>;

/** Caractere de controle ou marca de direção: a mesma régua que a rota de mensagens recusa. */
const CONTROLE_OU_DIRECAO = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/**
 * O mesmo de `CONTROLE_OU_DIRECAO`, menos tab e quebra de linha: é a régua do texto que sai como
 * mensagem de várias linhas (a resposta pronta de um atalho pode trazer linhas `[[...]]`).
 */
const CONTROLE_OU_DIRECAO_FORA_DE_LINHA =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** Texto curto do tema, ou `""` como pedido de tirar (a rota mescla: campo omitido não apaga). */
function textoCurtoOuVazio(maximo: number) {
  return z.union([z.string().trim().min(1).max(maximo), z.literal("")]);
}

/** A chave de `channel_sessions.metadata` onde o tema mora, irmã de `webchat`. */
export const CHAVE_DO_TEMA = "webchat_tema";

/**
 * O tema por canal (`channel_sessions.metadata.webchat_tema`). Tudo opcional: sem nenhum
 * campo, a bolha e a janela ficam como sempre foram.
 */
export const temaDoChatSchema = z
  .object({
    /**
     * Aparência da BOLHA (o botão que fica no site do cliente). Tudo opcional; ausente ou `{}` = a
     * bolha de sempre (cinza, com "Chat"). `texto` é a frase da pílula; `imagem_url` troca o botão
     * por uma imagem (PNG ou GIF, por exemplo um mascote); `cor` é o fundo da pílula e, ausente,
     * vale a `cor` do chat quando houver. A rota de quem administra troca o objeto inteiro, como
     * faz com `coleta` na configuração: mandar `{}` tira o tema da bolha. Quem lê é `aparenciaDaBolha` (`bolha.ts`),
     * e é só isso que a rota pública da bolha devolve.
     */
    bolha: z
      .object({
        texto: z.string().trim().min(1).max(60),
        imagem_url: urlDeImagemHttps,
        cor: corHex,
      })
      .partial()
      .strict()
      .optional(),
    /**
     * Cor secundária da JANELA: o balão do visitante, o botão de enviar, as respostas rápidas e os
     * botões de abertura. `#rrggbb`; ausente = a `cor`. `""` é o pedido de tirar (a rota mescla o
     * tema, então campo omitido não apaga), como em `avatar_url`; não chega a ser gravado.
     */
    cor_secundaria: z.union([corHex, z.literal("")]).optional(),
    /**
     * Fonte da janela. `sora` e `inter` são servidas pelo próprio CRM (`public/webchat-fontes/`,
     * licença OFL): a janela nunca busca fonte em terceiro. Ausente = `sistema`.
     */
    fonte: z.enum(["sistema", "sora", "inter"]).optional(),
    /**
     * Linha de status "Online" com o ponto verde no cabeçalho da janela. Fora do horário de
     * atendimento a janela esconde a linha sozinha.
     */
    mostrar_online: z.boolean().optional(),
    /**
     * Tamanho do avatar (o `avatar_url` da configuração, que aceita GIF). `grande`: o avatar do cabeçalho cresce e
     * a janela abre com um bloco de boas-vindas (avatar, título e saudação) no topo da conversa,
     * no lugar do balão de saudação. Ausente = `normal`, o de sempre. Sem `avatar_url`, não muda
     * nada.
     */
    avatar_tamanho: z.enum(["normal", "grande"]).optional(),
    /**
     * Indicador de "digitando" (três pontos) depois que o visitante envia, enquanto a resposta
     * não chega. É só da janela: o servidor não manda sinal de digitação. Aparece com o
     * atendimento `aberto` e some no próximo evento do fluxo ou depois de 20 s. Ausente = desligado.
     */
    mostrar_digitando: z.boolean().optional(),
    /**
     * A linha debaixo do título no cabeçalho da janela (ex.: "Atendimento · resposta em minutos").
     * Com tema, o cabeçalho mostra o `titulo` e esta linha, e NÃO o nome da marca da instalação.
     */
    subtitulo: textoCurtoOuVazio(60).optional(),
    /** O título do bloco de boas-vindas. Ausente = o `titulo` do chat. */
    boas_vindas_titulo: textoCurtoOuVazio(80).optional(),
    /** O texto de exemplo do campo de mensagem. Ausente = "Digite sua mensagem". */
    placeholder: textoCurtoOuVazio(60).optional(),
    /**
     * Atalhos da boas-vindas: cartões com ícone que o visitante toca no lugar de digitar. O clique
     * envia o `rotulo` como mensagem dele, pelo mesmo caminho do texto digitado. Aparecem antes
     * da primeira mensagem e, quando existem, tomam o lugar das `respostas_rapidas` e dos botões
     * `[[...]]` da saudação na primeira tela. `secundario` desenha o atalho em largura total,
     * com borda tracejada. Lista vazia é o pedido de tirar.
     *
     * O rótulo vai como mensagem, então segue a régua da rota de mensagens: sem caractere de
     * controle nem marca de direção (um rótulo assim seria recusado no envio).
     *
     * `descricao` é a segunda linha, pequena, do cartão: só visual (o que vai como mensagem
     * continua sendo o rótulo).
     *
     * `resposta` é a resposta pronta: texto fixo que responde ao PRIMEIRO clique do visitante sem
     * chamar modelo (ver `resposta-pronta.ts`). Pode ter várias linhas, linhas `[[...]]` (viram
     * botões) e endereços (viram cartões). Não vai para a página: fica no servidor.
     */
    atalhos: z
      .array(
        z
          .object({
            rotulo: z
              .string()
              .trim()
              .min(1)
              .max(60)
              .refine((v) => !CONTROLE_OU_DIRECAO.test(v)),
            icone: z.enum(ICONES_DE_ATALHO),
            secundario: z.boolean().optional(),
            descricao: z
              .string()
              .trim()
              .min(1)
              .max(60)
              .refine((v) => !CONTROLE_OU_DIRECAO.test(v))
              .optional(),
            resposta: z
              .string()
              .transform((v) => v.replace(/\r\n?/g, "\n").trim())
              .pipe(
                z
                  .string()
                  .min(1)
                  .max(500)
                  .refine((v) => !CONTROLE_OU_DIRECAO_FORA_DE_LINHA.test(v)),
              )
              .optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    /**
     * Aceite sem passo próprio. `true` E coleta inicial toda `oculto`: a janela abre direto na
     * conversa, com o aviso de privacidade sempre à vista no rodapé, e o aceite é gravado na
     * primeira mensagem (digitada ou por atalho), exatamente como o botão "Aceitar e continuar"
     * grava. Com algum campo de coleta `opcional` ou `obrigatorio`, o passo de sempre continua.
     *
     * O que NÃO muda: quem exige o aceite é o servidor. A primeira mensagem sem `aceite` é
     * recusada na ingestão (`motivoDaRecusa`), com ou sem este campo.
     */
    aceite_ao_enviar: z.boolean().optional(),
    /**
     * A cor do texto e dos ícones sobre a cor secundária da janela (balão do visitante, seta de
     * enviar) e sobre a cor da bolha (o "×"). `automatico` (padrão) é o cálculo de contraste;
     * `claro` e `escuro` valem no lugar dele, para a marca que pede branco sobre uma cor em que o
     * cálculo escolheria preto. Ver `texto-sobre-cor.ts`.
     */
    texto_sobre_cor: z.enum(ESCOLHAS_DE_TEXTO_SOBRE_COR).optional(),
  })
  .strict();

export type TemaDoChat = z.infer<typeof temaDoChatSchema>;

/**
 * Leitura TOLERANTE do tema gravado: o que não passa no schema vira "sem tema". Tema é enfeite;
 * um valor estranho nele (gravado por fora, ou por uma versão futura) nunca derruba a
 * configuração do chat nem a entrada do visitante.
 */
export function lerTemaDoChat(bruto: unknown): TemaDoChat {
  const lido = temaDoChatSchema.safeParse(bruto ?? {});
  return lido.success ? lido.data : {};
}

/**
 * O tema como vai para o banco: sem os valores que só existem para PEDIR a retirada
 * (`cor_secundaria: ""`, `bolha: {}`) e sem os que são o padrão (`fonte: "sistema"`,
 * `avatar_tamanho: "normal"`, os booleanos em `false`, textos em branco, lista de atalhos vazia).
 * Limpar tudo pela tela devolve `{}`,
 * e quem grava tira a chave `webchat_tema` do `metadata`.
 */
export function temaParaGravar(tema: TemaDoChat): TemaDoChat {
  const limpo: TemaDoChat = {};
  if (tema.bolha !== undefined && Object.keys(tema.bolha).length > 0) limpo.bolha = tema.bolha;
  if (tema.cor_secundaria !== undefined && tema.cor_secundaria !== "") limpo.cor_secundaria = tema.cor_secundaria;
  if (tema.fonte !== undefined && tema.fonte !== "sistema") limpo.fonte = tema.fonte;
  if (tema.mostrar_online === true) limpo.mostrar_online = true;
  if (tema.avatar_tamanho === "grande") limpo.avatar_tamanho = "grande";
  if (tema.mostrar_digitando === true) limpo.mostrar_digitando = true;
  if (tema.subtitulo !== undefined && tema.subtitulo !== "") limpo.subtitulo = tema.subtitulo;
  if (tema.boas_vindas_titulo !== undefined && tema.boas_vindas_titulo !== "") {
    limpo.boas_vindas_titulo = tema.boas_vindas_titulo;
  }
  if (tema.placeholder !== undefined && tema.placeholder !== "") limpo.placeholder = tema.placeholder;
  if (tema.atalhos !== undefined && tema.atalhos.length > 0) limpo.atalhos = tema.atalhos;
  if (tema.aceite_ao_enviar === true) limpo.aceite_ao_enviar = true;
  if (tema.texto_sobre_cor === "claro" || tema.texto_sobre_cor === "escuro") {
    limpo.texto_sobre_cor = tema.texto_sobre_cor;
  }
  return limpo;
}

/** Formato da janela do chat (F2-B). */
export type FormatoDoChat = z.infer<typeof configuracaoDoChatSchema>["formato"];

/** Posição da janela do chat (F2-B). */
export type PosicaoDoChat = z.infer<typeof configuracaoDoChatSchema>["posicao"];

/**
 * A lista de domínios que podem abrir o widget. Normaliza para minúsculas e tira duplicatas.
 * `http://localhost` entra só com a instalação em loopback: fora dela, a origem não existe.
 */
export function origensPermitidasSchema(instalacaoEmLoopback: boolean) {
  return z
    .array(
      z
        .string()
        .trim()
        .max(200)
        .refine((o) => ORIGEM_HTTPS.test(o) || (instalacaoEmLoopback && ORIGEM_LOCALHOST.test(o)), {
          message: "origem inválida: use https://host[:porta], sem caminho",
        }),
    )
    .max(MAXIMO_DE_ORIGENS)
    .transform((lista) => [...new Set(lista.map((o) => o.toLowerCase()))]);
}

/**
 * A instalação roda na própria máquina? A mesma régua que `basePublicaConfiguradaDaInstalacao`
 * usa para recusar a URL pública: `NEXT_PUBLIC_APP_URL` apontando para loopback.
 */
export function instalacaoEmLoopback(): boolean {
  return enderecoDaPropriaMaquina(env.NEXT_PUBLIC_APP_URL);
}
