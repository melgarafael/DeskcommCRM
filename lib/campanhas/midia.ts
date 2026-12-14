/**
 * A MÍDIA DA CAMPANHA POR QR (#5310).
 *
 * Número por QR não manda modelo aprovado: manda texto livre — e agora texto
 * com UMA imagem, vídeo ou PDF, a mesma para toda a lista. O arquivo NÃO viaja
 * no corpo da requisição nem no código da campanha: a campanha guarda a
 * REFERÊNCIA (`{org}/campaigns/<uuid>.<ext>` no bucket privado das mídias) e o
 * servidor confere a posse antes de gravar e antes de assinar a URL do envio.
 *
 * ── Por que REFERÊNCIA, e não o arquivo embutido ────────────────────────────
 *
 * Referência (caminho no Storage) mantém o banco pequeno, permite trocar o
 * arquivo sem regravar a campanha e — o que importa — deixa a checagem de
 * acesso no SERVIDOR: o caminho só é aceito sob `{org}/campaigns/` da
 * organização autenticada. Um base64 no corpo (ou no "código" da campanha)
 * seria opaco para o Storage, furaria a cota e ainda entregaria o arquivo de
 * outra organização a quem adivinhasse o id.
 *
 * ── A régua é UMA SÓ ────────────────────────────────────────────────────────
 *
 * Tipo e tamanho são os da Prospecção (`classificarMidiaDaAbordagem`, a mesma
 * do upload e do worker): imagem até 5 MB, vídeo até 16 MB, PDF até 50 MB.
 * Aqui não há mapa de MIME próprio para divergir depois.
 *
 * ── Mídia é do modo `text` ──────────────────────────────────────────────────
 *
 * O número oficial continua no modelo aprovado, e a mídia dele é o cabeçalho
 * do modelo — não este campo. Quem garante isso no banco é o CHECK da migration
 * da fatia (`campaigns_midia_so_no_texto_check`), e na rota a mesma decisão de
 * `decidirConteudo`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ConteudoDoEnvio } from "./modelo";
import {
  BUCKET_DA_MIDIA_DA_CAMPANHA,
  VALIDADE_DA_URL_DA_MIDIA_S,
  classificarMidiaDaAbordagem,
  type MidiaDaAbordagem,
  type TipoDeMidiaDaAbordagem,
} from "@/lib/prospecting/midia-da-abordagem";
import { TETO_DE_LEGENDA } from "@/lib/prospecting/midia-da-abordagem";

/** A pasta da campanha dentro do bucket: uma campanha não pertence a conversa. */
export const PASTA_DA_MIDIA_DA_CAMPANHA = "campaigns";

/** O descritor guardado na campanha — o mesmo vocabulário da Prospecção. */
export type MidiaDaCampanha = MidiaDaAbordagem;

/**
 * O teto da legenda: com mídia, o texto vai como legenda da mensagem, e o
 * WhatsApp corta acima disso. Recusar na gravação é melhor que cortar no envio.
 */
export const TETO_DE_LEGENDA_DA_CAMPANHA = TETO_DE_LEGENDA;

/** O nome do arquivo: `<uuid>.<ext>`, gerado pela rota de upload, nunca do cliente. */
const NOME_DO_ARQUIVO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

/**
 * O caminho pertence a ESTA organização e à pasta de campanhas?
 *
 * É a checagem de acesso da fatia. Fechada de propósito: `..`, caminho absoluto,
 * pasta de conversa (`{org}/<numero>/…`) e caminho de outra organização são
 * recusados. Sem isso, um cliente poderia apontar a campanha para a mídia de
 * uma conversa alheia e o servidor assinaria a URL com a service role.
 */
export function midiaPertenceACampanha(organizationId: string, storagePath: string): boolean {
  if (!organizationId || !storagePath) return false;
  if (storagePath.startsWith("/") || storagePath.includes("..")) return false;
  const prefixo = `${organizationId}/${PASTA_DA_MIDIA_DA_CAMPANHA}/`;
  if (!storagePath.startsWith(prefixo)) return false;
  return NOME_DO_ARQUIVO.test(storagePath.slice(prefixo.length));
}

