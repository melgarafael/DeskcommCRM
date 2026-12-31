"use client";
/**
 * O formulário da tela de distribuição de atendimento (issue #144).
 *
 * A cópia é a parte que importa aqui, não o layout: quem instala este produto
 * numa VPS não sabe o que é "round robin" nem "visibility mode". Cada opção diz
 * o que ACONTECE com o cliente e com o atendente, e cada modo tem a sua
 * consequência escrita — inclusive a ruim.
 */
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import type { VisibilityMode } from "@/lib/auth/types";
import {
  PRAZO_MAX_MINUTOS,
  PRAZO_MAX_MINUTOS_DEVOLUCAO,
  PRAZO_MIN_MINUTOS,
} from "@/lib/escalacao/devolucao-automatica";
import { PRAZO_PADRAO_DO_SILENCIO_MINUTOS } from "@/lib/escalacao/atendimento-manual";
import {
  ROUTING_MODES,
  VISIBILITY_MODES,
  type DestinoDoHandoffConfig,
  type RoutingMode,
} from "@/lib/schemas/routing";
import { DESTINOS_DO_ATRIBUTO } from "@/lib/schemas/webhooks";
import { useT } from "@/hooks/i18n/useT";

export interface AtendimentoConfig {
  mode: RoutingMode;
  max_retries: number;
  backoff_seconds: number;
  visibility_mode: VisibilityMode;
  /**
   * #4381 — no modo "Só os seus", esconde da lista de Contatos as fichas que já
   * são de outro vendedor. Desligado é o padrão do produto.
   */
  esconder_contatos_de_outros_vendedores: boolean;
  /** `null` = nunca devolve sozinho (o padrão do produto). */
  handoff_return_after_minutes: number | null;
  /** "A conversa fica com quem atendeu" — desligado é o padrão do produto. */
  conversation_stays_with_attendant: boolean;
  /** "Assumir preenche a carteira do cliente sem dono" — desligado é o padrão do produto. */
  claim_fills_empty_carteira: boolean;
  /**
   * #3937 (o resto da issue) — conversa de contato `fornecedor` entra no rodízio?
   * Desligado é o padrão do produto: o fornecedor fica sem dono, no Inbox.
   */
  distribuir_contato_fornecedor: boolean;
  /** Minutos de silêncio da IA após resposta pelo celular. `null` = o padrão de 60. */
  manual_reply_silence_minutes: number | null;
  /**
   * #3804 item 3 — para QUEM vai a conversa quando a IA a passa para uma pessoa.
   * `null` = desligado: a conversa fica na fila da Central, como hoje.
   */
  destino_do_handoff: DestinoDoHandoffConfig | null;
}

/**
 * A cópia dos modos de distribuição. Exportada porque a tela por número
 * (`_channels-form.tsx`, issue #2331) precisa dos MESMOS rótulos: o modo do
 * número é o mesmo conjunto, e o dono do negócio tem que ler a mesma frase nos
 * dois lugares.
 */
export const MODO_COPY: Record<RoutingMode, { titulo: string; corpo: string }> = {
  manual: {
    titulo: "Cada um pega o que quiser",
    corpo:
      "Todo cliente novo cai numa fila aberta e o primeiro atendente que clicar assume. " +
      "Simples, e é onde nasce a discussão de quem furou a fila.",
  },
  round_robin: {
    titulo: "Rodízio automático entre os atendentes",
    corpo:
      "Cliente 1 vai para o atendente A, cliente 2 para o B, e ao acabar a lista volta ao " +
      "primeiro. Quem recebe é sempre quem está há mais tempo sem receber — entre os que " +
      "estão disponíveis e dentro do horário. Ninguém escolhe, então não há fila furada.",
  },
  load: {
    titulo: "Vai para quem tem menos conversas na mão",
    corpo:
      "Cada cliente novo cai com quem está com MENOR número de conversas em aberto. Em caso " +
      "de empate vale o rodízio — quem está há mais tempo sem receber leva. Entre os que estão " +
      "disponíveis e dentro do horário, como nos outros modos. É o modo para time grande, " +
      "onde deixar uma pessoa com tudo e outra parada custa caro.",
  },
};

