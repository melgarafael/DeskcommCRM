"use client";

/**
 * A MÍDIA DA CAMPANHA POR QR NA TELA (#5310, #6888).
 *
 * O número por QR já mandava texto livre; este campo acrescenta UMA imagem,
 * vídeo ou PDF, igual para toda a lista. O arquivo NÃO vai no corpo da
 * campanha: a tela sobe pela rota `/api/v1/campaigns/midia`, que fareja os
 * BYTES e devolve o descritor (`storage_path`, mime, tamanho) — e é esse
 * descritor que a campanha guarda. O envio assina a URL no servidor, depois de
 * conferir que o caminho é da pasta desta organização.
 *
 * Só o modo texto oferece o campo: no número oficial a mídia é o cabeçalho do
 * modelo aprovado, e a API recusa mídia em campanha de modelo.
 */
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { tamanhoLegivel } from "@/lib/materiais/materiais";
import {
  classificarMidiaDaAbordagem,
  type MidiaDaAbordagem,
  type TipoDeMidiaDaAbordagem,
} from "@/lib/prospecting/midia-da-abordagem";
import { ArrowsClockwise, FileText, ImageIcon, Trash, UploadSimple, VideoCamera } from "@/lib/ui/icons";

const ACCEPT_DA_MIDIA =
  "image/jpeg,image/png,image/webp,video/mp4,video/3gpp,video/quicktime,application/pdf";

function IconeDoTipo({ tipo }: { tipo: TipoDeMidiaDaAbordagem | null }) {
  if (tipo === "video") return <VideoCamera className="size-6" aria-hidden />;
  if (tipo === "document") return <FileText className="size-6" aria-hidden />;
  return <ImageIcon className="size-6" aria-hidden />;
}

