"use client";
/**
 * INSCREVER OS NEGÓCIOS SELECIONADOS NUM FOLLOW-UP, COM RITMO POR NÚMERO (#5411).
 *
 * A rota `POST /api/v1/ai/followups/enrollments/bulk` existia sem chamador. Aqui
 * ela ganha a tela: a barra de ações do quadro, quando há cards selecionados,
 * abre este diálogo. O operador escolhe o fluxo e o ritmo, clica em **Ver
 * prévia** — que chama a MESMA rota com `simular: true`, sem inscrever ninguém —
 * e só depois de ler "quantos entram por dia, quantos dias e a primeira vaga"
 * confirma. Sem essa etapa, o botão de confirmar seria o primeiro contato com a
 * regra de ritmo, e um lote de 92 negócios sairia às cegas.
 *
 * O fuso NÃO aparece aqui: sem `ritmo.fuso` no corpo, o servidor usa o
 * `organizations.timezone` da organização ativa. Oferecer um campo de fuso
 * repetiria na tela uma decisão que a configuração da empresa já tomou.
 *
 * A lista de fluxos é lida por `apiClient.get` quando o diálogo abre, e não por
 * react-query: a barra do quadro é montada em telas/testes que não têm
 * `QueryClient`, e um hook de query no topo derrubaria essas telas mesmo com o
 * diálogo fechado.
 */
import { useEffect, useState } from "react";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

type PreviaDoNumero = {
  numero: string;
  aceitos: number;
  por_dia: number;
  dias: number;
  primeiro_inicio: string;
  fuso: string;
  /** Nome do número (a rota resolve); `numero` é o id da sessão e não vai à tela. */
  rotulo?: string;
};

type FluxoPublicado = { id: string; name: string; status: string };

type ItemDoLote = {
  lead_id?: string;
  contact_id: string | null;
  ok: boolean;
  motivo?: string;
};

type RespostaSimulacao = {
  data: {
    simulado: true;
    total: number;
    previa: PreviaDoNumero[];
    recusas?: ItemDoLote[];
  };
};

type RespostaConfirmacao = {
  data: {
    aceitos: number;
    recusados: number;
    previa: PreviaDoNumero[];
    itens?: ItemDoLote[];
  };
};

type ResumoDoLote = { aceitos: number; recusados: number; itens: ItemDoLote[] };

/** Traduz o código de recusa que a rota devolve para a frase que o operador lê. */
function textoDoMotivo(motivo: string | undefined, t: (texto: string) => string): string {
  switch (motivo) {
    case "sem_contato":
      return t("Negócio sem contato vinculado.");
    case "conflict":
      return t("Contato já está em um follow-up ativo.");
    case "not_found":
      return t("Contato não encontrado.");
    case "contact_blocked":
      return t("Contato bloqueou o atendimento.");
    case "contact_opted_out_of_marketing":
      return t("O contato pediu para não receber ofertas, e este fluxo é de Marketing.");
    case "flow_not_active":
      return t("Fluxo de follow-up inativo.");
    case "flow_not_enrollable":
      return t("Este fluxo não aceita inscrição em lote.");
    case "service_channel_not_found":
      return t("Conecte um número de WhatsApp antes de iniciar o follow-up.");
    default:
      return motivo ?? t("Motivo não informado.");
  }
}

const ROTA = "/api/v1/ai/followups/enrollments/bulk";

