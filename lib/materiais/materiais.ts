/**
 * O MATERIAL DA EMPRESA — as regras que o turno, o handler de envio e a futura
 * tela compartilham (#4129).
 *
 * Material é o documento pronto da empresa (catálogo em PDF, tabela de preços,
 * ficha técnica) que o agente envia na conversa quando ela pede. Ele NÃO entra
 * no RAG: é enviado, não lido — não há chunk, embedding nem consulta.
 *
 * Este módulo é PURO (nada de rede, banco ou `next/headers`): quem copia é
 * `copiar-no-storage.ts`, quem consulta é `materiais-da-empresa.ts`. Aqui moram
 * só as constantes e a régua do que pode ser enviado.
 *
 * ═══ A régua de tipo é UMA ═══
 *
 * `classificarMidiaComLegenda` (`lib/messaging/media/midia-com-legenda.ts`) é a
 * mesma do passo automático e do upload do Inbox. Este módulo NÃO tem mapa de
 * MIME próprio: ele chama aquela função e só recorta o que o material aceita.
 *
 * Recorte: material é DOCUMENTO, IMAGEM ou VÍDEO. Vídeo entrou na #5326 (MP4,
 * 3GP e MOV, até 16 MB — o teto do WhatsApp, `TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL`)
 * porque o agente precisa mandar o depoimento na conversa como ARQUIVO, e não
 * como link. Áudio continua fora: nota de voz tem outro caminho e outro
 * contrato, e mandar um `.ogg` como se fosse o catálogo seria a escolha errada
 * que ninguém vê.
 *
 * ═══ `application/octet-stream` NÃO é um tipo ═══
 *
 * A régua devolve `document` para QUALQUER MIME declarado que a allowlist não
 * nomeia — inclusive `octet-stream`. Isso é certo para um passo automático (o
 * operador colou um tipo exótico de propósito) e ERRADO para material: o
 * arquivo iria ao cliente como "documento genérico" sem ninguém saber o que é.
 * Aqui `octet-stream` é tratado como MIME AUSENTE e a extensão decide; sem
 * extensão conhecida, o material é RECUSADO — nunca rebaixado.
 */
import { classificarMidiaComLegenda, type TipoDeMidiaComLegenda } from '@/lib/messaging/media/midia-com-legenda';
import { nomeDeArquivoSeguro } from '@/lib/messaging/media/nome-para-envio';
import { MAX_MEDIA_BYTES, MAX_VIDEO_BYTES } from '@/lib/messaging/media/types';

/** O bucket PRIVADO dos materiais (migration 9222). */
export const BUCKET_DOS_MATERIAIS = 'crm-materiais';

/** O bucket em que a cópia da conversa mora — o mesmo das fotos e de toda mídia. */
export const BUCKET_DA_CONVERSA = 'whatsapp-media';

/** O teto do bucket e o do upload do Inbox: o material não é maior que uma mídia. */
export const TAMANHO_MAXIMO_DO_MATERIAL = MAX_MEDIA_BYTES;

/**
 * O teto do VÍDEO do material: 16 MB, o do WhatsApp (#5326).
 *
 * O teto do bucket (50 MB) é o do arquivo parado no Storage; o do vídeo é o do
 * CANAL, e é este que decide se o envio acontece. Reusar `MAX_VIDEO_BYTES` (a
 * mesma constante que a abordagem com vídeo lê) evita um segundo número para a
 * mesma regra: acima de 16 MB o provider recusa depois de o arquivo já ter sido
 * copiado, e o cliente fica com a promessa sem o vídeo.
 */
export const TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL = MAX_VIDEO_BYTES;

/**
 * O prefixo do arquivo copiado na pasta da conversa.
 *
 * Determinístico de propósito, como `catalogo-` nas fotos (0390): reenviar o
 * mesmo material, ou o replay de um job que caiu depois da cópia, reaproveita o
 * arquivo em vez de encher a cota de Storage do cliente com duplicatas.
 */
export const PREFIXO_DO_MATERIAL_NA_CONVERSA = 'material-';

/** O que o material pode ser enviado como. */
export type TipoDeMaterial = Extract<TipoDeMidiaComLegenda, 'document' | 'image' | 'video'>;

/** A forma do arquivo que a rota de upload grava em `crm-materiais`. */
const FORMA_DO_ARQUIVO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

