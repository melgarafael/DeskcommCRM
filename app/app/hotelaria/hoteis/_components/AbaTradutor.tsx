"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { CAMPOS_CANONICOS, STATUS_CANONICOS, type CampoCanonico, type ErroDeCampo, type StatusCanonico } from "@/lib/hotelaria/contrato";
import { FORMATOS, lerCaminho, type Formato, type Mapeamento } from "@/lib/hotelaria/mapeamento";

import {
  folhasDaAmostra,
  listasDaAmostra,
  mensagemDoErro,
  ROTULO_DO_CAMPO,
  ROTULO_DO_FORMATO,
  ROTULO_DO_STATUS,
  URL_DOS_HOTEIS,
  type HotelDetalhado,
} from "./tipos";

const NENHUM = "__nenhum__";
const SEM_FORMATO = "__sem_formato__";
/** De quanto em quanto tempo a tela pergunta se a reserva de exemplo chegou. */
const INTERVALO_DA_CAPTURA_MS = 5_000;

type Campos = Partial<Record<CampoCanonico, { caminho: string; formato?: Formato }>>;

type Previa =
  | { ok: true; reservas: Array<Record<string, unknown>>; avisos: ErroDeCampo[] }
  | { ok: false; erros: ErroDeCampo[] };

/** PATCH replaces the mapping, so keep the defaults this editor does not expose. */
function montarMapeamento(
  campos: Campos,
  status: Record<string, StatusCanonico>,
  lista: string | null,
  fixos: Mapeamento["fixos"],
): Mapeamento {
  const escolhidos = Object.fromEntries(Object.entries(campos).filter(([, v]) => v?.caminho)) as Campos;
  return {
    ...(Object.keys(escolhidos).length > 0 ? { campos: escolhidos } : {}),
    ...(Object.keys(status).length > 0 ? { status } : {}),
    ...(lista ? { lista } : {}),
    ...(fixos ? { fixos } : {}),
  };
}

/**
 * Aba Tradutor: capturar uma reserva de exemplo → escolher, para cada campo do
 * contrato, onde ele está na reserva do sistema do hotel → mapear os status →
 * pré-visualizar (sem gravar) → salvar. Salvar apaga a amostra.
 */
