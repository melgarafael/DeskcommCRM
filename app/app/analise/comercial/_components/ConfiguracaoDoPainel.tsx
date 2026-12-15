"use client";

/**
 * A aba Configuração do painel comercial (gestão): campanhas do discador,
 * papel mínimo, como separar a origem, nomes das etapas de visita, prefixos de
 * régua e onda, e as filas da roleta com as pessoas de cada uma.
 *
 * Nada aqui é fixo no código: quantas filas, quais funis, quem está em cada
 * uma. Os corretores são PESSOAS DA FILA (nome + id no CV), não usuários. O
 * peso aparece travado até a liberação. Salvar manda tudo ao servidor
 * (`PUT /api/v1/painel-comercial/config`), que confere e grava atômico.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import type { ConfigDoPainel, FilaDaRoleta, MembroDaFila } from "@/lib/painel-comercial/config";

import { LinkPublicoDoPainel } from "./LinkPublicoDoPainel";

const campo = "rounded-md border bg-background px-2 py-1 text-sm";
const botao = "rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50";

const lista = (texto: string) =>
  texto
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

function idNovo(prefixo: string): string {
  return `${prefixo}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `datetime-local` ↔ ISO. O valor do campo é hora LOCAL do navegador. */
const paraCampo = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const doCampo = (v: string) => (v ? new Date(v).toISOString() : null);

