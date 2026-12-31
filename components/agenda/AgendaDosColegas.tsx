"use client";

import { useId, useState, useTransition } from "react";

import {
  definirAgendaDosColegas,
  type ErroAgendaDosColegas,
} from "@/app/actions/settings/definirAgendaDosColegas";
import {
  type ModoDosColegasNaAgenda,
  type RegraDosColegasNaAgenda,
} from "@/lib/agenda/colegas-na-agenda";
import { useT } from "@/hooks/i18n/useT";

/**
 * AGENDA DOS COLEGAS — a opção da migration 0343 (issue #978) e a terceira
 * posição por SETOR da #5304 (migration 9650).
 *
 * Mora em Configurações › Tipos de agendamento, ao lado de "Clientes pela
 * agenda" e dos prazos da agenda: é a tela das regras de comportamento da
 * agenda por organização.
 *
 * ─── As três posições ──────────────────────────────────────────────────────
 *
 *   TODOS    o padrão, e o de quem já instalou: qualquer Atendente cancela e
 *            remarca o compromisso de qualquer colega. É o comportamento de
 *            sempre, e por isso não há nada a avisar nem a confirmar.
 *   NINGUÉM  cada Atendente mexe só no compromisso de que é dono; Gerente e
 *            Administrador seguem mexendo em tudo.
 *   SETORES  quem está num dos setores escolhidos (Equipe → Atendimento) mexe
 *            na agenda de todos; quem está fora fica como em NINGUÉM. É o
 *            desenho da central de agendamento (#5304): quem marca não é quem
 *            atende, e os vendedores não ganham a agenda dos consultores.
 *
 * ⚠️ NÃO PEDE CONFIRMAÇÃO, e a diferença para "Clientes pela agenda" é o
 * motivo: ali ligar reescreve etiquetas de toda a organização numa transação.
 * Aqui não se reescreve dado nenhum — a regra é lida no ato, e desfazer é
 * escolher outra posição. Um diálogo de confirmação para o que se desfaz com o
 * mesmo clique seria cerimônia.
 *
 * ⚠️ ESTA OPÇÃO TAMBÉM MUDA O QUE O ATENDENTE VÊ — na agenda E nas tarefas.
 * Desligada (ou fora dos setores escolhidos), a agenda e as tarefas seguem
 * `visibility_mode` (Configurações › "O que cada atendente enxerga"): as
 * policies `fn_can_view_appointment` e `fn_can_view_task`. Nas outras posições,
 * a RLS abre a organização inteira para quem está liberado.
 *
 * ⚠️ A TELA NÃO É A AUTORIZAÇÃO. Quem decide é o banco: a RPC
 * `fn_definir_regra_dos_colegas_na_agenda` para gravar e
 * `fn_colegas_podem_mexer_na_agenda` para cada leitura e cada escrita na agenda.
 * `podeMudar` é cortesia — desabilita o controle para quem o banco recusaria de
 * qualquer jeito. Aqui só se REFLETE a posição que o banco aplica: a comparação
 * de setor de quem usa a agenda acontece lá, com `auth.uid()`.
 */

/** A frase de cada recusa. As gerais são as que "Clientes pela agenda" já usa. */
const TEXTO_DO_ERRO: Record<ErroAgendaDosColegas, string> = {
  sessao: "Sua sessão expirou. Entre de novo.",
  somente_leitura: "Acompanhamento somente leitura ou encerrado.",
  sem_empresa: "Nenhuma empresa ativa.",
  sem_permissao: "Só um gerente ou administrador pode mudar essa regra.",
  mfa: "Confirme a verificação em duas etapas.",
  tente_de_novo: "Outra mudança estava em andamento. Tente de novo.",
  falha: "Não consegui salvar essa mudança agora.",
};