/** O ISO em hora de parede do fuso do lote (não em UTC), no idioma da tela. */
function horaDaVaga(iso: string, fuso: string, tagDoIdioma: string): string {
  try {
    return new Intl.DateTimeFormat(tagDoIdioma, {
      timeZone: fuso,
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function InscreverEmFollowupEmLote({
  selectedIds,
  onConcluir,
  tituloDe,
}: {
  selectedIds: string[];
  onConcluir?: () => void;
  /** Nome do negócio na seleção — o resumo nomeia quem ficou de fora. */
  tituloDe?: (leadId: string) => string | undefined;
}) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const [fluxos, setFluxos] = useState<FluxoPublicado[] | null>(null);
  const [pointerId, setPointerId] = useState("");
  const [porDia, setPorDia] = useState(20);
  const [horaInicio, setHoraInicio] = useState(10);
  const [horaFim, setHoraFim] = useState(18);
  const [previa, setPrevia] = useState<PreviaDoNumero[] | null>(null);
  const [resumo, setResumo] = useState<ResumoDoLote | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);
  const tagDoIdioma = useTagDeIdioma();

  useEffect(() => {
    if (!aberto || fluxos !== null) return;
    let cancelado = false;
    apiClient
      .get<{ data: FluxoPublicado[] }>("/api/v1/ai/followup-flows")
      .then((r) => {
        if (cancelado) return;
        const publicados = r.data.filter((f) => f.status === "active");
        setFluxos(publicados);
        setPointerId((atual) => atual || publicados[0]?.id || "");
      })
      .catch((e) => {
        if (!cancelado) setErro(e instanceof Error ? e.message : t("Não foi possível carregar os fluxos."));
      });
    return () => {
      cancelado = true;
    };
  }, [aberto, fluxos, t]);

  const escolhido = pointerId || fluxos?.[0]?.id || "";

  function corpo(simular: boolean) {
    return {
      pointer_id: escolhido,
      // A seleção do quadro é por NEGÓCIO; a rota resolve o contato dentro da
      // organização (#5411).
      lead_ids: selectedIds,
      ritmo: { por_dia: porDia, hora_inicio: horaInicio, hora_fim: horaFim },
      simular,
    };
  }

  async function verPrevia() {
    setErro(null);
    setResumo(null);
    setCarregando(true);
    try {
      const r = await apiClient.post<RespostaSimulacao>(ROTA, corpo(true));
      setPrevia(r.data.previa);
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível calcular a prévia."));
    } finally {
      setCarregando(false);
    }
  }

  async function confirmar() {
    setErro(null);
    setCarregando(true);
    try {
      const r = await apiClient.post<RespostaConfirmacao>(ROTA, corpo(false));
      // NÃO chama `onConcluir` aqui (#5411): na barra ele é `onClear`, e limpar
      // a seleção desmontaria este diálogo antes de o resumo ser lido. A
      // conclusão só acontece quando o operador fecha o resumo.
      setResumo({
        aceitos: r.data.aceitos,
        recusados: r.data.recusados,
        itens: r.data.itens ?? [],
      });
      setPrevia(null);
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível inscrever o lote."));
    } finally {
      setCarregando(false);
    }
  }

  function fechar(abertoAgora: boolean) {
    const tinhaResumo = resumo !== null;
    setAberto(abertoAgora);
    if (!abertoAgora) {
      setPrevia(null);
      setResumo(null);
      setErro(null);
    }
    if (!abertoAgora && tinhaResumo) onConcluir?.();
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        data-testid="lote-inscrever-followup"
        onClick={() => setAberto(true)}
      >
        {t("Inscrever em follow-up…")}
      </Button>

      <Dialog open={aberto} onOpenChange={fechar}>
        <DialogContent data-testid="followup-lote-dialogo">
          <DialogHeader>
            <DialogTitle>{t("Inscrever em follow-up")}</DialogTitle>
            <DialogDescription>
              {t(
                "O início de cada inscrição é distribuído por número e por dia, a partir de amanhã, no fuso da organização. Veja a prévia antes de confirmar.",
              )}
            </DialogDescription>
          </DialogHeader>

          {resumo ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm leading-relaxed" data-testid="followup-lote-resultado">
                {t("{n} inscritos, {r} recusados.")
                  .replace("{n}", String(resumo.aceitos))
                  .replace("{r}", String(resumo.recusados))}
              </p>
              {resumo.itens.some((item) => !item.ok) && (
                <ul
                  className="flex max-h-48 flex-col gap-1 overflow-y-auto text-sm text-muted-foreground"
                  data-testid="followup-lote-recusas"
                >
                  {resumo.itens
                    .filter((item) => !item.ok)
                    .map((item, indice) => {
                      const rotulo =
                        (item.lead_id ? tituloDe?.(item.lead_id) : undefined) ??
                        item.lead_id ??
                        item.contact_id ??
                        "";
                      return (
                        <li
                          key={`${rotulo}-${indice}`}
                          data-testid={`followup-lote-recusa-${item.lead_id ?? item.contact_id ?? indice}`}
                        >
                          {t("{item}: {motivo}")
                            .replace("{item}", rotulo)
                            .replace("{motivo}", textoDoMotivo(item.motivo, t))}
                        </li>
                      );
                    })}
                </ul>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm">
                {t("Fluxo de follow-up")}
                <select
                  className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                  data-testid="followup-fluxo"
                  value={escolhido}
                  onChange={(e) => {
                    setPointerId(e.target.value);
                    setPrevia(null);
                  }}
                >
                  {(fluxos ?? []).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-3 gap-2">
                <label className="flex flex-col gap-1 text-xs">
                  {t("Por dia")}
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    data-testid="followup-por-dia"
                    value={porDia}
                    onChange={(e) => {
                      setPorDia(Number(e.target.value));
                      setPrevia(null);
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  {t("Hora inicial")}
                  <Input
                    type="number"
                    min={0}
                    max={23}
                    data-testid="followup-hora-inicio"
                    value={horaInicio}
                    onChange={(e) => {
                      setHoraInicio(Number(e.target.value));
                      setPrevia(null);
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  {t("Hora final")}
                  <Input
                    type="number"
                    min={1}
                    max={24}
                    data-testid="followup-hora-fim"
                    value={horaFim}
                    onChange={(e) => {
                      setHoraFim(Number(e.target.value));
                      setPrevia(null);
                    }}
                  />
                </label>
              </div>

              {previa && (
                <ul className="flex flex-col gap-1 text-sm" data-testid="followup-previa">
                  {previa.map((p) => (
                    <li key={p.numero} data-testid={`followup-previa-${p.numero}`}>
                      {t("{n} contatos em {numero}: {porDia} por dia, {dias} dia(s), a partir de {inicio}.")
                        .replace("{n}", String(p.aceitos))
                        .replace("{numero}", p.rotulo ?? t("Número sem nome"))
                        .replace("{porDia}", String(p.por_dia))
                        .replace("{dias}", String(p.dias))
                        .replace("{inicio}", horaDaVaga(p.primeiro_inicio, p.fuso, tagDoIdioma))}
                    </li>
                  ))}
                </ul>
              )}

              {erro && (
                <p className="text-sm text-destructive" data-testid="followup-lote-erro">
                  {erro}
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            {resumo ? (
              <Button onClick={() => fechar(false)} data-testid="followup-fechar">
                {t("Fechar")}
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={verPrevia}
                  disabled={carregando || !escolhido || selectedIds.length === 0}
                  data-testid="followup-previa-botao"
                >
                  {t("Ver prévia")}
                </Button>
                <Button
                  onClick={confirmar}
                  disabled={carregando || !escolhido || previa === null}
                  data-testid="followup-confirmar"
                >
                  {t("Confirmar inscrição")}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