/**
 * O TEXTO DIZ O QUE O MODO ESCONDE **E** O QUE ELE NÃO ESCONDE (issue #4381).
 *
 * Medido no banco (baseline + RLS) com o papel `agent`, uma organização por
 * modo, quatro linhas por tabela:
 *
 *   · `all`                   — vê conversa, negócio, contato e tarefa de todos;
 *   · `own_and_unassigned`    — conversas e negócios PRÓPRIOS + os sem dono; os
 *                               do colega ficam fora;
 *   · `own`                   — só conversas e negócios próprios, nem a fila;
 *   · `contacts` nos três     — a leitura é por ORGANIZAÇÃO
 *                               (`tenant_isolation_contacts_read`), então a
 *                               lista inteira continua visível, inclusive a do
 *                               cliente que está na carteira de um colega;
 *   · agenda e tarefas        — eixo PRÓPRIO (opção "Atendentes podem mexer na
 *                               agenda dos colegas", ligada por padrão): no
 *                               padrão o atendente continua vendo as da equipe
 *                               nos três modos. Por isso o texto abaixo fala de
 *                               conversas e negócios, e não promete recorte em
 *                               agenda/tarefas.
 *
 * Era a linha de `contacts` que faltava: o texto antigo prometia "vê apenas o que
 * foi direcionado a ele" sem ressalva, e quem lia concluía que ver Contatos era
 * falha de permissão. O padrão continua sendo Contatos visíveis; a OPÇÃO que
 * recorta no modo "Só os seus" é a saída 2 da issue (#4381), entregue pela
 * migration 9696, e o texto estrito aponta para ela em vez de prometer
 * ocultação incondicional.
 */
const VISIBILIDADE_COPY: Record<VisibilityMode, { titulo: string; corpo: string }> = {
  all: {
    titulo: "Todos veem tudo",
    corpo:
      "Qualquer atendente abre a conversa e o negócio de qualquer colega. Contatos, empresas " +
      "e pessoas continuam visíveis para a empresa toda.",
  },
  own_and_unassigned: {
    titulo: "Os seus, mais os que ainda não têm dono",
    corpo:
      "O atendente vê a própria carteira e a fila de quem chegou agora — conversas e negócios " +
      "sem dono. O que já é de um colega fica fora. Contatos, empresas e pessoas continuam " +
      "visíveis para a empresa toda, mesmo os de clientes que estão com um colega.",
  },
  own: {
    titulo: "Só os seus",
    corpo:
      "O atendente vê apenas as conversas e os negócios direcionados a ele — nem a fila. " +
      "Contatos, empresas e pessoas continuam visíveis para a empresa toda; com a opção abaixo ligada, " +
      "a lista de Contatos esconde as fichas que já são de outro vendedor. Combine com o rodízio: sem " +
      "alguém distribuindo, ninguém recebe nada e as telas ficam vazias.",
  },
  own_and_sector: {
    titulo: "Os seus e os do seu setor",
    corpo:
      "O atendente vê a própria carteira, as conversas que estão no setor dele e os negócios cujo responsável está num setor em comum com o dele — é o modo para cobrir férias e ausências. As conversas e os negócios dos outros setores continuam fora do alcance dele.",
  },
};