export function ConfiguracaoDoPainel({
  config,
  funis,
  pesoLiberado,
  podeGerarLink,
  linkPublicoDesde,
}: {
  config: ConfigDoPainel;
  funis: { id: string; nome: string }[];
  pesoLiberado: boolean;
  /** Admin da área: só ele vê o bloco "Link para TV" (a rota também recusa os outros). */
  podeGerarLink: boolean;
  /** Desde quando há link público (TV) ativo; `null` = nenhum. */
  linkPublicoDesde: string | null;
}) {
  const t = useT();
  const router = useRouter();
  const [rascunho, setRascunho] = useState<ConfigDoPainel>(config);
  const [campanhas, setCampanhas] = useState(config.campanhas_3c.join(", "));
  const [repescagem, setRepescagem] = useState(config.origem.repescagem.join(", "));
  const [teste, setTeste] = useState(config.origem.teste.join(", "));
  const [agendada, setAgendada] = useState(config.etapas.visita_agendada.join(", "));
  const [realizada, setRealizada] = useState(config.etapas.visita_realizada.join(", "));
  const [ocupado, setOcupado] = useState(false);
  const [mensagem, setMensagem] = useState<string | null>(null);

  const mudarFila = (id: string, mudar: (f: FilaDaRoleta) => FilaDaRoleta) =>
    setRascunho((c) => ({ ...c, filas: c.filas.map((f) => (f.id === id ? mudar(f) : f)) }));
  const mudarMembro = (filaId: string, membroId: string, mudar: Partial<MembroDaFila>) =>
    mudarFila(filaId, (f) => ({ ...f, membros: f.membros.map((m) => (m.id === membroId ? { ...m, ...mudar } : m)) }));

  async function salvar() {
    setOcupado(true);
    setMensagem(null);
    const corpo: ConfigDoPainel = {
      ...rascunho,
      campanhas_3c: lista(campanhas)
        .map(Number)
        .filter((x) => Number.isInteger(x) && x > 0),
      origem: { repescagem: lista(repescagem), teste: lista(teste) },
      etapas: { visita_agendada: lista(agendada), visita_realizada: lista(realizada) },
    };
    try {
      const resposta = await fetch("/api/v1/painel-comercial/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
      });
      const json = (await resposta.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!resposta.ok) {
        setMensagem(json?.error?.message ?? t("Não foi possível salvar. Tente novamente."));
        return;
      }
      setMensagem(t("Configuração salva."));
      router.refresh();
    } catch {
      setMensagem(t("Não foi possível salvar. Tente novamente."));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {podeGerarLink ? <LinkPublicoDoPainel ativoDesde={linkPublicoDesde} /> : null}
      <section className="grid gap-3 rounded-xl border bg-card p-4 md:grid-cols-2">
        <label className="grid gap-1 text-xs font-medium">
          {t("Campanhas do discador (ids, separados por vírgula)")}
          <input className={campo} value={campanhas} onChange={(e) => setCampanhas(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Papel mínimo para ver o painel")}
          <select
            className={campo}
            value={rascunho.papel_minimo}
            onChange={(e) => setRascunho((c) => ({ ...c, papel_minimo: e.target.value as ConfigDoPainel["papel_minimo"] }))}
          >
            <option value="agent">{t("Atendente")}</option>
            <option value="manager">{t("Gestor")}</option>
            <option value="admin">{t("Administrador")}</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Fontes de repescagem (importação de base)")}
          <input className={campo} value={repescagem} onChange={(e) => setRepescagem(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Fontes de teste (ficam fora do painel)")}
          <input className={campo} value={teste} onChange={(e) => setTeste(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Etapas de visita agendada")}
          <input className={campo} value={agendada} onChange={(e) => setAgendada(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Etapas de visita realizada")}
          <input className={campo} value={realizada} onChange={(e) => setRealizada(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Prefixo da régua no nome da campanha")}
          <input
            className={campo}
            value={rascunho.disparos.prefixo_regua}
            onChange={(e) => setRascunho((c) => ({ ...c, disparos: { ...c.disparos, prefixo_regua: e.target.value } }))}
          />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          {t("Prefixo da onda no nome da campanha")}
          <input
            className={campo}
            value={rascunho.disparos.prefixo_onda}
            onChange={(e) => setRascunho((c) => ({ ...c, disparos: { ...c.disparos, prefixo_onda: e.target.value } }))}
          />
        </label>
      </section>

      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t("Filas da roleta")}</h2>
        <button
          type="button"
          className={botao}
          onClick={() =>
            setRascunho((c) => ({
              ...c,
              filas: [
                ...c.filas,
                { id: idNovo("fila"), nome: t("Nova fila"), empreendimentos: [], incluir_tag_safira: false, membros: [], ciclo_desde: null },
              ],
            }))
          }
        >
          {t("Adicionar fila")}
        </button>
      </div>
      {rascunho.filas.length === 0 ? <p className="text-sm text-muted-foreground">{t("Nenhuma fila configurada.")}</p> : null}

      {rascunho.filas.map((fila) => (
        <section key={fila.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs font-medium">
              {t("Nome da fila")}
              <input className={campo} value={fila.nome} maxLength={60} onChange={(e) => mudarFila(fila.id, (f) => ({ ...f, nome: e.target.value }))} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={fila.incluir_tag_safira}
                onChange={(e) => mudarFila(fila.id, (f) => ({ ...f, incluir_tag_safira: e.target.checked }))}
              />
              {t("Inclui os leads da base antiga da Safira (etiqueta)")}
            </label>
            <button
              type="button"
              className={botao}
              onClick={() => setRascunho((c) => ({ ...c, filas: c.filas.filter((f) => f.id !== fila.id) }))}
            >
              {t("Remover fila")}
            </button>
          </div>

          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-xs font-medium">{t("Empreendimentos (funis) desta fila")}</legend>
            {funis.map((funil) => (
              <label key={funil.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={fila.empreendimentos.some((e) => e.pipeline_id === funil.id)}
                  onChange={(e) =>
                    mudarFila(fila.id, (f) => ({
                      ...f,
                      empreendimentos: e.target.checked
                        ? [...f.empreendimentos, { pipeline_id: funil.id }]
                        : f.empreendimentos.filter((x) => x.pipeline_id !== funil.id),
                    }))
                  }
                />
                {funil.nome}
              </label>
            ))}
          </fieldset>

          {fila.membros.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("Nenhum corretor cadastrado.")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1">{t("Corretor")}</th>
                    <th className="py-1">{t("Id no CV")}</th>
                    <th className="py-1">{t("Ordem")}</th>
                    <th className="py-1">{t("Ativo")}</th>
                    <th className="py-1">{t("Ausente até")}</th>
                    <th className="py-1">{t("Peso")}</th>
                    <th className="py-1" />
                  </tr>
                </thead>
                <tbody>
                  {fila.membros.map((m) => (
                    <tr key={m.id}>
                      <td className="py-1 pr-2">
                        <input className={campo} value={m.nome} maxLength={80} onChange={(e) => mudarMembro(fila.id, m.id, { nome: e.target.value })} />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          className={`${campo} w-24`}
                          inputMode="numeric"
                          value={m.cv_corretor_id ?? ""}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            mudarMembro(fila.id, m.id, { cv_corretor_id: e.target.value && Number.isInteger(v) && v > 0 ? v : null });
                          }}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          className={`${campo} w-16`}
                          type="number"
                          min={0}
                          max={999}
                          value={m.ordem}
                          onChange={(e) => mudarMembro(fila.id, m.id, { ordem: Math.max(0, Math.min(999, Number(e.target.value) || 0)) })}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input type="checkbox" checked={m.ativo} onChange={(e) => mudarMembro(fila.id, m.id, { ativo: e.target.checked })} />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          className={campo}
                          type="datetime-local"
                          value={paraCampo(m.ausente_ate)}
                          onChange={(e) => mudarMembro(fila.id, m.id, { ausente_ate: doCampo(e.target.value) })}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          className={`${campo} w-16`}
                          type="number"
                          min={1}
                          max={10}
                          value={m.peso}
                          disabled={!pesoLiberado}
                          title={pesoLiberado ? undefined : t("Peso liberado depois")}
                          onChange={(e) => mudarMembro(fila.id, m.id, { peso: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })}
                        />
                        {pesoLiberado ? null : <span className="ml-1 text-xs text-muted-foreground">{t("Peso liberado depois")}</span>}
                      </td>
                      <td className="py-1">
                        <button
                          type="button"
                          className={botao}
                          onClick={() => mudarFila(fila.id, (f) => ({ ...f, membros: f.membros.filter((x) => x.id !== m.id) }))}
                        >
                          {t("Remover")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div>
            <button
              type="button"
              className={botao}
              onClick={() =>
                mudarFila(fila.id, (f) => ({
                  ...f,
                  membros: [
                    ...f.membros,
                    {
                      id: idNovo("pessoa"),
                      nome: t("Novo corretor"),
                      cv_corretor_id: null,
                      ordem: f.membros.length,
                      ativo: true,
                      ausente_ate: null,
                      peso: 1,
                      voltou_em: null,
                    },
                  ],
                }))
              }
            >
              {t("Adicionar corretor")}
            </button>
          </div>
        </section>
      ))}

      <div className="flex items-center gap-3">
        <button type="button" className={`${botao} bg-primary text-primary-foreground`} disabled={ocupado} onClick={() => void salvar()}>
          {t("Salvar configuração")}
        </button>
        {mensagem ? <span role="status" className="text-sm">{mensagem}</span> : null}
      </div>
    </div>
  );
}