/**
 * O caminho É desta organização, na forma que a rota de upload gera?
 *
 * ⚠️ Quem LÊ confere, não só quem escreve. A coluna é gravável pelo PostgREST e
 * a cópia é por service role (sem RLS): sem esta conferência, um caminho de
 * outra organização gravado na linha viraria um arquivo alheio assinado e
 * enviado ao cliente desta.
 */
export function materialPertenceAOrganizacao(caminho: string, orgId: string): boolean {
  const prefixo = `${orgId}/`;
  if (!caminho.startsWith(prefixo)) return false;
  return FORMA_DO_ARQUIVO.test(caminho.slice(prefixo.length));
}

/** O nome que o arquivo do material recebe na pasta da conversa. */
export function nomeDoMaterialNaConversa(caminho: string): string {
  const base = caminho.split('/').pop() ?? '';
  return `${PREFIXO_DO_MATERIAL_NA_CONVERSA}${base}`;
}

/**
 * O nome com que o CLIENTE recebe o arquivo: o nome que a empresa deu ao
 * material, com a extensão do arquivo guardado. Sem ele o WhatsApp mostraria o
 * basename da cópia, `material-<uuid>.pdf` — o defeito que o #4457 tirou do
 * envio do Inbox. A barra vira hífen antes da guarda, que só guarda o último
 * segmento: "Tabela 2026/2027" não pode virar "2027.pdf".
 */
export function nomeDoMaterialParaOCliente(nome: string, caminho: string): string | null {
  const extensao = /\.[a-z0-9]{1,8}$/i.exec(caminho)?.[0] ?? '';
  const base = nome.replace(/[\\/]+/g, '-').trim();
  const comExtensao = base.toLowerCase().endsWith(extensao.toLowerCase()) ? base : `${base}${extensao}`;
  return nomeDeArquivoSeguro(comExtensao);
}

/** O destino da cópia: `whatsapp-media/<org>/<conversa>/material-<arquivo>`. */
export function destinoDoMaterialNoConversa(
  orgId: string,
  conversationId: string,
  caminho: string,
): string {
  return `${orgId}/${conversationId}/${nomeDoMaterialNaConversa(caminho)}`;
}

/**
 * O MIME EFETIVO do material, com o `octet-stream` rebaixado a "não declarado".
 *
 * Devolver `null` não é perder informação: é dizer a verdade — um
 * `octet-stream` gravado na linha não identifica arquivo nenhum.
 */
function mimeDeclarado(mime: string | null | undefined): string | null {
  const limpo = (mime ?? '').split(';')[0]!.trim().toLowerCase();
  if (limpo === '' || limpo === 'application/octet-stream') return null;
  return limpo;
}

/**
 * O caminho como URL — para a régua ÚNICA poder ler a extensão.
 *
 * `classificarMidiaComLegenda` recebe uma URL (é o campo do editor dos passos
 * automáticos) e tira a extensão do `pathname`. O `storage_path` do material é
 * um CAMINHO de bucket, não uma URL: sem esta conversão, `new URL("org/x.pdf")`
 * lança, a extensão some e um material sem MIME declarado seria recusado por um
 * detalhe de forma — não por não ser identificável. O esquema `file:` preserva o
 * caminho inteiro e não inventa host.
 */
function caminhoComoUrl(caminho: string): string {
  return caminho.includes('://') ? caminho : `file:///${caminho}`;
}

/**
 * O tipo COM QUE este material pode sair, ou o motivo da recusa.
 *
 * PDF, imagem e vídeo (MP4, 3GP, MOV) passam; `.webm` (e qualquer extensão que
 * a régua não nomeia, sem MIME declarado) é RECUSADO — a mesma extensão serve a
 * áudio e a vídeo, e mandar um como o outro é o envio errado que ninguém vê.
 * ÁUDIO declarado também não passa: nota de voz tem outro caminho e não é
 * material da empresa (#5326 manteve o freio).
 *
 * A recusa carrega `code` para o caminho de envio devolver o mesmo código que
 * já devolvia — o modelo lê `motivo`, o log lê `code`.
 */