export function ArquivoDaCampanha({
  valor,
  onChange,
  urlInicial,
}: {
  valor: MidiaDaAbordagem | undefined;
  onChange: (midia: MidiaDaAbordagem | undefined) => void;
  /** URL assinada da mídia já salva no servidor (ex.: tela de edição). */
  urlInicial?: string | null;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [arrastando, setArrastando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [nome, setNome] = useState<string | null>(null);
  const [urlLocal, setUrlLocal] = useState<string | null>(null);
  const [substituido, setSubstituido] = useState(false);
  const classificada = valor ? classificarMidiaDaAbordagem(valor) : null;
  const tipo = classificada?.ok ? classificada.tipo : null;
  const urlDaImagem =
    valor && tipo === "image" ? (urlLocal ?? (substituido ? null : (urlInicial ?? null))) : null;

  useEffect(() => {
    return () => {
      if (urlLocal && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(urlLocal);
      }
    };
  }, [urlLocal]);

  function atualizarUrlLocal(proxima: string | null) {
    setUrlLocal((atual) => {
      if (atual && atual !== proxima && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(atual);
      }
      return proxima;
    });
  }

  function abrirSeletor() {
    if (enviando) return;
    inputRef.current?.click();
  }

  async function enviarArquivo(file: File | undefined) {
    if (!file || enviando) return;
    setErro(null);
    setEnviando(true);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const res = await fetch("/api/v1/campaigns/midia", { method: "POST", body: form });
      const json = (await res.json().catch(() => null)) as
        | { data?: { midia: MidiaDaAbordagem; nome: string }; error?: { message?: string } }
        | null;
      if (!res.ok || !json?.data) {
        setErro(json?.error?.message ?? t("Não foi possível enviar o arquivo."));
        return;
      }
      const conferida = classificarMidiaDaAbordagem(json.data.midia);
      if (!conferida.ok) {
        setErro(conferida.motivo);
        return;
      }
      const previa =
        conferida.tipo === "image" &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(file)
          : null;
      atualizarUrlLocal(previa);
      setSubstituido(true);
      setNome(json.data.nome);
      onChange(json.data.midia);
    } catch {
      setErro(t("Não foi possível enviar o arquivo."));
    } finally {
      setEnviando(false);
    }
  }

  function removerMidia() {
    atualizarUrlLocal(null);
    setSubstituido(true);
    setNome(null);
    setErro(null);
    onChange(undefined);
  }

  function aoSoltar(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setArrastando(false);
    if (enviando) return;
    const arquivo = e.dataTransfer.files?.[0];
    if (arquivo) void enviarArquivo(arquivo);
  }

  const rotuloTipo =
    tipo === "image"
      ? t("Imagem")
      : tipo === "video"
        ? t("Vídeo")
        : tipo === "document"
          ? t("PDF")
          : t("Arquivo configurado");

  return (
    <div className="space-y-2">
      <Label id="campanha-arquivo-rotulo" htmlFor="campanha-arquivo">{t("Imagem, vídeo ou PDF (opcional)")}</Label>

      <input
        ref={inputRef}
        id="campanha-arquivo"
        type="file"
        aria-label={t("Enviar um arquivo do computador")}
        accept={ACCEPT_DA_MIDIA}
        disabled={enviando}
        onChange={(e) => {
          void enviarArquivo(e.target.files?.[0]);
          e.target.value = "";
        }}
        // Fora da ordem do Tab: o caminho do teclado é o botão visível
        // ("Escolher arquivo" / "Trocar"). Sem isto o foco parava num
        // elemento invisível. O <Label> e o `inputRef.click()` seguem abrindo.
        tabIndex={-1}
        className="sr-only"
      />

      {valor ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!enviando) setArrastando(true);
          }}
          onDragLeave={() => setArrastando(false)}
          onDrop={aoSoltar}
          className={`flex flex-wrap items-center gap-3 rounded-lg border p-3 transition-colors ${
            arrastando ? "border-primary bg-primary/5" : "border-border bg-surface"
          }`}
        >
          {urlDaImagem ? (
            <img
              src={urlDaImagem}
              alt={nome ?? t("Mídia anexada")}
              className="size-14 shrink-0 rounded-md border border-border object-cover"
            />
          ) : (
            <div className="flex size-14 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <IconeDoTipo tipo={tipo} />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{nome ?? rotuloTipo}</p>
            <p className="text-xs text-muted-foreground">
              {classificada?.ok
                ? `${rotuloTipo} · ${tamanhoLegivel(valor.media_size_bytes)}`
                : valor.storage_path}
            </p>
            {enviando && (
              <p className="mt-0.5 text-xs text-muted-foreground">{t("Enviando o arquivo…")}</p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={enviando}
              onClick={abrirSeletor}
              aria-describedby="campanha-arquivo-rotulo"
            >
              <ArrowsClockwise className="mr-1.5 size-3.5" aria-hidden />
              {t("Trocar")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={enviando}
              onClick={removerMidia}
              aria-label={t("Remover a mídia")}
            >
              <Trash className="mr-1.5 size-3.5" aria-hidden />
              {t("Remover")}
            </Button>
          </div>
        </div>
      ) : (
        // A área é alvo de clique e de arraste para o mouse, mas NÃO é um
        // controle: com o botão "Escolher arquivo" dentro, role="button" aqui
        // seria nested-interactive no axe (o mesmo conserto do KanbanCard).
        // O teclado e o leitor de tela usam o botão.
        <div
          data-testid="dropzone-da-campanha"
          onClick={abrirSeletor}
          onDragOver={(e) => {
            e.preventDefault();
            if (!enviando) setArrastando(true);
          }}
          onDragLeave={() => setArrastando(false)}
          onDrop={aoSoltar}
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-5 text-center transition-colors ${
            arrastando
              ? "border-primary bg-primary/5"
              : "border-border bg-surface/50 hover:border-muted-foreground/50 hover:bg-muted/30"
          } ${enviando ? "cursor-wait opacity-70" : ""}`}
        >
          <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <UploadSimple className="size-5" aria-hidden />
          </div>
          <div className="space-y-0.5">
            <p className="text-sm font-medium">
              {enviando
                ? t("Enviando o arquivo…")
                : arrastando
                  ? t("Solte o arquivo aqui")
                  : t("Arraste o arquivo aqui ou clique para escolher")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                "Opcional. A mesma imagem (até 5 MB), vídeo (até 16 MB) ou PDF (até 50 MB) vai para toda a lista, com o texto acima como legenda.",
              )}
            </p>
          </div>
          {!enviando && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              // O leitor de tela anunciava só "Escolher arquivo, botão": a
              // descrição diz de que campo é o arquivo.
              aria-describedby="campanha-arquivo-rotulo"
              onClick={(e) => {
                e.stopPropagation();
                abrirSeletor();
              }}
            >
              {t("Escolher arquivo")}
            </Button>
          )}
        </div>
      )}

      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </div>
  );
}
