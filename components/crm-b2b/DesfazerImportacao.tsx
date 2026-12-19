"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";

type Previa = {
  apagaria: { contatos: number; pessoas: number; empresas: number };
  mantidos: Array<{ tipo: string; id: string; motivo: string }>;
};

const MOTIVOS: Record<string, string> = {
  ja_existia: "já existia antes desta importação",
  tem_atividade: "teve conversa, negócio ou outro registro depois",
  editado_depois: "foi editado depois da importação",
  tem_contato: "ainda tem contato ligado",
  tem_pessoa: "ainda tem pessoa ligada",
  vinculo_novo: "ganhou um vínculo novo depois",
  fundido: "foi fundido com outra ficha",
};

/** O 409 da rota traz `details.codigo`; a frase sai daqui, no idioma da tela. */
const FRASE_DO_CONFLITO: Record<string, string> = {
  ja_desfeito: "Esta importação já foi desfeita.",
  em_andamento: "A importação ainda não terminou.",
};

function codigoDoConflito(json: unknown): string | null {
  const codigo = (json as { error?: { details?: { codigo?: unknown } } } | null)?.error?.details?.codigo;
  return typeof codigo === "string" && codigo in FRASE_DO_CONFLITO ? codigo : null;
}

/**
 * "Desfazer importação" (A24): só o administrador. Mostra a PRÉVIA do que sairia e do que ficaria
 * (`GET .../undo`, que não apaga nada) e só apaga depois da confirmação (`POST .../undo`).
 */
export function DesfazerImportacao({
  batchId,
  onDesfeita,
}: {
  batchId: string;
  onDesfeita: () => void;
}) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [aplicando, setAplicando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const abrir = async () => {
    setAberto(true);
    setPrevia(null);
    setErro(null);
    setCarregando(true);
    try {
      const res = await fetch(`/api/v1/imports/${batchId}/undo`);
      const json = await res.json();
      // 409 (já desfeita, ainda não terminou): diz o que houve, no idioma da tela; nada falhou.
      const conflito = res.status === 409 ? codigoDoConflito(json) : null;
      if (conflito) {
        setErro(t(FRASE_DO_CONFLITO[conflito] as string));
        return;
      }
      if (!res.ok) throw new Error(json?.error?.message ?? "falha");
      setPrevia(json.data as Previa);
    } catch {
      setErro(t("Não foi possível calcular o que seria desfeito."));
    } finally {
      setCarregando(false);
    }
  };

  const confirmar = async () => {
    setAplicando(true);
    setErro(null);
    try {
      const res = await fetch(`/api/v1/imports/${batchId}/undo`, { method: "POST" });
      if (res.status === 409) {
        const conflito = codigoDoConflito(await res.json().catch(() => null));
        if (conflito) {
          setErro(t(FRASE_DO_CONFLITO[conflito] as string));
          // Outra aba já desfez: a lista se atualiza e passa a mostrar "Importação desfeita".
          if (conflito === "ja_desfeito") onDesfeita();
          return;
        }
      }
      if (!res.ok) throw new Error("falha");
      setAberto(false);
      onDesfeita();
    } catch {
      setErro(t("Não foi possível desfazer a importação. Nada foi apagado."));
    } finally {
      setAplicando(false);
    }
  };

  const total = previa
    ? previa.apagaria.contatos + previa.apagaria.pessoas + previa.apagaria.empresas
    : 0;
  const porMotivo = new Map<string, number>();
  for (const m of previa?.mantidos ?? []) {
    porMotivo.set(m.motivo, (porMotivo.get(m.motivo) ?? 0) + 1);
  }

  return (
    <>
      <Button variant="outline" onClick={abrir}>
        {t("Desfazer importação")}
      </Button>
      <Dialog open={aberto} onOpenChange={(v) => !aplicando && setAberto(v)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Desfazer esta importação?")}</DialogTitle>
            <DialogDescription>
              {t(
                "Só sai o que esta importação criou e que ainda não foi usado. O que já existia antes, ou teve conversa, negócio ou edição depois, fica.",
              )}
            </DialogDescription>
          </DialogHeader>
          {carregando && <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>}
          {previa && (
            <div className="flex flex-col gap-2 text-sm">
              <p>
                {t("Vão sair")}: {previa.apagaria.contatos}{" "}
                {previa.apagaria.contatos === 1 ? t("contato") : t("contatos")} ·{" "}
                {previa.apagaria.pessoas} {previa.apagaria.pessoas === 1 ? t("pessoa") : t("pessoas")} ·{" "}
                {previa.apagaria.empresas} {previa.apagaria.empresas === 1 ? t("empresa") : t("empresas")}
              </p>
              {porMotivo.size > 0 && (
                <div>
                  <p>{t("Ficam, e por quê")}:</p>
                  <ul className="list-disc pl-5">
                    {[...porMotivo.entries()].map(([motivo, n]) => (
                      <li key={motivo}>
                        {n} {t(MOTIVOS[motivo] ?? motivo)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {total === 0 && (
                <p className="text-muted-foreground">{t("Nada a desfazer neste lote.")}</p>
              )}
            </div>
          )}
          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={aplicando} onClick={() => setAberto(false)}>
              {t("Cancelar")}
            </Button>
            <Button
              variant="destructive"
              disabled={!previa || total === 0 || aplicando}
              onClick={confirmar}
            >
              {aplicando ? t("Desfazendo…") : t("Desfazer importação")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
