/**
 * A RÉGUA DA RESPOSTA RÁPIDA (#3009) — o que ela é, e o que ela pode levar.
 *
 * A #2833 deu à resposta rápida TEXTO, IMAGEM e ÁUDIO, mas como MODOS da tela:
 * o áudio era um recurso à parte (um template com uma entrada de áudio e corpo
 * vazio) e o modo texto exigia mensagem escrita. Com isso, três dos sete
 * conteúdos que a #3009 pede não existiam no cadastro: só imagem (o texto era
 * obrigatório), e QUALQUER combinação com áudio — texto+áudio, imagem+áudio,
 * texto+imagem+áudio —, porque o áudio morava noutro modo.
 *
 * ─── Por que uma régua, e não um `if` em cada tela ─────────────────────────
 *
 * "O que é uma resposta rápida válida" é uma pergunta só, feita por três
 * lugares:
 *
 *   BARRA DO INBOX (`BarraDeRecursos`)   RENDERIZA o botão — ícone e
 *                                        `data-recurso-tipo` saem daqui, e um
 *                                        botão que não prepara nada é um botão
 *                                        que mente sobre o que tem.
 *   ENVIO (`Composer.applyTemplate`)     RECUSA a escolha inválida, com o
 *                                        motivo visível — em vez de escrever
 *                                        string vazia no campo e deixar o
 *                                        operador achando que escolheu algo.
 *   CADASTRO (`TemplateFormDialog`)      recusa salvar o que nasceria vazio.
 *
 * A resposta é um DISCRIMINANTE (`tipo`), não um booleano "tem áudio": com sete
 * combinações possíveis, um booleano obriga cada leitor a refazer a conta — e é
 * assim que a barra e o envio passam a discordar sobre o mesmo recurso.
 *
 * ─── O que a régua NÃO decide ──────────────────────────────────────────────
 *
 * Tamanho, mime e quantidade de arquivos são da rota de upload e do CHECK do
 * banco (`lib/templates/midias.ts`, `MAXIMO_DE_MIDIAS`): aqui só se lê o que já
 * está gravado. O tipo de cada mídia sai do CAMINHO (`ehMidiaDeAudio` e, desde a
 * #5277, `ehMidiaDeVideo`), nunca do `media_mime` da linha — a mesma leitura de
 * quem desenha o 🎧 desde a #2833.
 */
import { ehMidiaDeAudio, ehMidiaDeVideo, type MidiaDeTemplate } from "@/lib/templates/midias";

/**
 * Os quatro conteúdos que uma resposta rápida pode levar. A ordem é a CANÔNICA
 * dos nomes de `tipos` (texto, imagem, vídeo, áudio) — o vídeo entrou na #5277 e
 * fica entre os dois visuais e o áudio.
 */
export const CONTEUDOS_DE_RESPOSTA_RAPIDA = ["texto", "imagem", "video", "audio"] as const;
export type ConteudoDeRespostaRapida = (typeof CONTEUDOS_DE_RESPOSTA_RAPIDA)[number];

/**
 * Todos os tipos — o conjunto que a #3009 enumerou (texto, imagem, áudio e as
 * combinações) MAIS as combinações com vídeo da #5277, sempre na ordem canônica
 * (texto, imagem, vídeo, áudio). A ordem é do nome, não do cadastro: `tipo` é
 * comparável entre duas respostas iguais, e é o que deixa a tela e o teste
 * falarem do mesmo valor.
 */
export const TIPOS_DE_RESPOSTA_RAPIDA = [
  "texto",
  "imagem",
  "audio",
  "video",
  "texto+imagem",
  "texto+audio",
  "texto+video",
  "imagem+audio",
  "imagem+video",
  "video+audio",
  "imagem+video+audio",
  "texto+imagem+audio",
  "texto+imagem+video",
  "texto+video+audio",
  "texto+imagem+video+audio",
] as const;
export type TipoDeRespostaRapida = (typeof TIPOS_DE_RESPOSTA_RAPIDA)[number];

/**
 * O que a régua precisa saber — CONTAGENS, não a linha crua.
 *
 * Um número de imagens, um de vídeos e um de áudios (e não a lista), porque
 * quem cadastra ainda não tem linha nenhuma: os arquivos escolhidos na tela são
 * `File`, e converter `File` em `MidiaDeTemplate` para poder perguntar seria
 * inventar um caminho de storage que ainda não existe.
 */
export interface ConteudoDaRespostaRapida {
  texto?: string | null;
  imagens: number;
  /** #5277 — vídeos MP4; no máximo um, como o áudio. */
  videos: number;
  audios: number;
}

/** A leitura: ou o TIPO, ou o motivo de não haver resposta rápida ali. */
export type LeituraDeRespostaRapida =
  | {
      ok: true;
      tipo: TipoDeRespostaRapida;
      conteudos: readonly ConteudoDeRespostaRapida[];
      /** O texto como está (vazio quando a resposta é só mídia). */
      texto: string;
      imagens: number;
      videos: number;
      audios: number;
    }
  | { ok: false; motivo: string };

