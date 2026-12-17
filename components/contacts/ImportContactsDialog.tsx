"use client";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ProgressoDosLotes } from "@/components/importacao/ProgressoDosLotes";
import { ErrosDaImportacao } from "@/components/importacao/ErrosDaImportacao";
import { useImportContacts } from "@/hooks/contacts/useImportContacts";
import {
  enviarEmLotes,
  falhaRecusada,
  linhaNaPlanilha,
  lerPlanilhaEmLotes,
  type PlanilhaEmLotes,
} from "@/lib/csv/lotes";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /**
   * #5649 — a etiqueta da LEVA: aplicada pelo servidor a todos os contatos
   * importados por este diálogo. A tela Nova campanha passa a etiqueta que ela
   * gerou e, ao terminar, filtra o público por ela. Ausente, o diálogo é o de
   * sempre (Contatos › Importar CSV).
   */
  etiquetaDaLeva?: string;
  /** #5649 — o desfecho da leva, para quem abriu o diálogo contar quem entrou. */
  aoImportar?: (desfecho: {
    importados: number;
    jaExistiam: number;
    /** #6227 — quantos contatos desta leva ENTRARAM na lista (ganharam a etiqueta dela). */
    entraramNaLista: number;
    etiqueta: string | null;
  }) => void;
}

interface Resumo {
  total_linhas: number;
  imported: number;
  skipped_duplicates: number;
  /** #5296 — contatos que já existiam e receberam etiqueta nova (opção ligada). */
  tagged_existing?: number;
  /** #5296 — etiquetas somadas nesses contatos. */
  tags_added?: number;
  /** #6227 — quem ganhou a etiqueta da leva; só quando o lote vai com etiqueta. */
  entraram_na_lista?: number;
  errors: Array<{ linha: number; motivo: string }>;
}

const RESUMO_VAZIO: Resumo = { total_linhas: 0, imported: 0, skipped_duplicates: 0, errors: [] };

/**
 * Diálogo de importação de contatos por CSV, de qualquer tamanho.
 *
 * A planilha é dividida em lotes no navegador (`lib/csv/lotes.ts`) e cada lote
 * vai numa requisição — a rota segue com o teto dela por requisição. O resumo
 * é a SOMA dos lotes, com as linhas de erro na numeração da planilha original.
 *
 * O resumo é mostrado NO diálogo (e não só em toast) porque erros por linha são
 * a parte que interessa — fechar sozinho esconderia o que o usuário veio
 * corrigir na planilha.
 *
 * Se um lote falha (rede, servidor), os anteriores já estão gravados: a tela diz
 * em que linha parou e oferece continuar dali. Reenviar é seguro porque a rota
 * pula contato que já existe; após falha, o resultado do lote é incerto.
 */
