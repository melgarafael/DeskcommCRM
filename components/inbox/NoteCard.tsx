"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { format } from "date-fns";
import { useT } from "@/hooks/i18n/useT";
import { Note as NoteIcon, Trash } from "@/lib/ui/icons";
import type { Note } from "@/lib/types/messaging";
import { procedenciaDaNota, type NotaDoLead } from "@/lib/conversas/notas-do-lead";

import { AudioPlayer } from "@/components/inbox/media/AudioPlayer";
import { DocumentCard } from "@/components/inbox/media/DocumentCard";
import { ImageMedia } from "@/components/inbox/media/ImageMedia";
import { MediaUnavailable } from "@/components/inbox/media/MediaUnavailable";
import { VideoMedia } from "@/components/inbox/media/VideoMedia";
import { TextoComLinks } from "@/components/inbox/TextoComLinks";
import { kindFromMime } from "@/lib/messaging/media/upload-validation";
import { partesDoCorpo } from "@/lib/notifications/mentions";
import { cn } from "@/lib/utils";

/**
 * O anexo da nota interna (#1863, F3).
 *
 * A URL é a da ROTA DA NOTA, não a de mensagem: `/notes/{id}/media` devolve um
 * 302 para signed URL de 60 s no bucket `internal-media`. Um anexo de nota não
 * tem `messages.id`, e servir pela rota de mensagem seria servir pelo caminho
 * que leva ao cliente.
 *
 * O tipo não vem do banco: `conversation_notes` guarda só o mime GRAVADO, e
 * `kindFromMime` é o MESMO corte que decidiu se o upload era aceito — o que
 * renderiza é necessariamente o que passou pela validação. Mime que a função não
 * conhece cai em documento, o fallback que sempre dá para baixar o arquivo.
 *
 * ─── O anexo que o PRAZO apagou (#3756) ──────────────────────────────────────
 *
 * A retenção por idade da 0572 zera os três ponteiros da nota, e até aqui o
 * "sem caminho" era lido como "nota só de texto": o operador lia a nota e não
 * sabia que ali havia um arquivo. A mensagem já tinha o seu aviso desde a 0557;
 * a nota passa a ter o equivalente, no lugar do anexo e no MESMO desenho — o
 * `MediaUnavailable` que a bolha usa (`MessageBubble`, ramo `mediaExpirada`),
 * não um segundo cartão inventado aqui: dois avisos para a mesma política
 * ensinariam dois vocabulários. A marca (`media_expired_at`, com os dias que a
 * política tinha no instante da remoção) é o que distingue os dois casos: sem
 * ela, nota apagada e nota que nunca teve anexo são a mesma coisa.
 */
/** Nota de conversa (a de sempre) ou nota do lead vinda de outra conversa/do negócio (12/12). */
type NotaNoFio = Note | NotaDoLead;

export function NoteMedia({ note }: { note: NotaNoFio }) {
  const t = useT();
  if (!note.media_storage_path) {
    // O aviso carrega os DIAS, como o da mensagem: "por política" sem o número
    // é promessa sem medida. Nota marcada por uma versão que não gravava os
    // dias (ou marca sem valor) cai no texto genérico, nunca em erro.
    if (!note.media_expired_at) return null; // nota só de texto
    const aviso =
      typeof note.media_retention_days === "number"
        ? t("Anexo da nota apagado pela política de retenção ({n} dias)").replace(
            "{n}",
            String(note.media_retention_days),
          )
        : t("Anexo da nota apagado pela política de retenção.");
    return (
      <div className="mt-1.5">
        <MediaUnavailable detalhe={aviso} />
      </div>
    );
  }
  // Nota do negócio não mora em conversa e não tem anexo: nada a servir.
  if (!note.conversation_id) return null;
  const src = `/api/v1/conversations/${note.conversation_id}/notes/${note.id}/media`;
  switch (kindFromMime(note.media_mime ?? "") ?? "document") {
    case "image":
      return (
        <div className="mt-1.5">
          <ImageMedia messageId={note.id} src={src} alt={t("Imagem da nota interna")} />
        </div>
      );
    case "video":
      return (
        <div className="mt-1.5">
          <VideoMedia messageId={note.id} src={src} />
        </div>
      );
    case "audio":
      return (
        <div className="mt-1.5">
          <AudioPlayer messageId={note.id} src={src} isOutbound={false} />
        </div>
      );
    default:
      return (
        <div className="mt-1.5">
          <DocumentCard
            messageId={note.id}
            src={src}
            mime={note.media_mime}
            sizeBytes={note.media_size_bytes}
            storagePath={note.media_storage_path}
            isOutbound={false}
          />
        </div>
      );
  }
}