export function AgendaDosColegas({
  ligadoInicial,
  regraInicial,
  setoresDisponiveis = [],
  podeMudar,
}: {
  /** O booleano de sempre — a tela antiga e os testes de layout passam só ele. */
  ligadoInicial: boolean;
  /**
   * A regra completa, quando a página já a leu (`fn_regra_dos_colegas_na_agenda`
   * ou o próprio `settings`). Ausente, a tela cai no booleano: `true` = todos,
   * `false` = ninguém.
   */
  regraInicial?: RegraDosColegasNaAgenda;
  /** Os setores de Equipe → Atendimento da organização, para o modo por setor. */
  setoresDisponiveis?: ReadonlyArray<{ id: string; nome: string }>;
  /**
   * Espelha o piso `manager` que `fn_definir_regra_dos_colegas_na_agenda`
   * cobra. Cortesia, não autorização.
   */
  podeMudar: boolean;
}) {
  const t = useT();
  const idDoRotulo = useId();
  const inicial: RegraDosColegasNaAgenda =
    regraInicial ?? { modo: ligadoInicial ? "todos" : "ninguem", setores: [] };
  const [regra, setRegra] = useState<RegraDosColegasNaAgenda>(inicial);
  const [selecionados, setSelecionados] = useState<readonly string[]>(inicial.setores);
  const [erro, setErro] = useState<ErroAgendaDosColegas | null>(null);
  const [salvando, iniciar] = useTransition();

  function aplicar(modo: ModoDosColegasNaAgenda, setores: readonly string[]) {
    setErro(null);
    iniciar(async () => {
      const r = await definirAgendaDosColegas({ modo, setores: [...setores] });
      if (!r.ok) {
        setErro(r.erro);
        return;
      }
      // O estado vem do CORPO da action (o que o banco gravou), nunca de um
      // `router.refresh` que perca a corrida para os prefetches.
      setRegra({ modo: r.modo, setores: r.setores });
      setSelecionados(r.setores);
    });
  }

  function trocarModo(modo: ModoDosColegasNaAgenda) {
    // "Setores" sem nenhum marcado não é uma posição: a RPC recusa, e a tela
    // mostra a lista para a pessoa escolher antes de gravar. Só o clique num
    // setor grava.
    if (modo === "setores" && selecionados.length === 0) {
      setRegra({ modo, setores: selecionados });
      return;
    }
    aplicar(modo, modo === "setores" ? selecionados : []);
  }

  function alternarSetor(id: string, marcado: boolean) {
    const proximos = marcado
      ? [...new Set([...selecionados, id])].sort()
      : selecionados.filter((x) => x !== id);
    setSelecionados(proximos);
    // Desmarcar o último setor deixaria o modo sem sentido: a lista continua na
    // tela e nada é gravado até haver pelo menos um.
    if (proximos.length > 0) aplicar("setores", proximos);
    else setRegra({ modo: "setores", setores: [] });
  }

  const modo = regra.modo;

  return (
    <section className="space-y-3 rounded-xl border p-4" data-testid="agenda-dos-colegas">
      <h2 className="font-semibold">{t("Agenda dos colegas")}</h2>

      <fieldset className="space-y-2" disabled={!podeMudar || salvando}>
        <legend className="text-sm font-medium">
          {t("Quem pode mexer na agenda dos colegas")}
        </legend>

        {/* O texto de cada posição vai LITERAL em cada ramo: `t()` sobre uma
            variável traduziria dado de tabela, e o gate de i18n recusa isso. */}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="agenda-dos-colegas-modo"
            checked={modo === "todos"}
            onChange={() => trocarModo("todos")}
            data-testid="agenda-dos-colegas-modo-todos"
            className="mt-0.5"
          />
          <span id={idDoRotulo}>{t("Todos os atendentes")}</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="agenda-dos-colegas-modo"
            checked={modo === "ninguem"}
            onChange={() => trocarModo("ninguem")}
            data-testid="agenda-dos-colegas-modo-ninguem"
            className="mt-0.5"
          />
          <span>{t("Ninguém: cada atendente mexe só na própria agenda")}</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="agenda-dos-colegas-modo"
            checked={modo === "setores"}
            onChange={() => trocarModo("setores")}
            data-testid="agenda-dos-colegas-modo-setores"
            className="mt-0.5"
          />
          <span>{t("Só os setores escolhidos")}</span>
        </label>
      </fieldset>

      {modo === "setores" && (
        <div className="space-y-2 rounded-lg border border-border p-3" data-testid="agenda-dos-colegas-setores">
          <p className="text-sm font-medium">{t("Setores que mexem na agenda de todos")}</p>
          {setoresDisponiveis.length === 0 ? (
            <p className="text-sm text-text-muted">
              {t("Nenhum setor cadastrado em Equipe → Atendimento.")}
            </p>
          ) : (
            <>
              {setoresDisponiveis.map((setor) => (
                <label key={setor.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selecionados.includes(setor.id)}
                    onChange={(e) => alternarSetor(setor.id, e.target.checked)}
                    disabled={!podeMudar || salvando}
                    data-testid={`agenda-dos-colegas-setor-${setor.id}`}
                  />
                  <span>{setor.nome}</span>
                </label>
              ))}
              {selecionados.length === 0 && (
                <p className="text-sm text-text-muted">{t("Escolha pelo menos um setor.")}</p>
              )}
            </>
          )}
        </div>
      )}

      <p className="text-sm text-text-muted">
        {t(
          "Quem está liberado vê, cancela e remarca o compromisso de qualquer colega, e vê e mexe nas tarefas da equipe. Gerentes e administradores mexem em tudo em qualquer posição.",
        )}
      </p>

      <p className="text-sm" data-testid="agenda-dos-colegas-estado">
        {modo === "todos"
          ? t("Todos: qualquer atendente mexe na agenda e nas tarefas de qualquer colega.")
          : modo === "ninguem"
            ? t(
                "Ninguém: cada atendente mexe só na própria agenda, e a agenda e as tarefas seguem o que ele enxerga. Gerentes e administradores continuam mexendo em tudo.",
              )
            : selecionados.length > 0
              ? t(
                  "Por setor: quem está num dos setores escolhidos mexe na agenda e nas tarefas de todos; quem está fora fica como em “Ninguém”. Gerentes e administradores continuam mexendo em tudo.",
                )
              : t("Por setor: escolha pelo menos um setor para a regra valer.")}
      </p>

      <p className="text-sm text-text-muted">
        {t(
          "Fora de “Todos”, a agenda e as tarefas também seguem “O que cada atendente enxerga”: em “Só os seus” ou “Os seus, mais os que ainda não têm dono”, a pessoa vê e mexe só nos próprios compromissos e nas próprias tarefas, mais as que ela criou (e, no segundo modo, o que ainda não tem dono). Em “Todos veem tudo”, ela continua vendo tudo.",
        )}
      </p>

      {!podeMudar && (
        <p className="text-sm text-text-muted">
          {t("Só um gerente ou administrador pode mudar essa regra.")}
        </p>
      )}

      {erro && (
        <p role="alert" className="text-sm text-destructive" data-testid="agenda-dos-colegas-erro">
          {t(TEXTO_DO_ERRO[erro])}
        </p>
      )}
    </section>
  );
}