/**
 * Os motivos de recusa. Exportados como CONSTANTE para que a tela não reescreva
 * a frase: quem vê o motivo vê exatamente a razão pela qual a régua recusou, e
 * mudar a frase é mudar um literal só.
 */
export const MOTIVO_RESPOSTA_RAPIDA_SEM_CONTEUDO =
  "A resposta rápida não tem conteúdo: escreva um texto, escolha uma imagem, um vídeo ou um áudio.";
export const MOTIVO_RESPOSTA_RAPIDA_AUDIOS_DEMAIS =
  "Uma resposta rápida leva no máximo um áudio. O restante vai em texto ou em imagem.";
export const MOTIVO_RESPOSTA_RAPIDA_VIDEOS_DEMAIS =
  "Uma resposta rápida leva no máximo um vídeo. O restante vai em texto ou em imagem.";

/**
 * O tipo a partir das contagens. `null` = nenhum conteúdo.
 *
 * A conta mora AQUI e não em cada leitor: é o único lugar onde "o que conta como
 * combinação" está escrito, e é o que impede a barra de chamar de áudio um
 * recurso que o envio vai tratar como texto. O nome sai dos conteúdos na ordem
 * canônica — a mesma de `CONTEUDOS_DE_RESPOSTA_RAPIDA`.
 */
function tipoDosConteudos(
  temTexto: boolean,
  imagens: number,
  videos: number,
  audios: number,
): TipoDeRespostaRapida | null {
  const partes: ConteudoDeRespostaRapida[] = [];
  if (temTexto) partes.push("texto");
  if (imagens > 0) partes.push("imagem");
  if (videos > 0) partes.push("video");
  if (audios > 0) partes.push("audio");
  if (partes.length === 0) return null;
  return partes.join("+") as TipoDeRespostaRapida;
}

/**
 * A RÉGUA. As recusas são de CONTEÚDO — não de formato:
 *
 *   1. sem conteúdo nenhum (texto em branco, nenhuma imagem, nenhum vídeo,
 *      nenhum áudio): um botão na barra que não prepara nada. É o estado em que
 *      ficava a resposta de áudio cujo upload falhou depois da criação (#2833).
 *   2. mais de um áudio. A #3009 pede áudio como UM conteúdo da resposta — a
 *      nota de voz gravada —, e o envio sai com a legenda no primeiro anexo que
 *      a aceita: dois áudios não têm um tipo, têm uma fila. Recusar é mais
 *      honesto do que escolher um deles em silêncio.
 *   3. mais de um vídeo (#5277), pela MESMA razão: um vídeo por resposta, e o
 *      resto em texto ou imagem.
 *
 * Texto em branco não conta como conteúdo (é o que o operador vê: espaço em
 * branco), mas o texto devolvido é o ORIGINAL — quem envia usa o mesmo corpo que
 * o operador escreveu, não uma versão aparada pela régua.
 */
export function lerRespostaRapida(conteudo: ConteudoDaRespostaRapida): LeituraDeRespostaRapida {
  const texto = conteudo.texto ?? "";
  const imagens = Math.max(0, conteudo.imagens);
  const videos = Math.max(0, conteudo.videos);
  const audios = Math.max(0, conteudo.audios);
  const temTexto = texto.trim() !== "";
  const tipo = tipoDosConteudos(temTexto, imagens, videos, audios);

  if (tipo === null) return { ok: false, motivo: MOTIVO_RESPOSTA_RAPIDA_SEM_CONTEUDO };
  if (audios > 1) return { ok: false, motivo: MOTIVO_RESPOSTA_RAPIDA_AUDIOS_DEMAIS };
  if (videos > 1) return { ok: false, motivo: MOTIVO_RESPOSTA_RAPIDA_VIDEOS_DEMAIS };

  const conteudos: ConteudoDeRespostaRapida[] = [];
  if (temTexto) conteudos.push("texto");
  if (imagens > 0) conteudos.push("imagem");
  if (videos > 0) conteudos.push("video");
  if (audios > 0) conteudos.push("audio");

  return { ok: true, tipo, conteudos, texto, imagens, videos, audios };
}

/**
 * A leitura de uma resposta rápida JÁ GRAVADA (linha de `message_templates`).
 *
 * `midias` ausente é "só texto" — a linha anterior à migration 0643 e a fixture
 * antiga chegam sem a chave, como em todo o resto do repo. E o tipo de cada
 * entrada sai do CAMINHO, não da coluna.
 */
export function conteudoDaRespostaRapida(recurso: {
  body?: string | null;
  midias?: readonly MidiaDeTemplate[] | null;
}): ConteudoDaRespostaRapida {
  const midias = recurso.midias ?? [];
  const audios = midias.filter(ehMidiaDeAudio).length;
  const videos = midias.filter(ehMidiaDeVideo).length;
  return {
    texto: recurso.body ?? "",
    imagens: midias.length - audios - videos,
    videos,
    audios,
  };
}

/** O atalho que a barra e o envio usam: a régua aplicada a uma linha gravada. */
export function lerRespostaRapidaGravada(recurso: {
  body?: string | null;
  midias?: readonly MidiaDeTemplate[] | null;
}): LeituraDeRespostaRapida {
  return lerRespostaRapida(conteudoDaRespostaRapida(recurso));
}