export type ConferenciaDaMidia =
  | { ok: true; tipo: TipoDeMidiaDaAbordagem; mime: string }
  | { ok: false; motivo: string };

/** Acesso primeiro, depois tipo e tamanho: recusar por tamanho um caminho alheio esconde o problema real. */
export function conferirMidiaDaCampanha(
  organizationId: string,
  midia: MidiaDaCampanha,
): ConferenciaDaMidia {
  if (!midiaPertenceACampanha(organizationId, midia.storage_path))
    return {
      ok: false,
      motivo:
        "A mídia da campanha precisa ser um arquivo enviado por esta organização pela própria tela da campanha.",
    };
  const classificada = classificarMidiaDaAbordagem(midia);
  if (!classificada.ok) return { ok: false, motivo: classificada.motivo };
  return { ok: true, tipo: classificada.tipo, mime: classificada.mime };
}

/** As colunas da campanha que guardam a referência — `null` limpa a mídia. */
export function colunasDaMidia(midia: MidiaDaCampanha | null | undefined): {
  midia_storage_path: string | null;
  midia_media_mime: string | null;
  midia_media_size_bytes: number | null;
} {
  return {
    midia_storage_path: midia?.storage_path ?? null,
    midia_media_mime: midia?.media_mime ?? null,
    midia_media_size_bytes: midia?.media_size_bytes ?? null,
  };
}

/** O descritor lido da linha da campanha; `null` quando não há mídia. */
export function lerMidiaDaCampanha(linha: {
  midia_storage_path?: string | null;
  midia_media_mime?: string | null;
  midia_media_size_bytes?: number | null;
}): MidiaDaCampanha | null {
  const caminho = linha.midia_storage_path?.trim();
  const mime = linha.midia_media_mime?.trim();
  const tamanho = Number(linha.midia_media_size_bytes ?? 0);
  if (!caminho || !mime || !Number.isFinite(tamanho) || tamanho <= 0) return null;
  return { storage_path: caminho, media_mime: mime, media_size_bytes: tamanho };
}

/**
 * O conteúdo que o despacho manda: com mídia, a mensagem é do TIPO dela e o
 * texto vira legenda — nunca um `text` vazio, que era o defeito da fatia.
 */
export function conteudoDeEnvioDaCampanha(args: {
  corpo: string;
  midia: { tipo: TipoDeMidiaDaAbordagem; mime: string; url: string } | null;
}): ConteudoDoEnvio {
  if (!args.midia) return { type: "text", body: args.corpo };
  return {
    type: args.midia.tipo,
    body: args.corpo,
    media_url: args.midia.url,
    media_mime: args.midia.mime,
  };
}

export type MidiaProntaDaCampanha =
  | { ok: true; tipo: TipoDeMidiaDaAbordagem; mime: string; url: string }
  | { ok: false; motivo: string };

/**
 * Confere a referência e assina a URL do arquivo que JÁ está no Storage.
 *
 * Assinatura falha = RECUSA, não "manda só o texto": a campanha foi configurada
 * com aquele arquivo, e entregar outra mensagem é efeito que ninguém pediu.
 */
export async function prepararMidiaDaCampanha(
  admin: SupabaseClient,
  organizationId: string,
  midia: MidiaDaCampanha | null | undefined,
): Promise<MidiaProntaDaCampanha | null> {
  if (!midia) return null;
  const conferida = conferirMidiaDaCampanha(organizationId, midia);
  if (!conferida.ok) return { ok: false, motivo: conferida.motivo };
  const { data, error } = await admin.storage
    .from(BUCKET_DA_MIDIA_DA_CAMPANHA)
    .createSignedUrl(midia.storage_path, VALIDADE_DA_URL_DA_MIDIA_S);
  const url = data?.signedUrl?.trim();
  if (error || !url)
    return {
      ok: false,
      motivo:
        "A mídia da campanha não pôde ser preparada: o arquivo configurado não está no Storage desta instalação. Envie o arquivo de novo antes de iniciar a campanha.",
    };
  return { ok: true, tipo: conferida.tipo, mime: conferida.mime, url };
}
