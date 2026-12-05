"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrosDaImportacao } from "@/components/importacao/ErrosDaImportacao";
import { ProgressoDosLotes } from "@/components/importacao/ProgressoDosLotes";
import { useT } from "@/hooks/i18n/useT";
import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import {
  enviarEmLotes,
  FalhaDoLote,
  linhaNaPlanilha,
  lerPlanilhaEmLotes,
  type PlanilhaEmLotes,
} from "@/lib/csv/lotes";
import { UploadSimple } from "@/lib/ui/icons";

import type { FunilDaLista } from "../_client";

export interface ResumoDaImportacao {
  total_linhas: number;
  criados: number;
  contatos_criados: number;
  erros: { linha: number; motivo: string }[];
  colunas_ignoradas: string[];
}

/**
 * IMPORTAR LEADS — a lista que a empresa já tem, para dentro do funil.
 *
 * Extraído do PR #418 (@clinicacentrodosorrisosc-code). Duas diferenças, e as
 * duas são consequência de a leitura ter ido para o SERVIDOR:
 *
 *  1. Não há passo de MAPEAR COLUNAS. O servidor reconhece os cabeçalhos usuais
 *     (`lib/leads/planilha.ts`) e o resumo diz, nominalmente, quais colunas ele
 *     ignorou — então quem precisa mapear renomeia o cabeçalho no Excel, que é
 *     um gesto que ele já sabe fazer. É o mesmo caminho por onde o catálogo da
 *     loja já entra, e ter dois jeitos de importar planilha neste produto seria
 *     duas verdades sobre o mesmo gesto.
 *  2. Não há escolha de ETAPA. Planilha traz gente NOVA, e gente nova entra na
 *     primeira etapa ABERTA do funil — etapa de ganho ou de perda fica de fora,
 *     porque um lead não nasce fechado (a regra e o porquê estão em
 *     `funilDeEntrada`, `lib/leads/nascimento-do-lead.ts`). Perguntar seria uma
 *     pergunta a mais para uma resposta que já é a certa — e quem quiser outra
 *     etapa arrasta os cards, que é o gesto do quadro.
 *
 * PLANILHA GRANDE vai em lotes (`lib/csv/lotes.ts`): a rota aceita até 500
 * linhas por requisição, e a tela divide o arquivo e soma os resumos. Diferente
 * dos contatos, um lote de negócios que falhou NÃO é reenviado sozinho: a rota
 * não deduplica (dois cards iguais são legítimos), e um lote cuja resposta se
 * perdeu pode ter sido gravado — reenviar duplicaria o funil. A tela para, diz
 * a partir de que linha, e quem decide continuar é a pessoa, depois de olhar.
 */