export function AbaTradutor({ hotel, aoMudar }: { hotel: HotelDetalhado; aoMudar: () => Promise<void> }) {
  const t = useT();
  const [campos, setCampos] = useState<Campos>(hotel.mapeamento.campos ?? {});
  const [status, setStatus] = useState<Record<string, StatusCanonico>>(hotel.mapeamento.status ?? {});
  const [lista, setLista] = useState<string | null>(hotel.mapeamento.lista ?? null);
  const [resultadoDaPrevia, setResultadoDaPrevia] = useState<{ chave: string; resultado: Previa } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const esperandoAmostra = hotel.capturando_amostra && !hotel.amostra_em;
  useEffect(() => {
    if (!esperandoAmostra) return;
    const relogio = setInterval(() => void aoMudar(), INTERVALO_DA_CAPTURA_MS);
    return () => clearInterval(relogio);
  }, [esperandoAmostra, aoMudar]);

  const amostra = hotel.amostra;
  const temAmostra = amostra !== null && amostra !== undefined;
  const listas = useMemo(() => (temAmostra ? listasDaAmostra(amostra) : []), [amostra, temAmostra]);
  // Com lista, os caminhos dos campos são relativos a CADA item: as folhas vêm do primeiro.
  const itens = useMemo(() => {
    if (!temAmostra) return [];
    if (!lista) return [amostra];
    const l = lerCaminho(amostra, lista);
    return Array.isArray(l) ? l : [];
  }, [amostra, lista, temAmostra]);
  const folhas = useMemo(() => (itens[0] === undefined ? [] : folhasDaAmostra(itens[0])), [itens]);
  const valoresDeStatus = useMemo(() => {
    const caminho = campos.status?.caminho;
    const vistos = new Set<string>(Object.keys(status));
    if (caminho) {
      for (const item of itens) {
        const v = lerCaminho(item, caminho);
        if (typeof v === "string" || typeof v === "number") vistos.add(String(v).trim().toLowerCase());
      }
    }
    return [...vistos].filter(Boolean);
  }, [campos.status?.caminho, itens, status]);

  async function capturar(ligar: boolean) {
    setOcupado(true);
    try {
      await apiClient.post(`${URL_DOS_HOTEIS}/${hotel.id}/amostra`, { capturando: ligar });
      setResultadoDaPrevia(null);
      await aoMudar();
    } catch (falha) {
      toast.error(mensagemDoErro(falha, t("Não foi possível mudar a captura.")));
    } finally {
      setOcupado(false);
    }
  }

  const mapeamento = montarMapeamento(campos, status, lista, hotel.mapeamento.fixos);
  const chaveDaPrevia = JSON.stringify([hotel.amostra_em, mapeamento]);
  const previa = resultadoDaPrevia?.chave === chaveDaPrevia ? resultadoDaPrevia.resultado : null;

  async function preVisualizar() {
    setOcupado(true);
    try {
      const r = await apiClient.post<{ data: Previa }>(`${URL_DOS_HOTEIS}/${hotel.id}/previa`, { mapeamento });
      setResultadoDaPrevia({ chave: chaveDaPrevia, resultado: r.data });
    } catch (falha) {
      toast.error(mensagemDoErro(falha, t("Não foi possível pré-visualizar.")));
    } finally {
      setOcupado(false);
    }
  }

  async function salvar() {
    setOcupado(true);
    try {
      await apiClient.patch(`${URL_DOS_HOTEIS}/${hotel.id}`, { mapeamento });
      toast.success(t("Tradutor salvo. A reserva de exemplo foi apagada."));
      setResultadoDaPrevia(null);
      await aoMudar();
    } catch (falha) {
      toast.error(mensagemDoErro(falha, t("Não foi possível salvar o tradutor.")));
    } finally {
      setOcupado(false);
    }
  }

  const mudarCampo = (campo: CampoCanonico, mudanca: { caminho?: string | null; formato?: Formato | null }) => {
    setCampos((atual) => {
      const antes = atual[campo];
      const caminho = mudanca.caminho === undefined ? antes?.caminho : mudanca.caminho;
      if (!caminho) {
        const { [campo]: _fora, ...resto } = atual;
        return resto;
      }
      const formato = mudanca.formato === undefined ? antes?.formato : (mudanca.formato ?? undefined);
      return { ...atual, [campo]: { caminho, ...(formato ? { formato } : {}) } };
    });
  };

  return (
    <div className="space-y-6">
      <Card className="space-y-3 p-6">
        <p className="font-medium">{t("1. Reserva de exemplo")}</p>
        {esperandoAmostra ? (
          <>
            <p className="text-sm">{t("Esperando o sistema do hotel mandar uma reserva para o endereço da aba Conexão…")}</p>
            <Button type="button" variant="outline" disabled={ocupado} onClick={() => void capturar(false)}>
              {t("Parar de esperar")}
            </Button>
          </>
        ) : (
          <Button type="button" disabled={ocupado} onClick={() => void capturar(true)}>
            {temAmostra ? t("Capturar outra reserva de exemplo") : t("Capturar uma reserva de exemplo")}
          </Button>
        )}
        {temAmostra && (
          <details className="text-sm" open>
            <summary className="cursor-pointer">{t("O que chegou (cada linha é um caminho que o tradutor entende)")}</summary>
            <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto font-mono text-xs">
              {folhasDaAmostra(amostra).map((f) => (
                <li key={f.caminho} style={{ paddingLeft: `${(f.caminho.split(/[.[]/).length - 1) * 12}px` }}>
                  <span className="text-text-muted">{f.caminho}</span> = {f.valor}
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      {temAmostra && (
        <Card className="space-y-4 p-6">
          <p className="font-medium">{t("2. Onde está cada informação")}</p>
          {listas.length > 0 && (
            <div className="space-y-1">
              <p className="text-sm">{t("Várias reservas na mesma entrega? Escolha a lista:")}</p>
              <Select value={lista ?? NENHUM} onValueChange={(v) => setLista(v === NENHUM ? null : v)}>
                <SelectTrigger aria-label={t("Lista de reservas")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NENHUM}>{t("Uma reserva por entrega")}</SelectItem>
                  {listas.map((l) => (
                    <SelectItem key={l} value={l}>
                      {l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-2">
            {CAMPOS_CANONICOS.map((campo) => (
              <div key={campo} className="grid items-center gap-2 sm:grid-cols-[12rem_1fr_12rem]">
                <span className="text-sm">{t(ROTULO_DO_CAMPO[campo])}</span>
                <Select value={campos[campo]?.caminho ?? NENHUM} onValueChange={(v) => mudarCampo(campo, { caminho: v === NENHUM ? null : v })}>
                  <SelectTrigger aria-label={t(ROTULO_DO_CAMPO[campo])}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NENHUM}>{t("Não vem do sistema do hotel")}</SelectItem>
                    {folhas.map((f) => (
                      <SelectItem key={f.caminho} value={f.caminho}>
                        {f.caminho} ({f.valor.slice(0, 30)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={campos[campo]?.formato ?? SEM_FORMATO}
                  onValueChange={(v) => mudarCampo(campo, { formato: v === SEM_FORMATO ? null : (v as Formato) })}
                  disabled={!campos[campo]?.caminho}
                >
                  <SelectTrigger aria-label={t("Formato")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SEM_FORMATO}>{t("Como veio")}</SelectItem>
                    {FORMATOS.map((f) => (
                      <SelectItem key={f} value={f}>
                        {t(ROTULO_DO_FORMATO[f])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          {!campos.atualizado_em?.caminho && (
            <p className="rounded-md border border-warning-border bg-warning-bg p-3 text-sm">
              {t("Mapeie a data de atualização para permitir reativar reservas canceladas.")}
            </p>
          )}
        </Card>
      )}

      {temAmostra && valoresDeStatus.length > 0 && (
        <Card className="space-y-3 p-6">
          <p className="font-medium">{t("3. O que cada status do sistema do hotel quer dizer")}</p>
          {valoresDeStatus.map((valor) => (
            <div key={valor} className="grid items-center gap-2 sm:grid-cols-[12rem_1fr]">
              <code className="text-sm">{valor}</code>
              <Select
                value={status[valor] ?? NENHUM}
                onValueChange={(v) =>
                  setStatus((atual) => {
                    if (v === NENHUM) {
                      const { [valor]: _fora, ...resto } = atual;
                      return resto;
                    }
                    return { ...atual, [valor]: v as StatusCanonico };
                  })
                }
              >
                <SelectTrigger aria-label={valor}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NENHUM}>{t("Escolha")}</SelectItem>
                  {STATUS_CANONICOS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(ROTULO_DO_STATUS[s])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))}
        </Card>
      )}

      {temAmostra && (
        <Card className="space-y-3 p-6">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={ocupado} onClick={() => void preVisualizar()}>
              {t("Pré-visualizar")}
            </Button>
            <Button type="button" disabled={ocupado} onClick={() => void salvar()}>
              {t("Salvar tradutor")}
            </Button>
          </div>
          {previa?.ok === true && (
            <div className="space-y-2">
              <p className="text-sm text-success-fg">{t("A reserva foi entendida assim:")}</p>
              <pre className="overflow-x-auto rounded-md bg-surface p-3 text-xs">{JSON.stringify(previa.reservas, null, 2)}</pre>
              {previa.avisos.length > 0 && (
                <ul className="text-sm text-warning-fg">
                  {previa.avisos.map((a, i) => (
                    <li key={i}>
                      {a.campo}: {a.motivo}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {previa?.ok === false && (
            <div className="space-y-1">
              <p className="text-sm text-destructive">{t("Ainda não dá para entender a reserva:")}</p>
              <ul className="text-sm">
                {previa.erros.map((e, i) => (
                  <li key={i}>
                    <span className="font-mono">{e.campo}</span>: {e.motivo}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