interface Props {
  note: NotaNoFio;
  onDelete?: () => void;
}

/** Onda 5.2: nota interna inline no thread — nunca vai ao cliente, destaque âmbar (token `warning`). */
export function NoteCard({ note, onDelete }: Props) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const time = format(new Date(note.created_at), "HH:mm", { locale: localeDaData });
  const procedencia = procedenciaDaNota(note, t);

  return (
    <div className="group flex w-full min-w-0 justify-center px-4 py-1" data-origem-da-nota={procedencia ? "de-fora" : undefined}>
      <div
        className={cn(
          "max-w-[85%] min-w-0 rounded-xl border bg-warning-bg px-3 py-2 text-sm text-warning-fg shadow-sm",
          procedencia ? "border-dashed border-warning/60" : "border-warning/40",
        )}
      >
        {procedencia && (
          <div className="mb-0.5 text-[10px] font-medium uppercase tracking-wide opacity-70 wrap-anywhere" data-procedencia-da-nota>
            {procedencia}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold opacity-80">
            <NoteIcon size={12} weight="fill" aria-hidden />
            <span>{note.created_by_name ?? t("Alguém")}</span>
            <span aria-hidden>·</span>
            <span>{t("Nota interna · só o time vê")}</span>
          </div>
          {onDelete && (
            // Visível por padrão (toque e leitor de tela), escondido SÓ onde
            // existe hover, revelado pelo hover do grupo e pelo foco do
            // teclado — o mesmo contrato do botão de opções da mensagem em
            // `MessageBubble.tsx` (#4562). Antes o `opacity-0` era
            // incondicional: quem tabulava até aqui pousava num botão
            // invisível, e no celular ele nunca aparecia.
            <button
              type="button"
              onClick={onDelete}
              className="opacity-100 transition-opacity hover:text-destructive [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 rounded-md"
              aria-label={t("Excluir nota")}
            >
              <Trash size={12} weight="bold" />
            </button>
          )}
        </div>
        <NoteMedia note={note} />
        {/* Nota só de anexo (imagem colada sem legenda) chega com `body` vazio:
            renderizar o `<p>` assim mesmo deixaria um parágrafo fantasma de
            altura nula entre o arquivo e a hora.

            O corpo é partido por `partesDoCorpo`: a menção gravada pelo
            autocompletar (#2372) sai daqui como `@Ana Lima` realçada, e não
            como `@[Ana Lima](mencao:2f9c…)` — o token é coisa de banco. O nome
            vem do próprio corpo, sem ir buscar cadastro em lugar nenhum. */}
        {note.body && (
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere leading-snug">
            {partesDoCorpo(note.body).map((parte, i) =>
              parte.mencao ? (
                <span key={i} className="rounded-sm bg-warning/25 px-0.5 font-semibold">
                  {`@${parte.mencao.nome}`}
                </span>
              ) : (
                <span key={i}><TextoComLinks texto={parte.texto} /></span>
              ),
            )}
          </p>
        )}
        <div className="mt-1 text-right text-[10px] opacity-70">{time}</div>
      </div>
    </div>
  );
}
