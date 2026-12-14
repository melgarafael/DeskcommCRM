"use client";

/**
 * A MÍDIA DA CAMPANHA POR QR NA TELA (#5310).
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
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { tamanhoLegivel } from "@/lib/materiais/materiais";
import {
  classificarMidiaDaAbordagem,
  type MidiaDaAbordagem,
} from "@/lib/prospecting/midia-da-abordagem";

export function ArquivoDaCampanha({
  valor,
  onChange,
}: {
  valor: MidiaDaAbordagem | undefined;
  onChange: (midia: MidiaDaAbordagem | undefined) => void;
}) {
  const t = useT();
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [nome, setNome] = useState<string | null>(null);
  const classificada = valor ? classificarMidiaDaAbordagem(valor) : null;

  async function enviarArquivo(file: File | undefined) {
    if (!file) return;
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
      setNome(json.data.nome);
      onChange(json.data.midia);
    } catch {
      setErro(t("Não foi possível enviar o arquivo."));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor="campanha-arquivo">{t("Imagem, vídeo ou PDF (opcional)")}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="campanha-arquivo"
          type="file"
          aria-label={t("Enviar um arquivo do computador")}
          accept="image/jpeg,image/png,image/webp,video/mp4,video/3gpp,video/quicktime,application/pdf"
          disabled={enviando}
          onChange={(e) => {
            void enviarArquivo(e.target.files?.[0]);
            e.target.value = "";
          }}
          className="text-sm"
        />
        {enviando && <span className="text-xs text-muted-foreground">{t("Enviando o arquivo…")}</span>}
        {valor && !enviando && (
          <Button type="button" variant="ghost" size="sm" onClick={() => { onChange(undefined); setNome(null); }}>
            {t("Remover a mídia")}
          </Button>
        )}
      </div>
      {valor ? (
        <p className="text-sm text-muted-foreground">
          {classificada?.ok
            ? `${nome ?? t("Arquivo configurado")} · ${tamanhoLegivel(valor.media_size_bytes)}`
            : valor.storage_path}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            "Opcional. A mesma imagem (até 5 MB), vídeo (até 16 MB) ou PDF (até 50 MB) vai para toda a lista, com o texto acima como legenda.",
          )}
        </p>
      )}
      {erro && <p className="text-sm text-destructive">{erro}</p>}
    </div>
  );
}
