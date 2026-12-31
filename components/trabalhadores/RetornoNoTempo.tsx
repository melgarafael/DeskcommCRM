"use client";

import { NODE_VISUALS } from "@/app/app/ai/followups/[id]/_components/nodes/nodeVisuals";
import { branchIdForCondition, flowGraphSchema, nodeBranches, type FlowGraph } from "@/lib/followup/graph-schema";
import type { ItemDaProposta } from "@/lib/trabalhadores/respostas";

import { diaEHora } from "./formatos";
import { Detalhes, useFormato } from "./pecas";

type NoTempo = NonNullable<ItemDaProposta["no_tempo"]>;

export function nomeDoCaminho(no: FlowGraph["nodes"][number], ligacao: FlowGraph["edges"][number], t: (s: string) => string): string {
  const caminho = nodeBranches(no).find((c) => c.id === branchIdForCondition(no, ligacao.condition));
  if (caminho?.label) return t(caminho.label);
  // Condição sem nome: vale a posição dela na lista logo acima.
  if (caminho?.check && no.type === "condition") return `${t("Condição")} ${no.config.checks.indexOf(caminho.check) + 1}`;
  return t("Outros casos");
}

/** A sequência contada no relógio, para um começo de exemplo. A conta vem pronta do servidor. */
export function RetornoNoTempo({ item }: { item: Pick<ItemDaProposta, "depois" | "no_tempo"> }) {
  const { t, tag } = useFormato();
  const simulado = item.no_tempo;
  const lido = flowGraphSchema.safeParse(item.depois?.grafo);
  if (!simulado || !lido.success) return null;
  const { nodes, edges } = lido.data;
  const quando = (iso: string) => diaEHora(iso, tag, simulado.fuso);
  const numero = (id: string) => String(nodes.findIndex((n) => n.id === id) + 1);
  const [principal, ...desvios] = simulado.trechos;
  const titulo = (saida: NonNullable<NoTempo["trechos"][number]["saida"]>) => {
    const no = nodes.find((n) => n.id === saida.no_id);
    const ligacao = edges.find((e) => e.id === saida.ligacao_id);
    const caminho = no && ligacao ? nomeDoCaminho(no, ligacao, t) : t("Outros casos");
    return (saida.responde ? t("No passo {n}, se responder na hora: {caminho}") : t("No passo {n}: {caminho}"))
      .replace("{n}", numero(saida.no_id))
      .replace("{caminho}", () => caminho);
  };
  const trecho = ({ passos, fim }: NoTempo["trechos"][number]) => (
    <ol className="space-y-2">
      {passos.map((p, i) => {
        const tipo = t(NODE_VISUALS[p.tipo].defaultLabel);
        return (
          <li key={i}>
            <p className="[overflow-wrap:anywhere]">
              <time dateTime={p.em} className="font-medium">{quando(p.em)}</time>
              {` · ${t("passo {n}").replace("{n}", numero(p.no_id))} · ${p.rotulo === NODE_VISUALS[p.tipo].defaultLabel ? tipo : `${tipo}: ${p.rotulo}`}`}
            </p>
            {p.ate ? <p className="text-xs text-text-muted">{t("Espera até {data}").replace("{data}", quando(p.ate))}</p> : null}
            {p.adiado ? <p className="text-xs text-text-muted">{t("Esperou abrir o horário de envio.")}</p> : null}
            {p.varia ? (
              <p className="text-xs text-text-muted">
                {p.varia === "a_ia_escolhe"
                  ? t("Este é o tempo máximo: a IA pode escolher um menor.")
                  : t("Depende da data gravada no negócio. Aqui vale a data do começo.")}
              </p>
            ) : null}
          </li>
        );
      })}
      <li className="text-text-muted">
        {fim.como === "termina"
          ? t("A sequência termina em {data}.").replace("{data}", quando(fim.em))
          : fim.como === "junta"
            ? t("Em {data}, segue para o passo {n}, que já aparece nesta lista.").replace("{data}", quando(fim.em)).replace("{n}", numero(fim.no_id))
            : fim.como === "nao_simulado"
              ? t("Este caminho não foi simulado: ele depende de algo que este exemplo não consegue supor.")
              : t("O desenho não diz para onde seguir daqui.")}
      </li>
    </ol>
  );
  return (
    <section className="space-y-3">
      <div>
        <p className="font-medium">{t("Quando cada passo aconteceria")}</p>
        <p className="text-xs text-text-muted">
          {t("Exemplo para quem começasse em {data}, no horário da empresa. Nada foi enviado.").replace("{data}", quando(simulado.inicio))}
        </p>
        {simulado.com_numero ? null : (
          <p className="text-xs text-text-muted">{t("Nenhum número está ligado, e o horário de envio ainda não entrou nesta conta.")}</p>
        )}
        <p className="text-xs text-text-muted">
          {t("O intervalo entre um envio e outro e o limite de mensagens por dia não entram nesta conta: no dia, a mensagem pode sair um pouco depois.")}
        </p>
        {simulado.resposta_encerra ? (
          <p>
            {nodes.some((n) => n.type === "wait" && n.config.mode !== "smart" && n.config.immune_to_reply)
              ? t("Se o cliente responder, a sequência termina, a não ser durante uma espera que ignora respostas.")
              : t("Se o cliente responder, a sequência termina.")}
          </p>
        ) : null}
        {item.depois?.is_active === false ? (
          <p>{t("Esta sequência fica em rascunho: ela só entra no ar quando alguém aprovar a publicação.")}</p>
        ) : null}
      </div>
      {principal ? trecho(principal) : null}
      {desvios.length > 0 ? (
        <Detalhes titulo={t("Outros caminhos")}>
          <ul className="space-y-4">
            {desvios.map((d) => (
              <li key={d.saida!.ligacao_id} className="space-y-1">
                <p className="font-medium">{titulo(d.saida!)}</p>
                {trecho(d)}
              </li>
            ))}
          </ul>
        </Detalhes>
      ) : null}
    </section>
  );
}