export function ImportContactsDialog({ open, onOpenChange, etiquetaDaLeva, aoImportar }: Props) {
  const t = useT();
  const { enviarLote, aoTerminar } = useImportContacts();
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelarRef = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [planilha, setPlanilha] = useState<PlanilhaEmLotes | null>(null);
  const [enviando, setEnviando] = useState(false);
  /** #5296 — desmarcada é o comportamento de sempre: duplicado é pulado. */
  const [acrescentarEtiquetas, setAcrescentarEtiquetas] = useState(false);
  const [resultadoIncerto, setResultadoIncerto] = useState(false);
  const [lotesFeitos, setLotesFeitos] = useState(0);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [parada, setParada] = useState<{
    lote: number;
    motivo: string;
    cancelado: boolean;
    recusado: boolean;
  } | null>(null);

  function reset() {
    setFile(null);
    setPlanilha(null);
    setResumo(null);
    setParada(null);
    setLotesFeitos(0);
    setResultadoIncerto(false);
    setAcrescentarEtiquetas(false);
  }

  // Fechar ZERA o diálogo, por qualquer caminho — Esc, X, Cancelar, Concluir ou
  // o pai baixando `open`. O reset ficava só no `onOpenChange` do Radix, e os
  // botões que chamam `onOpenChange(false)` direto passavam ao largo: reabrindo
  // depois do Cancelar, "acrescentar etiquetas" seguia marcada (prova pela tela
  // do #5296). Ajuste no render pelo `open`, como em `NewContactDialog`.
  const [abertoAntes, setAbertoAntes] = useState(open);
  if (open !== abertoAntes) {
    setAbertoAntes(open);
    if (!open) reset();
  }

  async function rodar(alvo: PlanilhaEmLotes, aPartirDe: number, base: Resumo) {
    setEnviando(true);
    setParada(null);
    cancelarRef.current = false;
    let acumulado = base;
    const desfecho = await enviarEmLotes(
      alvo.lotes,
      (lote) => enviarLote(lote.texto, etiquetaDaLeva, acrescentarEtiquetas),
      {
        reenviarComSeguranca: false,
        // Recusa da rota não grava nada que fique sem confirmação; só falha de rede/servidor.
        aoFalhar: (_i, falha) => {
          if (!falhaRecusada(falha)) setResultadoIncerto(true);
        },
        aPartirDe,
        cancelado: () => cancelarRef.current,
        aoConcluirLote: (i, r) => {
          const lote = alvo.lotes[i]!;
          acumulado = {
            total_linhas: acumulado.total_linhas + r.total_linhas,
            imported: acumulado.imported + r.imported,
            skipped_duplicates: acumulado.skipped_duplicates + r.skipped_duplicates,
            tagged_existing: (acumulado.tagged_existing ?? 0) + (r.tagged_existing ?? 0),
            tags_added: (acumulado.tags_added ?? 0) + (r.tags_added ?? 0),
            entraram_na_lista: (acumulado.entraram_na_lista ?? 0) + (r.entraram_na_lista ?? 0),
            errors: [
              ...acumulado.errors,
              ...r.errors.map((e) => ({ linha: linhaNaPlanilha(lote, e.linha), motivo: e.motivo })),
            ],
          };
          setResumo(acumulado);
          setLotesFeitos(i + 1);
        },
      },
    );
    setEnviando(false);
    setResumo(acumulado);
    aoTerminar();
    aoImportar?.({
      importados: acumulado.imported,
      jaExistiam: acumulado.skipped_duplicates,
      // #6227 — a tela mostra QUEM ENTROU na lista, e não só quem nasceu:
      // com "acrescentar etiquetas", o contato que já existia e ganhou a
      // etiqueta da leva entrou tanto quanto o novo.
      entraramNaLista: acumulado.entraram_na_lista ?? 0,
      etiqueta: etiquetaDaLeva ?? null,
    });

    if (desfecho.parouNoLote !== undefined) {
      setParada({
        lote: desfecho.parouNoLote,
        motivo: desfecho.motivo ? t(desfecho.motivo) : "",
        cancelado: desfecho.cancelado === true,
        recusado: desfecho.recusado === true,
      });
      if (desfecho.recusado) {
        toast.error(
          desfecho.motivo ? t(desfecho.motivo) : t("Não foi possível importar o arquivo."),
        );
      } else if (!desfecho.cancelado) {
        toast.error(t("A importação parou no meio. Os lotes anteriores já foram gravados."));
      }
      return;
    }
    if (acumulado.imported > 0)
      toast.success(`${acumulado.imported} ${t("contato(s) importado(s)")}`);
    if (acumulado.errors.length > 0)
      toast.warning(`${acumulado.errors.length} ${t("linha(s) com problema")}`);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || enviando) return;
    const lida = await lerPlanilhaEmLotes(file);
    if ("erro" in lida) {
      toast.error(t(lida.erro) + (lida.complemento ?? ""));
      return;
    }
    setPlanilha(lida);
    setLotesFeitos(0);
    await rodar(lida, 0, RESUMO_VAZIO);
  }

  const primeiraLinhaPendente =
    planilha && parada ? (planilha.lotes[parada.lote]?.linhasOriginais[0] ?? null) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        // Fechar no meio esconderia o progresso de um envio que continua: use Parar.
        if (!v && enviando) return;
        onOpenChange(v);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Importar contatos de planilha")}</DialogTitle>
          <DialogDescription>
            {t(
              "Envie um arquivo .csv com cabeçalho — colunas reconhecidas: nome, telefone, email, cpf, nascimento, tags. Excel: use “Salvar como” → “CSV UTF-8”. Planilhas grandes são enviadas em lotes de 500 linhas, automaticamente.",
            )}
          </DialogDescription>
          {etiquetaDaLeva && (
            <p className="text-sm text-muted-foreground" data-testid="etiqueta-da-leva">
              {t("Todos os contatos desta planilha entram com a etiqueta")}{" "}
              <code className="rounded-sm bg-surface px-1 py-0.5 font-mono text-xs">
                {etiquetaDaLeva}
              </code>
              {t(" — é por ela que a campanha acha esta lista.")}
            </p>
          )}
        </DialogHeader>

        <form onSubmit={onSubmit} className="space-y-4">
          {!resumo && !enviando && (
            <>
              <div className="space-y-2">
                <Label htmlFor="csv-file">{t("Arquivo CSV")}</Label>
                <Input
                  id="csv-file"
                  ref={inputRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                {file && (
                  <p className="text-xs text-muted-foreground">
                    {file.name} · {(file.size / 1024).toFixed(1)} KB
                  </p>
                )}
              </div>
              {/* #5296 (saída 2) — opção explícita, DESMARCADA por padrão. */}
              <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={acrescentarEtiquetas}
                  onChange={(e) => setAcrescentarEtiquetas(e.target.checked)}
                  data-testid="acrescentar-etiquetas"
                />
                <span>
                  <span className="font-medium">
                    {t("Acrescentar etiquetas aos contatos que já existem")}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t(
                      "Em vez de pular o contato que já está na base, as etiquetas da planilha somam às que ele já tem — nenhuma é removida.",
                    )}
                  </span>
                </span>
              </label>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                  {t("Cancelar")}
                </Button>
                <Button type="submit" disabled={!file}>
                  {t("Importar")}
                </Button>
              </DialogFooter>
            </>
          )}

          {planilha && (enviando || resumo) && (
            <ProgressoDosLotes
              lotesFeitos={lotesFeitos}
              totalDeLotes={planilha.lotes.length}
              totalDeLinhas={planilha.totalDeLinhas}
              enviando={enviando}
            />
          )}

          {resumo && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-sm" data-testid="resumo-dos-contatos">
                <span className="rounded-md bg-surface px-2 py-1">
                  {resumo.total_linhas} {t("linha(s) lidas")}
                </span>
                <span className="rounded-md px-2 py-1 font-medium">
                  {resumo.imported} {t("importado(s)")}
                </span>
                {resumo.skipped_duplicates > 0 && (
                  <span className="rounded-md bg-surface px-2 py-1">
                    {resumo.skipped_duplicates} {t("já existente(s)")}
                  </span>
                )}
                {resumo.tagged_existing ? (
                  <span className="rounded-md bg-surface px-2 py-1" data-testid="resumo-etiquetas">
                    {resumo.tagged_existing} {t("já existente(s) com etiqueta acrescentada")}
                    {resumo.tags_added ? ` · ${resumo.tags_added} ${t("etiqueta(s) acrescentada(s)")}` : null}
                  </span>
                ) : null}
                {resumo.errors.length > 0 && (
                  <span className="rounded-md px-2 py-1 font-medium">
                    {resumo.errors.length} {t("com erro")}
                  </span>
                )}
              </div>

              {parada && !enviando && (
                <p
                  role="alert"
                  className="rounded-md bg-destructive/10 p-2 text-xs font-medium text-destructive"
                >
                  {parada.recusado ? (
                    <>
                      {parada.motivo}
                      {parada.lote > 0 && primeiraLinhaPendente !== null
                        ? ` ${t("Recusado a partir da linha")} ${primeiraLinhaPendente}; ${t("as linhas anteriores já foram gravadas.")}`
                        : null}
                    </>
                  ) : (
                    <>
                      {parada.cancelado
                        ? t("Importação interrompida.")
                        : t("A importação parou no meio.")}{" "}
                      {primeiraLinhaPendente !== null &&
                        `${t(parada.cancelado ? "Ainda não enviadas: a partir da linha" : "A importação parou a partir da linha")} ${primeiraLinhaPendente}.`}{" "}
                      {parada.motivo}
                    </>
                  )}
                </p>
              )}

              {resultadoIncerto && (
                <p role="status" className="text-sm">
                  {t(
                    "Um lote ficou sem confirmação. Os totais de importados e já existentes podem não refletir o que foi gravado antes da falha. Confira os contatos antes de continuar.",
                  )}
                </p>
              )}
              <ErrosDaImportacao erros={resumo.errors} />

              {!enviando && (
                <DialogFooter>
                  {parada && planilha && !parada.recusado ? (
                    <Button type="button" onClick={() => void rodar(planilha, parada.lote, resumo)}>
                      {t("Continuar de onde parou")}
                    </Button>
                  ) : null}
                  <Button type="button" variant="ghost" onClick={reset}>
                    {t("Importar outro arquivo")}
                  </Button>
                  <Button type="button" onClick={() => onOpenChange(false)}>
                    {t("Concluir")}
                  </Button>
                </DialogFooter>
              )}
            </div>
          )}

          {enviando && (
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  cancelarRef.current = true;
                }}
              >
                {t("Parar depois deste lote")}
              </Button>
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
