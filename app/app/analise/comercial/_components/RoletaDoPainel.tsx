"use client";

/**
 * A aba Roleta: as filas com o próximo da vez em destaque, ausentes em cinza,
 * quanto cada um recebeu no ciclo e no mês, e o histórico lead a lead.
 *
 * Com um lead escolhido no card (`?lead=`), a fila dele ganha as ações:
 * confirmar o próximo, pular (o pulado continua sendo o próximo) ou atribuir
 * fora da roleta (motivo obrigatório). Quem decide é o SERVIDOR
 * (`POST /api/v1/painel-comercial/roleta`); a tela só mostra e pede.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import type { EstadoDaRoleta, LinhaDoHistorico } from "@/lib/painel-comercial/roleta-servidor";

interface LeadDaRoleta {
  id: string;
  fila_id: string;
  fila: string;
  corretor_atual: string | null;
}

const ROTULO_DO_TIPO = {
  roleta: "Roleta",
  pulo: "Roleta (pulou alguém)",
  manual: "Fora da roleta",
} as const;

const campo = "rounded-md border bg-background px-2 py-1 text-sm";
const botao = "rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50";

export function RoletaDoPainel({
  estado,
  lead,
  leadPedido,
  podeConfigurar,
  historico,
}: {
  estado: EstadoDaRoleta;
  lead: LeadDaRoleta | null;
  leadPedido: boolean;
  podeConfigurar: boolean;
  historico: LinhaDoHistorico[];
}) {
  const t = useT();
  const router = useRouter();
  const [ocupado, setOcupado] = useState(false);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [motivo, setMotivo] = useState("");
  const [manual, setManual] = useState("");
  const pessoas = estado.filas.flatMap((f) => f.membros.map((m) => ({ id: m.id, nome: m.nome, fila: f.nome })));

  async function pedir(corpo: Record<string, unknown>) {
    setOcupado(true);
    setMensagem(null);
    try {
      const resposta = await fetch("/api/v1/painel-comercial/roleta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
      });
      const json = (await resposta.json().catch(() => null)) as
        | { data?: { corretor?: string }; error?: { message?: string } }
        | null;
      if (!resposta.ok) {
        setMensagem(json?.error?.message ?? t("Não foi possível concluir a ação. Tente novamente."));
        return;
      }
      setMensagem(json?.data?.corretor ? `${t("Feito:")} ${json.data.corretor}` : t("Feito."));
      setMotivo("");
      setManual("");
      router.refresh();
    } catch {
      setMensagem(t("Não foi possível concluir a ação. Tente novamente."));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {leadPedido && !lead ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("O lead escolhido não é de nenhum empreendimento coberto por uma fila.")}
        </p>
      ) : null}
      {lead ? (
        <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          {t("Atribuindo o lead escolhido no card")} · {t("Fila")}: <strong>{lead.fila}</strong>
          {lead.corretor_atual ? ` · ${t("Corretor atual")}: ${lead.corretor_atual}` : ""}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("Para atribuir, abra o lead e use o botão “Atribuir corretor”.")}
        </p>
      )}
      {mensagem ? (
        <p role="alert" className="text-sm">
          {mensagem}
        </p>
      ) : null}

      {estado.filas.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhuma fila configurada.")}</p>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        {estado.filas.map((fila) => {
          const proximo = fila.membros.find((m) => m.id === fila.proximo_id) ?? null;
          const ativa = lead?.fila_id === fila.id;
          return (
            <section key={fila.id} className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">{fila.nome}</h2>
                {podeConfigurar ? (
                  <button
                    type="button"
                    className={botao}
                    disabled={ocupado}
                    onClick={() => {
                      if (window.confirm(t("Zerar o ciclo desta fila? O histórico não é apagado."))) {
                        void pedir({ acao: "zerar_ciclo", fila_id: fila.id });
                      }
                    }}
                  >
                    {t("Zerar ciclo")}
                  </button>
                ) : null}
              </div>
              {fila.membros.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("Nenhum corretor cadastrado.")}</p>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1">{t("Corretor")}</th>
                      <th className="py-1 text-right">{t("No ciclo")}</th>
                      <th className="py-1 text-right">{t("No mês")}</th>
                      <th className="py-1 text-right">{t("Fora da roleta no mês")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fila.membros.map((m) => {
                      const fora = !m.ativo || m.ausente;
                      return (
                        <tr key={m.id} className={fora ? "text-muted-foreground" : ""}>
                          <td className="py-1">
                            {m.id === fila.proximo_id ? (
                              <span className="mr-2 rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
                                {t("Próximo")}
                              </span>
                            ) : null}
                            {m.nome}
                            {!m.ativo ? ` · ${t("inativo")}` : m.ausente ? ` · ${t("ausente")}` : ""}
                          </td>
                          <td className="py-1 text-right tabular-nums">{m.no_ciclo}</td>
                          <td className="py-1 text-right tabular-nums">{m.no_mes}</td>
                          <td className="py-1 text-right tabular-nums">{m.manuais_no_mes}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {ativa && lead ? (
                <div className="mt-4 flex flex-col gap-2 border-t pt-3">
                  <button
                    type="button"
                    className={`${botao} bg-primary text-primary-foreground`}
                    disabled={ocupado || !proximo}
                    onClick={() => void pedir({ acao: "atribuir", fila_id: fila.id, lead_id: lead.id, esperado_id: proximo?.id })}
                  >
                    {proximo ? `${t("Confirmar")}: ${proximo.nome}` : t("Ninguém disponível")}
                  </button>
                  <label className="grid gap-1 text-xs">
                    {t("Motivo (para pular ou atribuir fora da roleta)")}
                    <input className={campo} value={motivo} maxLength={200} onChange={(e) => setMotivo(e.target.value)} />
                  </label>
                  <button
                    type="button"
                    className={botao}
                    disabled={ocupado || !proximo}
                    onClick={() =>
                      void pedir({ acao: "pular", fila_id: fila.id, lead_id: lead.id, pulado_id: proximo?.id, motivo })
                    }
                  >
                    {t("Pular o próximo (indisponível agora)")}
                  </button>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="grid gap-1 text-xs">
                      {t("Atribuir fora da roleta")}
                      <select className={campo} value={manual} onChange={(e) => setManual(e.target.value)}>
                        <option value="">{t("Escolha o corretor")}</option>
                        {pessoas.map((p) => (
                          <option key={`${p.fila}-${p.id}`} value={p.id}>
                            {p.nome} · {p.fila}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className={botao}
                      disabled={ocupado || !manual || motivo.trim() === ""}
                      onClick={() =>
                        void pedir({ acao: "manual", fila_id: fila.id, lead_id: lead.id, corretor_id: manual, motivo })
                      }
                    >
                      {t("Atribuir com motivo")}
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      <section className="rounded-xl border bg-card">
        <h2 className="border-b px-4 py-3 font-semibold">{t("Histórico")}</h2>
        {historico.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t("Nenhuma atribuição ainda.")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">{t("Quando")}</th>
                  <th className="px-3 py-2">{t("Fila")}</th>
                  <th className="px-3 py-2">{t("Corretor")}</th>
                  <th className="px-3 py-2">{t("Como")}</th>
                  <th className="px-3 py-2">{t("Motivo")}</th>
                  <th className="px-3 py-2">{t("Quem")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {historico.map((h, i) => (
                  <tr key={`${h.lead_id}-${i}`}>
                    <td className="px-3 py-2 tabular-nums">{h.em}</td>
                    <td className="px-3 py-2">{h.fila}</td>
                    <td className="px-3 py-2">{h.corretor}</td>
                    <td className="px-3 py-2">
                      {t(ROTULO_DO_TIPO[h.tipo])}
                      {h.pulado ? ` · ${h.pulado}` : ""}
                    </td>
                    <td className="px-3 py-2">{h.motivo ?? "—"}</td>
                    <td className="px-3 py-2">{h.por ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
