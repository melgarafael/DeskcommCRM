/**
 * Biblioteca de imagens padrão da organização (grade de horários, planos...).
 *
 * A IA só enxerga APELIDOS (slug) + "quando usar"; o arquivo vive no bucket
 * `whatsapp-media` em `<org>/library/<slug>.<ext>` e é COPIADO para a pasta da
 * conversa na hora do envio (o handler de envio só aceita arquivo dentro de
 * `<org>/<conversa>/`). Tabela: ai_media_library.
 */
import type pg from 'pg';

export const MAX_IMAGENS_POR_TURNO = 2;
export const MEDIA_BUCKET = 'whatsapp-media';

export interface MediaLibraryItem {
  slug: string;
  title: string;
  when_to_use: string;
  storage_path: string;
  mime: string;
  size_bytes: number | null;
  default_caption: string | null;
}

export async function loadMediaLibrary(pool: pg.Pool, organizationId: string): Promise<MediaLibraryItem[]> {
  try {
    const { rows } = await pool.query<MediaLibraryItem>(
      `select slug, title, when_to_use, storage_path, mime, size_bytes, default_caption
       from ai_media_library
       where organization_id = $1 and enabled
       order by slug`,
      [organizationId],
    );
    return rows;
  } catch {
    // Tabela ausente/erro de leitura = sem biblioteca: o agente segue só com texto.
    return [];
  }
}

export function describeSendImage(items: MediaLibraryItem[]): string {
  const lista = items.map((i) => `- "${i.slug}": ${i.title}. Use quando: ${i.when_to_use}`).join('\n');
  return (
    'Envia UMA imagem padrão da empresa ao lead desta conversa. Use SEMPRE junto com uma resposta em texto ' +
    '(send_message), nunca no lugar dela, e só quando a imagem ajuda a responder o que a pessoa perguntou. ' +
    'Não repita uma imagem já enviada na conversa; no máximo ' +
    MAX_IMAGENS_POR_TURNO +
    ' imagens por resposta. Imagens disponíveis:\n' +
    lista
  );
}

/** Já existe imagem desta biblioteca (mesmo slug) enviada nesta conversa? */
export async function imagemJaEnviada(
  pool: pg.Pool,
  organizationId: string,
  conversationId: string,
  slug: string,
): Promise<boolean> {
  const { rows } = await pool.query(
    `select 1 from messages
     where organization_id = $1 and conversation_id = $2 and direction = 'outbound'
       and metadata->>'library_slug' = $3 and status <> 'failed'
     limit 1`,
    [organizationId, conversationId, slug],
  );
  return rows.length > 0;
}

interface StorageLike {
  storage: {
    from(bucket: string): {
      copy(from: string, to: string): Promise<{ error: { message: string } | null }>;
    };
  };
}

/** Copia o arquivo da biblioteca para a pasta da conversa (mesmo bucket). */
export async function copyLibraryImage(
  supabase: StorageLike,
  from: string,
  to: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const { error } = await supabase.storage.from(MEDIA_BUCKET).copy(from, to);
    if (error) return { ok: false, reason: error.message.slice(0, 160) };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err instanceof Error ? err.message : String(err)).slice(0, 160) };
  }
}

export function extensionOf(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}