function Escolha({
  nome,
  valor,
  atual,
  titulo,
  corpo,
  onPick,
  disabled,
}: {
  nome: string;
  valor: string;
  atual: string;
  titulo: string;
  corpo: string;
  onPick: (v: string) => void;
  disabled: boolean;
}) {
  const marcado = atual === valor;
  return (
    <label
      data-testid={`opcao-${nome}-${valor}`}
      data-marcada={marcado ? "sim" : "nao"}
      className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
        marcado ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"
      }`}
    >
      <input
        type="radio"
        name={nome}
        value={valor}
        checked={marcado}
        onChange={() => onPick(valor)}
        disabled={disabled}
        className="mt-1 h-4 w-4 shrink-0 accent-primary"
        aria-label={titulo}
      />
      <span className="space-y-1">
        <span className="block text-sm font-medium">{titulo}</span>
        <span className="block text-xs text-muted-foreground">{corpo}</span>
      </span>
    </label>
  );
}

export function AtendimentoForm({
  initial,
  setoresLigado = false,
}: {
  initial: AtendimentoConfig;
  /** Módulo opcional `setores` (doc 213): desligado, o modo do setor não é oferecido. */
  setoresLigado?: boolean;
}) {
  const t = useT();
  const [form, setForm] = useState<AtendimentoConfig>(initial);
  const [salvo, setSalvo] = useState<AtendimentoConfig>(initial);
  const [isPending, startTransition] = useTransition();

  const sujo = JSON.stringify(form) !== JSON.stringify(salvo);

  /**
   * O aviso que evita o pior par de escolhas. Não é decoração: "só os seus" com
   * distribuição manual significa que ninguém enxerga a fila para pegar, então
   * nada é atendido — e a tela de todo mundo fica vazia sem explicação.
   */
  const combinacaoMorta = form.visibility_mode === "own" && form.mode === "manual";

  const devolveSozinho = form.handoff_return_after_minutes !== null;

  /**
   * O destino do handoff em vigor (#3804 item 3). Lido do RASCUNHO: os campos
   * de destino e de fallback têm que refletir o que está na tela, não o que
   * estava salvo. `null` = desligado, e aí o bloco de escolha nem aparece.
   */
  const handoffComDestino = form.destino_do_handoff;

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        await apiClient.patch("/api/v1/settings/routing", form);
        setSalvo(form);
        toast.success(t("Distribuição de atendimento salva."));
      } catch (err) {
        toast.error(err instanceof Error ? t(err.message) : t("Não consegui salvar."));
      }
    });
  }

  return (
    <form onSubmit={salvar} className="flex max-w-3xl flex-col gap-6" data-testid="form-atendimento">
      <Card className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-semibold">{t("Quem recebe o cliente novo")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("Vale para conversa que chega sem dono.")}
          </p>
        </div>
        <div className="space-y-2">
          {ROUTING_MODES.map((m) => (
            <Escolha
              key={m}
              nome="modo"
              valor={m}
              atual={form.mode}
              titulo={t(MODO_COPY[m].titulo)}
              corpo={t(MODO_COPY[m].corpo)}
              disabled={isPending}
              onPick={(v) => setForm((f) => ({ ...f, mode: v as RoutingMode }))}
            />
          ))}
        </div>

        {form.mode !== "manual" ? (
          <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="max_retries">{t("Tentativas antes de desistir")}</Label>
              <Input
                id="max_retries"
                type="number"
                min={0}
                max={20}
                value={form.max_retries}
                disabled={isPending}
                onChange={(e) =>
                  setForm((f) => ({ ...f, max_retries: Number(e.target.value) }))
                }
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quando não há ninguém disponível, o sistema tenta de novo mais tarde. Ao estourar, a conversa fica na fila esperando alguém.",
                )}
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="backoff_seconds">
                {t("Espera entre tentativas (segundos)")}
              </Label>
              <Input
                id="backoff_seconds"
                type="number"
                min={1}
                max={3600}
                value={form.backoff_seconds}
                disabled={isPending}
                onChange={(e) =>
                  setForm((f) => ({ ...f, backoff_seconds: Number(e.target.value) }))
                }
              />
            </div>
          </div>
        ) : null}
      </Card>

      <Card className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-semibold">{t("O que cada atendente enxerga")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("Restringe apenas quem tem o papel")} <strong>{t("Atendente")}</strong>.{" "}
            {t("Gerente e administrador continuam vendo a operação inteira.")}
          </p>
        </div>
        <div className="space-y-2">
          {VISIBILITY_MODES.filter(
            (v) => v !== "own_and_sector" || setoresLigado || initial.visibility_mode === v,
          ).map((v) => (
            <Escolha
              key={v}
              nome="visibilidade"
              valor={v}
              atual={form.visibility_mode}
              titulo={t(VISIBILIDADE_COPY[v].titulo)}
              corpo={t(VISIBILIDADE_COPY[v].corpo)}
              disabled={isPending}
              onPick={(x) => setForm((f) => ({ ...f, visibility_mode: x as VisibilityMode }))}
            />
          ))}
        </div>

        {form.visibility_mode === "own" ? (
          <label
            className="flex cursor-pointer items-start gap-3 border-t pt-4"
            data-testid="esconder-contatos-de-outros-vendedores"
          >
            <input
              type="checkbox"
              checked={form.esconder_contatos_de_outros_vendedores}
              disabled={isPending}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  esconder_contatos_de_outros_vendedores: e.target.checked,
                }))
              }
              className="mt-1 h-4 w-4 shrink-0 accent-primary"
            />
            <span className="space-y-1">
              <span className="block text-sm font-medium">
                {t("Esconder também os contatos de outros vendedores")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t(
                  "Ligado, o Atendente vê na lista de Contatos só as fichas que ele criou, que estão na carteira dele ou que têm negócio ou conversa com ele como responsável. Contatos que ainda não têm dono continuam visíveis; Gerente, Administrador e quem é Somente leitura continuam vendo a empresa toda. Desligado, a lista de Contatos segue visível para toda a empresa.",
                )}
              </span>
            </span>
          </label>
        ) : null}

        {form.visibility_mode === "own_and_sector" ? (
          <p
            data-testid="aviso-modo-do-setor"
            className="rounded-md border border-border bg-muted/40 p-3 text-xs"
          >
            {t(
              "Este modo usa os setores de atendimento: quem não está em nenhum setor vê só as conversas e os negócios que são dele. No funil, o negócio acompanha o setor do responsável; negócios sem responsável continuam com a gestão.",
            )}
          </p>
        ) : null}

        {combinacaoMorta ? (
          <p
            data-testid="aviso-combinacao-morta"
            className="rounded-md border border-amber-500/40 bg-amber-50/60 p-3 text-xs dark:bg-amber-900/10"
          >
            {t("Com")} <strong>&ldquo;{t("só os seus")}&rdquo;</strong>{" "}
            {t(
              "e distribuição manual, ninguém enxerga a fila para pegar — e nenhum cliente é atendido. Ligue o rodízio para que alguém receba.",
            )}
          </p>
        ) : null}
      </Card>

      <Card className="space-y-4 p-4" data-testid="devolucao-ao-agente">
        <div>
          <h2 className="text-sm font-semibold">{t("Quando a pessoa some, a IA volta?")}</h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Quando alguém assume uma conversa, o agente de IA para de responder nela até ser devolvido. Se ninguém devolve, o cliente que escreve de novo fica sem resposta.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            data-testid="devolver-sozinho"
            checked={devolveSozinho}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, handoff_return_after_minutes: e.target.checked ? 60 : null }))
            }
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Devolver ao agente sozinho depois de um tempo sem resposta da equipe")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "O tempo conta a partir do último sinal de uma pessoa na conversa: assumir, responder pela tela ou pelo celular. Só devolve onde há agente publicado. Desligado, vale a regra de sempre: a IA só volta quando alguém clica em Devolver.",
              )}
            </span>
          </span>
        </label>
        {devolveSozinho ? (
          <div className="max-w-xs space-y-1 border-t pt-4">
            <Label htmlFor="handoff_return_after_minutes">{t("Minutos sem resposta da equipe")}</Label>
            <Input
              id="handoff_return_after_minutes"
              type="number"
              min={PRAZO_MIN_MINUTOS}
              // Teto LARGO (#3313), e só deste campo: o silêncio do celular logo
              // abaixo continua com o teto de 24 h.
              max={PRAZO_MAX_MINUTOS_DEVOLUCAO}
              value={form.handoff_return_after_minutes ?? 60}
              disabled={isPending}
              onChange={(e) =>
                setForm((f) => ({ ...f, handoff_return_after_minutes: Number(e.target.value) }))
              }
            />
            <p className="text-xs text-muted-foreground">
              {t(
                "De 5 minutos a 30 dias. Uma cotação com fornecedor leva dias — 5.000 minutos são três dias e meio. Sessenta minutos é a ordem de grandeza de um atendimento humano.",
              )}
            </p>
          </div>
        ) : null}
      </Card>

      <Card className="space-y-4 p-4" data-testid="silencio-apos-resposta-pelo-celular">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quando alguém responde pelo celular, a IA espera quanto tempo?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Quando alguém da equipe responde o cliente direto pelo celular, fora do sistema, o agente de IA fica calado naquela conversa por este tempo. Cada nova resposta pelo celular recomeça a contagem.",
            )}
          </p>
        </div>
        <div className="max-w-xs space-y-1">
          <Label htmlFor="manual_reply_silence_minutes">
            {t("Minutos de silêncio da IA depois de uma resposta pelo celular")}
          </Label>
          <Input
            id="manual_reply_silence_minutes"
            type="number"
            min={PRAZO_MIN_MINUTOS}
            max={PRAZO_MAX_MINUTOS}
            value={form.manual_reply_silence_minutes ?? PRAZO_PADRAO_DO_SILENCIO_MINUTOS}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, manual_reply_silence_minutes: Number(e.target.value) }))
            }
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "Entre 5 minutos e 24 horas. O padrão é 60. Quem atende o dia inteiro pelo celular costuma preferir um prazo curto, como 15, para a IA voltar a responder entre um atendimento e outro.",
            )}
          </p>
        </div>
      </Card>

      <Card className="space-y-4 p-4" data-testid="conversa-fica-com-quem-atendeu">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quando alguém responde, a conversa fica com essa pessoa?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligado, vale a regra de sempre: responder pela tela cala a IA por alguns minutos, e a conversa encerrada que recebe mensagem nova volta para a fila.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            data-testid="fica-com-quem-atendeu"
            checked={form.conversation_stays_with_attendant}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, conversation_stays_with_attendant: e.target.checked }))
            }
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">{t("A conversa fica com quem atendeu")}</span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Responder pelo Inbox numa conversa sem dono passa a assumi-la, e a IA fica calada até alguém devolver. Quando o cliente escreve numa conversa encerrada, ela volta direto para o último atendente, sem passar pela distribuição, se ele ainda faz parte da equipe.",
              )}
            </span>
          </span>
        </label>
      </Card>

      <Card className="space-y-4 p-4" data-testid="assumir-preenche-carteira">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quem assume a conversa vira o dono do cliente?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligado, assumir só define quem responde a conversa. A carteira do cliente continua sendo decisão de quem gerencia.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            data-testid="assumir-preenche-carteira-chave"
            checked={form.claim_fills_empty_carteira}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, claim_fills_empty_carteira: e.target.checked }))
            }
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Assumir a conversa dá a carteira ao cliente sem dono")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Quem assume a conversa de um cliente sem carteira passa a ser o dono dele, e as outras conversas abertas dele, sem responsável, vão junto. Quem já tem dono não muda. Depois disso, só gerente ou admin tira o cliente da carteira, e a dona da carteira recebe a tarefa quando o cliente fala com outra pessoa da equipe. Indicado para quem vende por carteira.",
              )}
            </span>
          </span>
        </label>
      </Card>

      <Card className="space-y-4 p-4" data-testid="distribuir-contato-fornecedor">
        <div>
          <h2 className="text-sm font-semibold">
            {t("A conversa de um fornecedor entra no rodízio?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Fornecedor é o contato marcado assim no cadastro: a promoção da operadora, o comunicado da companhia aérea, o recado do grupo comercial. Desligado, a conversa dele não recebe dono automático e fica na fila da Central, esperando alguém abrir.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            data-testid="distribuir-contato-fornecedor-chave"
            checked={form.distribuir_contato_fornecedor}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, distribuir_contato_fornecedor: e.target.checked }))
            }
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Distribuir conversas de fornecedor entre a equipe")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Ligado, o fornecedor entra no rodízio como qualquer cliente e ocupa carga e capacidade de quem recebe. O padrão é não distribuir: a conversa fica no Inbox, sem dono.",
              )}
            </span>
          </span>
        </label>
      </Card>

      <Card className="space-y-4 p-4" data-testid="destino-do-handoff">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quando a IA passa a conversa para uma pessoa, para quem ela vai?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligado, a conversa cai na fila da Central e alguém a assume — o de sempre. Ligado, ela vai direto para quem já é dono do assunto: o responsável do negócio e, se não houver, o dono da carteira do cliente.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            data-testid="destino-do-handoff-ligado"
            checked={handoffComDestino !== null}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({
                ...f,
                destino_do_handoff: e.target.checked
                  ? {
                      modo: "destino",
                      // A ordem é a da TENTATIVA: primeiro quem está com o
                      // negócio (no pós-venda, quem vendeu), depois quem cuida
                      // do cliente. A mesma ordem da ação de atribuir.
                      destinos: [...DESTINOS_DO_ATRIBUTO],
                      fallback: { modo: "rodizio" },
                    }
                  : null,
              }))
            }
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Entregar a quem é o responsável do negócio ou o dono da carteira")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "O pós-venda de quem vendeu: uma configuração só para a equipe toda, sem uma pessoa escolhida na regra.",
              )}
            </span>
          </span>
        </label>

        {handoffComDestino !== null ? (
          <div className="space-y-4 border-t pt-4">
            <div className="space-y-1">
              <Label>{t("Destinos, na ordem em que são tentados")}</Label>
              <ul className="space-y-1" data-testid="destinos-do-handoff">
                {DESTINOS_DO_ATRIBUTO.map((destino, i) => {
                  const ligado = handoffComDestino.destinos.includes(destino);
                  return (
                    <li
                      key={destino}
                      className="flex items-start justify-between gap-3 rounded-md border p-3"
                    >
                      <div className="space-y-0.5">
                        <Label htmlFor={`handoff-destino-${destino}`}>
                          {i + 1}.{" "}
                          {destino === "responsavel_do_negocio"
                            ? t("Responsável do negócio")
                            : t("Dono da carteira do contato")}
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          {destino === "responsavel_do_negocio"
                            ? t("Quem está com o negócio hoje — no pós-venda, quem vendeu.")
                            : t("Quem cuida do cliente, mesmo quando o negócio está com outra pessoa.")}
                        </p>
                      </div>
                      <input
                        id={`handoff-destino-${destino}`}
                        type="checkbox"
                        data-testid={`handoff-destino-${destino}`}
                        checked={ligado}
                        // Pelo menos um destino: desligar o último deixaria a
                        // configuração sem o que tentar, e o schema recusa.
                        disabled={isPending || (ligado && handoffComDestino.destinos.length === 1)}
                        onChange={() => {
                          const proximos = ligado
                            ? handoffComDestino.destinos.filter((d) => d !== destino)
                            : [...handoffComDestino.destinos, destino];
                          setForm((f) => ({
                            ...f,
                            destino_do_handoff: {
                              ...handoffComDestino,
                              destinos: DESTINOS_DO_ATRIBUTO.filter((d) => proximos.includes(d)),
                            },
                          }));
                        }}
                        className="mt-1 h-4 w-4 shrink-0 accent-primary"
                      />
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quem não puder receber (saiu da equipe ou é só leitor) é pulado, e a entrega segue para o próximo. A Atividade mostra qual destino decidiu.",
                )}
              </p>
            </div>
            <div className="max-w-sm space-y-1">
              <Label htmlFor="handoff-fallback">{t("Se nenhum destino servir")}</Label>
              <select
                id="handoff-fallback"
                value={handoffComDestino.fallback === null ? "fila" : handoffComDestino.fallback.modo}
                disabled={isPending}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    destino_do_handoff: {
                      ...handoffComDestino,
                      fallback: e.target.value === "rodizio" ? { modo: "rodizio" } : null,
                    },
                  }))
                }
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="rodizio">{t("Mandar para o rodízio de atendentes")}</option>
                <option value="fila">{t("Deixar na fila da Central")}</option>
              </select>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Sem nenhum dos dois, ninguém recebe e a conversa fica na fila. Nada vai para uma pessoa escolhida no escuro.",
                )}
              </p>
            </div>
          </div>
        ) : null}
      </Card>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending || !sujo}>
          {isPending ? t("Salvando…") : t("Salvar")}
        </Button>
        {sujo ? (
          <span className="text-xs text-muted-foreground">
            {t("Há mudanças não salvas.")}
          </span>
        ) : null}
      </div>
    </form>
  );
}