export function tipoDeMaterial(
  caminho: string,
  mime: string | null | undefined,
): { ok: true; type: TipoDeMaterial; mime: string } | { ok: false; code: 'material_tipo_recusado'; motivo: string } {
  const classificada = classificarMidiaComLegenda(caminhoComoUrl(caminho), mimeDeclarado(mime));
  if (!classificada.ok) {
    return {
      ok: false,
      code: 'material_tipo_recusado',
      motivo:
        'Este material não tem tipo identificável (nem MIME reconhecido, nem extensão conhecida), ' +
        'e não é enviado: mandá-lo como "arquivo genérico" faria o cliente receber algo que ninguém ' +
        'sabe o que é. Suba o material em PDF, imagem ou vídeo MP4.',
    };
  }
  if (classificada.type !== 'document' && classificada.type !== 'image' && classificada.type !== 'video') {
    return {
      ok: false,
      code: 'material_tipo_recusado',
      motivo:
        `Este material é ${classificada.type}, e material da empresa sai como DOCUMENTO ` +
        '(PDF, planilha, apresentação), IMAGEM ou VÍDEO (MP4, 3GP, MOV). ' +
        'Áudio tem o caminho da nota de voz e não é material — converta o arquivo antes de cadastrá-lo.',
    };
  }
  return { ok: true, type: classificada.type, mime: classificada.mime };
}

/**
 * O teto de tamanho DESTE material.
 *
 * Vídeo tem o teto do WhatsApp (16 MB); documento e imagem, o do bucket (50 MB).
 * O teto por tipo existe porque o bucket não sabe o que é vídeo: um MP4 de 40 MB
 * cabe no Storage e morre no provider.
 */
export function tamanhoMaximoDoMaterial(type: TipoDeMaterial): number {
  return type === 'video' ? TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL : TAMANHO_MAXIMO_DO_MATERIAL;
}

/**
 * O arquivo cabe no canal? Recusa com `code` e texto que o MODELO lê.
 *
 * A régua é uma só para a lista e para o envio — quem confere o tamanho no
 * preparo não pode aceitar o que a lista escondeu. O texto nomeia o teto do TIPO
 * (16 MB no vídeo), porque "acima do limite" sem número não ensina nada.
 */
export function tamanhoDoMaterialAceito(
  type: TipoDeMaterial,
  tamanho: number,
): { ok: true } | { ok: false; code: 'material_tamanho_invalido' | 'material_grande_demais'; motivo: string } {
  if (!Number.isFinite(tamanho) || tamanho <= 0) {
    return {
      ok: false,
      code: 'material_tamanho_invalido',
      motivo:
        'o arquivo deste material está vazio ou sem tamanho registrado — ele não é enviado. ' +
        'Avise a equipe; responda sem prometer o material.',
    };
  }
  const maximo = tamanhoMaximoDoMaterial(type);
  if (tamanho > maximo) {
    return {
      ok: false,
      code: 'material_grande_demais',
      motivo:
        `o arquivo deste material tem ${tamanhoLegivel(tamanho)}, acima do limite de ` +
        `${tamanhoLegivel(maximo)} para ${type === 'video' ? 'vídeo no WhatsApp' : 'material'} — ` +
        'ele não é enviado. Avise a equipe; responda sem prometer o material.',
    };
  }
  return { ok: true };
}

/**
 * O canal entrega este material?
 *
 * Instagram (direct) aceita PDF e imagem — nada de planilha, apresentação, zip,
 * texto ou VÍDEO. É a regra do canal, não preferência: recusar aqui é o que
 * evita a ferramenta prometer ao modelo um envio que o transporte vai falhar.
 */
export function materialCompativelComCanal(
  type: TipoDeMaterial,
  mime: string,
  canal: string | null | undefined,
): boolean {
  if ((canal ?? '').toLowerCase() !== 'instagram') return true;
  return type === 'image' || mime === 'application/pdf';
}

/** O motivo, em texto que o MODELO lê, de o canal não aceitar este material. */
export function motivoIncompativelComCanal(canal: string): string {
  return (
    `O canal desta conversa é ${canal}, que só entrega PDF e imagem. ` +
    'Este material não pode ser enviado aqui — ofereça o conteúdo em texto ou diga que ' +
    'a empresa envia o arquivo por outro canal.'
  );
}

/** Bytes em texto curto para a mensagem de recusa. */
export function tamanhoLegivel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