export function ImportarLeads({
  funis,
  onImportado,
}: {
  funis: FunilDaLista[];
  /** Depois de uma importação aceita. O quadro não precisa (ele mesmo recarrega); a fila do Cold Call sim. */
  onImportado?: () => void;
}) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const [funilId, setFunilId] = useState(funis[0]?.id ?? "");
  const [funilDaImportacao, setFunilDaImportacao] = useState<string | null>(null);
  const [paradaSegura, setParadaSegura] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [resumo, setResumo] = useState<ResumoDaImportacao | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [planilha, setPlanilha] = useState<PlanilhaEmLotes | null>(null);
  const [lotesFeitos, setLotesFeitos] = useState(0);
  const [parouNoLote, setParouNoLote] = useState<number | null>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);
  const cancelarRef = useRef(false);

  async function enviarLote(texto: string, pipelineId: string): Promise<ResumoDaImportacao> {
    const form = new FormData();
    form.append("file", new File([texto], "lote.csv", { type: "text/csv" }));
    form.append("pipeline_id", pipelineId);
    // Fetch cru: o carimbo da organização da aba, que o `apiClient` poria, vai aqui.
    const orgId = orgDaAba()?.orgId;
    let res: Response;
    try {
      res = await fetch("/api/v1/leads/import", {
        method: "POST",
        body: form,
        headers: orgId ? { [HEADER_ORG_DA_ABA]: orgId } : undefined,
      });
    } catch {
      throw new FalhaDoLote(t("Não consegui enviar o arquivo."), null);
    }
    const json = (await res.json().catch(() => null)) as
      { data: ResumoDaImportacao } | { error?: { message?: string } } | null;
    if (!res.ok || !json || !("data" in json)) {
      const msg = json && "error" in json ? json.error?.message : undefined;
      throw new FalhaDoLote(msg ?? t("Não consegui ler essa planilha."), res.status);
    }
    return json.data;
  }

  async function rodar(alvo: PlanilhaEmLotes, aPartirDe: number, base: ResumoDaImportacao | null) {
    setEnviando(true);
    setErro(null);
    setParouNoLote(null);
    cancelarRef.current = false;
    const pipelineId = aPartirDe === 0 ? funilId : (funilDaImportacao ?? funilId);
    setFunilDaImportacao(pipelineId);
    let acumulado: ResumoDaImportacao = base ?? {
      total_linhas: 0,
      criados: 0,
      contatos_criados: 0,
      erros: [],
      colunas_ignoradas: [],
    };
    const desfecho = await enviarEmLotes(alvo.lotes, (lote) => enviarLote(lote.texto, pipelineId), {
      // A rota de negócios não deduplica: reenviar sozinho poderia duplicar cards.
      reenviarComSeguranca: false,
      aPartirDe,
      cancelado: () => cancelarRef.current,
      aoConcluirLote: (i, r) => {
        const lote = alvo.lotes[i]!;
        acumulado = {
          total_linhas: acumulado.total_linhas + r.total_linhas,
          criados: acumulado.criados + r.criados,
          contatos_criados: acumulado.contatos_criados + r.contatos_criados,
          erros: [
            ...acumulado.erros,
            ...r.erros.map((e) => ({ linha: linhaNaPlanilha(lote, e.linha), motivo: e.motivo })),
          ],
          colunas_ignoradas: [...new Set([...acumulado.colunas_ignoradas, ...r.colunas_ignoradas])],
        };
        // O resumo fica NA TELA, não num toast que some em quatro segundos: quem
        // importou milhares de linhas precisa ler quais foram recusadas e por quê.
        setResumo(acumulado);
        setLotesFeitos(i + 1);
      },
    });
    setEnviando(false);
    if (arquivoRef.current) arquivoRef.current.value = "";
    if (desfecho.resultados.length > 0) onImportado?.();

    if (desfecho.parouNoLote !== undefined) {
      setParouNoLote(desfecho.parouNoLote);
      setParadaSegura(desfecho.cancelado === true);
      const desde = alvo.lotes[desfecho.parouNoLote]?.linhasOriginais[0];
      if (desfecho.recusado) {
        // A rota respondeu e recusou: o recado dela, como veio. Nada ficou incerto.
        const motivo = desfecho.motivo ?? t("Não consegui ler essa planilha.");
        setErro(
          desfecho.parouNoLote > 0
            ? `${motivo} ${t("Recusado a partir da linha")} ${desde}; ${t("as linhas anteriores já foram gravadas.")}`
            : motivo,
        );
      } else if (desfecho.cancelado) {
        setErro(
          `${t("Importação interrompida.")} ${t("Ainda não enviadas: a partir da linha")} ${desde}.`,
        );
      } else {
        setErro(
          `${desfecho.motivo ?? ""} ${t("A importação parou a partir da linha")} ${desde}. ${t(
            "Esse lote pode ter entrado em parte. Confira o funil e importe um novo arquivo apenas com os negócios que faltam.",
          )}`.trim(),
        );
      }
    }
  }

  async function importar(arquivo: File) {
    setErro(null);
    setResumo(null);
    setPlanilha(null);
    setLotesFeitos(0);
    setParouNoLote(null);
    const lida = await lerPlanilhaEmLotes(arquivo);
    if ("erro" in lida) {
      setErro(t(lida.erro) + (lida.complemento ?? ""));
      if (arquivoRef.current) arquivoRef.current.value = "";
      return;
    }
    setPlanilha(lida);
    await rodar(lida, 0, null);
  }

  return (
    <>
      <Button variant="outline" onClick={() => setAberto(true)} data-testid="abrir-importar-leads">
        {t("Importar planilha")}
      </Button>

      <Dialog
        open={aberto}
        onOpenChange={(v) => {
          // Fechar no meio esconderia um envio que continua: use Parar.
          if (!v && enviando) return;
          setAberto(v);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Importar leads de uma planilha")}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t(
                "Um arquivo CSV com uma linha por lead. Os leads entram na primeira etapa aberta do funil escolhido. Planilhas grandes são enviadas em lotes de 500 linhas, automaticamente.",
              )}
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="funil-de-destino">{t("Funil de destino")}</Label>
              <Select
                value={funilId}
                onValueChange={(v) => {
                  // Trocar o funil depois de uma parada é recomeçar: o "Continuar"
                  // sairia para o funil da importação anterior, não o que a tela mostra.
                  setFunilId(v);
                  setParouNoLote(null);
                  setParadaSegura(false);
                }}
                disabled={enviando}
              >
                <SelectTrigger id="funil-de-destino">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {funis.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <input
              ref={arquivoRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              data-testid="arquivo-de-leads"
              onChange={(e) => {
                const arquivo = e.target.files?.[0];
                if (arquivo) void importar(arquivo);
              }}
            />
            <Button
              className="w-full gap-2"
              disabled={enviando || !funilId}
              onClick={() => arquivoRef.current?.click()}
              data-testid="escolher-planilha"
            >
              <UploadSimple size={16} aria-hidden />
              {enviando ? t("Importando…") : t("Escolher o arquivo CSV")}
            </Button>

            {/* Rota de API que devolve o arquivo com `content-disposition:
                attachment` — é download, não navegação de página. */}
            <a
              href="/api/v1/leads/import"
              download="modelo-leads.csv"
              className="block text-xs text-muted-foreground underline"
              data-testid="modelo-de-leads"
            >
              {t("Baixar planilha modelo")}
            </a>

            {planilha && (enviando || resumo) ? (
              <ProgressoDosLotes
                lotesFeitos={lotesFeitos}
                totalDeLotes={planilha.lotes.length}
                totalDeLinhas={planilha.totalDeLinhas}
                enviando={enviando}
              />
            ) : null}

            {enviando ? (
              <Button
                variant="ghost"
                className="w-full"
                onClick={() => {
                  cancelarRef.current = true;
                }}
              >
                {t("Parar depois deste lote")}
              </Button>
            ) : null}

            {!enviando && planilha && parouNoLote !== null && paradaSegura ? (
              <Button
                variant="outline"
                className="w-full"
                onClick={() => void rodar(planilha, parouNoLote, resumo)}
                data-testid="continuar-importacao"
              >
                {t("Continuar de onde parou")}
              </Button>
            ) : null}

            {erro ? (
              <p
                role="alert"
                className="rounded-md bg-destructive/10 p-2 text-xs font-medium text-destructive"
              >
                {erro}
              </p>
            ) : null}

            {resumo ? (
              <div className="rounded-lg border p-3 text-sm" data-testid="resumo-da-importacao">
                <p className="font-medium">
                  {resumo.criados} {t("leads criados")} · {resumo.contatos_criados}{" "}
                  {t("contatos novos")} · {resumo.total_linhas} {t("linhas na planilha")}
                </p>
                {resumo.colunas_ignoradas.length > 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t("Colunas que não reconheci:")} {resumo.colunas_ignoradas.join(", ")}
                  </p>
                ) : null}
                {resumo.erros.length > 0 ? (
                  <div className="mt-2 text-xs">
                    <ErrosDaImportacao erros={resumo.erros} />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
