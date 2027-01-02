"use client";
/**
 * Conexões › Grupos: quais grupos deste número aparecem na inbox. A rota
 * `GET/PUT /api/v1/channel-sessions/[id]/groups` já exige gerente+
 * (`requireRole("manager", ...)`); esta tela só monta atrás desse mesmo botão,
 * que `ConnectionsClient` só mostra dentro de `/app/connections` — página que
 * já barra quem é menos que admin (`app/app/connections/page.tsx`). Não há
 * segunda leitura de papel aqui: seria uma fonte paralela do mesmo dado.
 *
 * Duas chaves por grupo, e por isso o texto do cabeçalho diz as duas: a de
 * CIMA é quem entra na inbox (e mexe no filtro do WhatsApp — por isso a
 * confirmação de volume), a de BAIXO é só a IA passar a responder (#2729), e
 * ela só existe em grupo já LIGADO — em grupo fora da fila não há mensagem
 * nenhuma para a IA responder.
 *
 * Um número pode estar em 100+ grupos: a lista SEMPRE rola dentro do próprio
 * container (`overflow-y-auto` + `min-h-0 flex-1`), nunca a folha inteira —
 * cabeçalho, busca, contador e ações continuam visíveis. Sem isso, grupo além
 * da dobra do viewport era inalcançável.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";

interface Grupo {
  chatId: string;
  subject: string | null;
  enabled: boolean;
  enabledAt: string | null;
  presente: boolean;
  /**
   * #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo".
   * Opcional de propósito: um servidor que ainda não atualizou não manda a
   * coluna, e "ausente" é a mesma coisa que desligada (a régua do servidor é
   * `=== true`, falha fechada).
   */
  iaResponde?: boolean;
}

/**
 * #5849 — o que vem em `meta`: a chave por NÚMERO e a causa do vazio (#5365).
 * `ligar_grupos_novos` ausente (servidor que ainda não atualizou) é o mesmo
 * que desligada — falha fechada, como a chave da IA.
 */
interface MetaDaLista {
  ligar_grupos_novos?: boolean;
  /**
   * #6346 (decisão B) — o interruptor por NÚMERO "Permitir controle de entrada
   * por API". Ausente (servidor que ainda não atualizou) é o mesmo que
   * desligado: falha fechada, como as outras chaves da tela.
   */
  controle_de_entrada_por_api?: boolean;
  causa?: CausaDoVazio;
}

/**
 * #5365 — por que a lista pode vir vazia sem que o número esteja fora de grupo
 * nenhum. Vem do SERVIDOR (`meta.causa`), que leu o filtro da sessão no canal;
 * a tela não deduz causa nem inventa lista. Ausente = causa não medida.
 */
interface CausaDoVazio {
  codigo: "ignore_groups_ligado";
  mensagem: string;
  passos: string[];
  doc: string;
}

const AVISO_DE_VOLUME =
  "A partir de agora, o WhatsApp deste número passa a enviar mensagens de todos os grupos para o sistema. Só os grupos ligados aparecem no chat; os outros são descartados.";

const AVISO_DE_DESLIGAR_TODOS =
  "Todos os grupos ligados deste número vão parar de aparecer no chat, e o número vai parar de receber mensagens de grupo.";

const AVISO_DE_FAMILIA_AO_LIGAR_TODOS =
  "Grupos pessoais e de família desta lista também vão aparecer no chat. Use a busca para selecionar só os grupos de cliente antes de confirmar.";

/**
 * O PUT sequencial de "Desligar todos"/"Ligar todos" — mesmo loop para os
 * dois, extraído para não duplicar a regra: NUNCA em paralelo (o servidor
 * decide o filtro de grupo do WhatsApp contando linhas `enabled`, e duas
 * escritas concorrentes brigariam por essa contagem), para no primeiro erro.
 * Quem chama decide o `enabled` de destino e observa o progresso.
 */
async function executarPutEmLote(
  channelId: string,
  alvos: Grupo[],
  enabled: boolean,
  onProgresso: (atual: number, total: number) => void,
): Promise<{ concluidos: number; falhou: Grupo | null }> {
  let concluidos = 0;
  for (const g of alvos) {
    onProgresso(concluidos + 1, alvos.length);
    const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ group_chat_id: g.chatId, subject: g.subject, enabled }),
    });
    if (!res.ok) return { concluidos, falhou: g };
    concluidos++;
  }
  return { concluidos, falhou: null };
}

/** Busca insensível a maiúscula/minúscula e a acento: "grupo sao" acha "Grupo São". */
function normalizarBusca(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function GruposSheet({
  channelId,
  onClose,
}: {
  channelId: string;
  onClose: () => void;
}) {
  const t = useT();
  const [grupos, setGrupos] = useState<Grupo[] | null>(null);
  const [causa, setCausa] = useState<CausaDoVazio | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, setPendente] = useState<Grupo | null>(null);
  const [salvando, setSalvando] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [confirmarDesligarTodos, setConfirmarDesligarTodos] = useState(false);
  const [confirmarLigarTodos, setConfirmarLigarTodos] = useState<{
    alvos: Grupo[];
    mostrarAvisoDeVolume: boolean;
  } | null>(null);
  const [progresso, setProgresso] = useState<{
    atual: number;
    total: number;
    acao: "ligar" | "desligar";
  } | null>(null);
  // #5365 — a ação "Liberar a leitura de grupos" e a confirmação de volume dela.
  const [confirmarLiberar, setConfirmarLiberar] = useState(false);
  const [liberando, setLiberando] = useState(false);
  // #5849 — a chave por NÚMERO "Ligar grupos novos automaticamente".
  const [ligarNovos, setLigarNovos] = useState(false);
  const [salvandoLigarNovos, setSalvandoLigarNovos] = useState(false);
  const [confirmarLigarNovos, setConfirmarLigarNovos] = useState(false);
  // #6346 (decisão B) — a chave por NÚMERO "Permitir controle de entrada por API".
  const [controlePorApi, setControlePorApi] = useState(false);
  const [salvandoControlePorApi, setSalvandoControlePorApi] = useState(false);

  const carregar = useCallback(async () => {
    setErro(null);
    const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`);
    const j = (await res.json().catch(() => null)) as
      | { data?: Grupo[]; meta?: MetaDaLista }
      | null;
    if (!res.ok || !j?.data) {
      setErro(
        res.status === 502
          ? t("O WhatsApp deste número não respondeu. Confira se ele está conectado e tente de novo.")
          : t("Não consegui ler os grupos deste número."),
      );
      return;
    }
    setGrupos(j.data);
    setCausa(j.meta?.causa ?? null);
    setLigarNovos(j.meta?.ligar_grupos_novos === true);
    setControlePorApi(j.meta?.controle_de_entrada_por_api === true);
  }, [channelId, t]);


  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function gravar(g: Grupo, enabled: boolean) {
    setSalvando(g.chatId);
    setErro(null);
    const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ group_chat_id: g.chatId, subject: g.subject, enabled }),
    });
    setSalvando(null);
    if (!res.ok) {
      setErro(
        res.status === 502
          ? t("O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.")
          : t("Não foi possível salvar."),
      );
      return;
    }
    setGrupos((atual) => atual?.map((x) => (x.chatId === g.chatId ? { ...x, enabled } : x)) ?? null);
  }

  function alternar(g: Grupo, enabled: boolean) {
    const nenhumLigado = !(grupos ?? []).some((x) => x.enabled);
    if (enabled && nenhumLigado) {
      setPendente(g);
      return;
    }
    void gravar(g, enabled);
  }

  /**
   * #5365 — "Liberar a leitura de grupos": a ação da própria aba.
   *
   * Antes o passo a passo mandava editar o filtro no painel do canal e
   * reiniciar a sessão POR FORA — e pelo CRM isso desfazia o conserto, porque a
   * (re)conexão ressincroniza o filtro a partir dos grupos ligados. Aqui o
   * servidor abre o filtro, registra a decisão no CRM e a (re)conexão passa a
   * respeitá-la; a tela só recarrega a lista depois.
   *
   * A mensagem de falha é ARMADA e aplicada DEPOIS do `carregar()` do `finally`
   * (que limpa `erro` no início), como em `desligarTodos`.
   */
  async function liberarLeitura() {
    setConfirmarLiberar(false);
    setLiberando(true);
    setErro(null);
    let mensagemDeFalha: string | null = null;
    try {
      const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ liberar_leitura: true }),
      });
      if (!res.ok) {
        mensagemDeFalha =
          res.status === 502
            ? t("O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.")
            : t("Não foi possível liberar a leitura de grupos.");
      } else {
        const j = (await res.json().catch(() => null)) as
          | { data?: { registrada_no_crm?: boolean } }
          | null;
        // Liberou agora, mas não ficou gravado no CRM: a próxima conexão pode
        // fechar o filtro de novo, e quem precisa saber disso é o operador.
        if (j?.data?.registrada_no_crm === false) {
          mensagemDeFalha = t(
            "A leitura foi liberada agora, mas não consegui registrar isso no CRM: a próxima conexão pode voltar a bloquear os grupos.",
          );
        }
      }
    } finally {
      setLiberando(false);
      await carregar();
      if (mensagemDeFalha) setErro(mensagemDeFalha);
    }
  }

  /**
   * #2729 — a segunda chave, a da IA. Mesmo PUT da rota de grupos, mas o body
   * traz `ia_responde` e NUNCA `enabled`: esta chave é preferência local, não
   * mexe no filtro do WhatsApp (nenhuma confirmação de volume, nenhuma ida ao
   * transporte). Recusa da rota (409 `grupo_desligado`, o grupo saiu da fila
   * entre o GET e o clique) mantém a chave como estava e mostra o erro — o
   * estado novo só entra no local depois do servidor confirmar.
   */
  async function alternarIa(g: Grupo, iaResponde: boolean) {
    setSalvando(g.chatId);
    setErro(null);
    const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ group_chat_id: g.chatId, subject: g.subject, ia_responde: iaResponde }),
    });
    setSalvando(null);
    if (!res.ok) {
      setErro(
        res.status === 502
          ? t("O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.")
          : t("Não foi possível salvar."),
      );
      return;
    }
    setGrupos((atual) => atual?.map((x) => (x.chatId === g.chatId ? { ...x, iaResponde } : x)) ?? null);
  }

  /**
   * #5849 — a chave por NÚMERO. Mesma rota da tela, corpo próprio (sem
   * `group_chat_id`): é decisão da CONEXÃO, e o servidor abre o filtro do
   * WhatsApp quando ela liga. Por isso o aviso de volume aparece ao ligar
   * quando nenhum grupo está ligado ainda — o efeito no número é o mesmo de
   * ligar o primeiro grupo.
   *
   * O estado local só muda depois de o servidor confirmar; a falha de
   * GRAVAÇÃO no CRM (`registrado: false`) também não vira "ligado" na tela:
   * a chave não está valendo, e dizer que está seria mentira.
   */
  async function gravarLigarNovos(valor: boolean) {
    setConfirmarLigarNovos(false);
    setSalvandoLigarNovos(true);
    setErro(null);
    try {
      const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ligar_grupos_novos: valor }),
      });
      if (!res.ok) {
        setErro(
          res.status === 502
            ? t("O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.")
            : t("Não foi possível salvar."),
        );
        return;
      }
      const j = (await res.json().catch(() => null)) as { data?: { registrado?: boolean } } | null;
      if (j?.data?.registrado === false) {
        setErro(
          t(
            "A chave não ficou gravada no CRM: os grupos novos voltam a entrar desligados na próxima leitura. Tente de novo.",
          ),
        );
        return;
      }
      setLigarNovos(valor);
    } finally {
      setSalvandoLigarNovos(false);
    }
  }

  function alternarLigarNovos(valor: boolean) {
    if (valor && ligados === 0) {
      // Com zero grupos ligados, ligar a chave abre o filtro do número: o
      // mesmo aviso de volume de ligar o primeiro grupo.
      setConfirmarLigarNovos(true);
      return;
    }
    void gravarLigarNovos(valor);
  }

  /**
   * #6346 (decisão B) — o interruptor por NÚMERO "Permitir controle de entrada
   * por API". Mesma rota da tela, corpo próprio (sem `group_chat_id`): é
   * decisão da CONEXÃO e não muda grupo nenhum. O estado local só muda depois
   * de o servidor confirmar; falha de GRAVAÇÃO no CRM (`registrado: false`)
   * também não vira "ligado" na tela — a chave não está valendo, e dizer que
   * está seria mentira.
   */
  async function gravarControlePorApi(valor: boolean) {
    setSalvandoControlePorApi(true);
    setErro(null);
    try {
      const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ controle_de_entrada_por_api: valor }),
      });
      if (!res.ok) {
        setErro(
          res.status === 502
            ? t("O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.")
            : t("Não foi possível salvar."),
        );
        return;
      }
      const j = (await res.json().catch(() => null)) as { data?: { registrado?: boolean } } | null;
      if (j?.data?.registrado === false) {
        setErro(
          t(
            "A chave não ficou gravada no CRM: o controle de entrada por API segue como estava. Tente de novo.",
          ),
        );
        return;
      }
      setControlePorApi(valor);
    } finally {
      setSalvandoControlePorApi(false);
    }
  }

  /**
   * Desliga todos os grupos ligados. Sempre recarrega a lista do GET no fim,
   * sucesso ou não — a mensagem de falha (se houver) é só ARMADA antes do
   * reload e aplicada DEPOIS, senão o `carregar()` do `finally` (que limpa
   * `erro` no início) a apagaria antes de qualquer um vê-la.
   */
  async function desligarTodos() {
    const alvos = (grupos ?? []).filter((g) => g.enabled);
    setConfirmarDesligarTodos(false);
    setErro(null);
    setProgresso({ atual: 0, total: alvos.length, acao: "desligar" });
    let mensagemDeFalha: string | null = null;
    try {
      const { concluidos, falhou } = await executarPutEmLote(channelId, alvos, false, (atual, total) =>
        setProgresso({ atual, total, acao: "desligar" }),
      );
      if (falhou) {
        const rotulo = falhou.subject ?? t("Grupo sem nome");
        mensagemDeFalha = `${t("Não foi possível desligar todos os grupos.")} ${t("Falhou em")} "${rotulo}" ${t("depois de desligar")} ${concluidos}.`;
      }
    } finally {
      setProgresso(null);
      await carregar();
      if (mensagemDeFalha) setErro(mensagemDeFalha);
    }
  }

  /**
   * Liga todos os grupos VISÍVEIS (respeitando a busca) que ainda estão
   * desligados — nunca os já ligados nem os que a busca escondeu. Mesma
   * regra de `desligarTodos`: sequencial, para no primeiro erro, sempre
   * recarrega no fim. O aviso de volume (quando nenhum grupo estava ligado
   * ainda) já foi mostrado na confirmação; não repete durante o loop.
   */
  async function ligarTodos(alvos: Grupo[]) {
    setConfirmarLigarTodos(null);
    setErro(null);
    setProgresso({ atual: 0, total: alvos.length, acao: "ligar" });
    let mensagemDeFalha: string | null = null;
    try {
      const { concluidos, falhou } = await executarPutEmLote(channelId, alvos, true, (atual, total) =>
        setProgresso({ atual, total, acao: "ligar" }),
      );
      if (falhou) {
        const rotulo = falhou.subject ?? t("Grupo sem nome");
        mensagemDeFalha = `${t("Não foi possível ligar todos os grupos.")} ${t("Falhou em")} "${rotulo}" ${t("depois de ligar")} ${concluidos}.`;
      }
    } finally {
      setProgresso(null);
      await carregar();
      if (mensagemDeFalha) setErro(mensagemDeFalha);
    }
  }

  const ligados = (grupos ?? []).filter((g) => g.enabled).length;
  const total = grupos?.length ?? 0;

  const filtrados = useMemo(() => {
    const alvo = normalizarBusca(busca);
    return (grupos ?? []).filter((g) =>
      normalizarBusca(g.subject ?? t("Grupo sem nome")).includes(alvo),
    );
  }, [grupos, busca, t]);

  // "Ligar todos" age sempre sobre os VISÍVEIS (respeitando a busca) que
  // ainda estão desligados — nunca sobre um já ligado nem sobre um que a
  // busca escondeu.
  const alvosParaLigar = useMemo(() => filtrados.filter((g) => !g.enabled), [filtrados]);

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex h-full w-full flex-col gap-0 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("Grupos")}</SheetTitle>
          <SheetDescription>
            {t(
              "Grupos ligados aparecem no chat para os atendentes responderem. A IA só responde em grupo quando você liberar a chave de cada grupo.",
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-col gap-2 pb-2 pt-3">
          {/* #5849 — a chave por NÚMERO, acima das chaves de cada grupo: ela
              decide o que acontece com grupo que ainda nem está na lista. */}
          <div className="rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">{t("Ligar grupos novos automaticamente")}</span>
              <Switch
                aria-label={t("Ligar grupos novos automaticamente")}
                checked={ligarNovos}
                disabled={salvandoLigarNovos || progresso !== null}
                onCheckedChange={(v) => alternarLigarNovos(v)}
              />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Ligada, todo grupo novo deste número entra já ligado no chat e o que o WhatsApp já guardou da conversa é trazido junto. A IA continua calada até você ligar a chave dela em cada grupo. Desligada, todo grupo novo nasce fora do chat, como hoje.",
              )}
            </p>
            {confirmarLigarNovos && (
              <div role="alertdialog" className="mt-2 rounded-md border p-3 text-sm">
                <p>{t(AVISO_DE_VOLUME)}</p>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" onClick={() => void gravarLigarNovos(true)}>
                    {t("Ligar mesmo assim")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirmarLigarNovos(false)}>
                    {t("Cancelar")}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* #6346 (decisão B) — a chave por NÚMERO "Permitir controle de entrada
              por API", ao lado da chave de grupos novos e acima das chaves de
              cada grupo: ela decide se as rotas por token `dsk_…` deste número
              respondem. Desligada é o padrão e o estado de quem nunca tocou nela;
              a chave de API não a liga sozinha. */}
          <div className="rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">{t("Permitir controle de entrada por API")}</span>
              <Switch
                aria-label={t("Permitir controle de entrada por API")}
                checked={controlePorApi}
                disabled={salvandoControlePorApi || progresso !== null}
                onCheckedChange={(v) => void gravarControlePorApi(v)}
              />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Ligada, as rotas de API com chave podem ler pedidos pendentes, aprovar, recusar, remover participante e ligar a aprovação de entrada deste número. A chave de API não liga esta opção: só um gerente a liga aqui. Desligada, essas rotas respondem que o controle de entrada por API está desligado.",
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="outline" size="sm" onClick={() => void carregar()}>
              {t("Atualizar lista")}
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              {alvosParaLigar.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={progresso !== null}
                  onClick={() =>
                    setConfirmarLigarTodos({ alvos: alvosParaLigar, mostrarAvisoDeVolume: ligados === 0 })
                  }
                >
                  {busca === "" ? (
                    t("Ligar todos")
                  ) : (
                    <>
                      {t("Ligar os")} {alvosParaLigar.length} {t("do filtro")}
                    </>
                  )}
                </Button>
              )}
              {ligados >= 1 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={progresso !== null}
                  onClick={() => setConfirmarDesligarTodos(true)}
                >
                  {t("Desligar todos")}
                </Button>
              )}
            </div>
          </div>

          {grupos && (
            <p className="text-sm text-muted-foreground">
              {ligados} {t("de")} {total} {t("ligados")}
            </p>
          )}

          {progresso && (
            <p className="text-xs text-muted-foreground" role="status">
              {progresso.acao === "ligar" ? t("Ligando") : t("Desligando")} {progresso.atual}{" "}
              {t("de")} {progresso.total}
            </p>
          )}

          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}

          {pendente && (
            <div role="alertdialog" className="rounded-md border p-3 text-sm">
              <p>{t(AVISO_DE_VOLUME)}</p>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    const g = pendente;
                    setPendente(null);
                    void gravar(g, true);
                  }}
                >
                  {t("Ligar mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setPendente(null)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}

          {confirmarDesligarTodos && (
            <div role="alertdialog" className="rounded-md border p-3 text-sm">
              <p>{t(AVISO_DE_DESLIGAR_TODOS)}</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => void desligarTodos()}>
                  {t("Desligar todos mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirmarDesligarTodos(false)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}

          {confirmarLigarTodos && (
            <div role="alertdialog" className="rounded-md border p-3 text-sm">
              <p>
                {confirmarLigarTodos.alvos.length} {t("grupos vão ligar e aparecer no chat.")}
              </p>
              <p>{t(AVISO_DE_FAMILIA_AO_LIGAR_TODOS)}</p>
              {confirmarLigarTodos.mostrarAvisoDeVolume && <p>{t(AVISO_DE_VOLUME)}</p>}
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => void ligarTodos(confirmarLigarTodos.alvos)}>
                  {t("Ligar todos mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirmarLigarTodos(null)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}

          {grupos && grupos.length > 0 && (
            <Input
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder={t("Buscar grupo")}
              aria-label={t("Buscar grupo")}
            />
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <ul className="space-y-2">
            {filtrados.map((g) => (
              <li key={g.chatId} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-sm">{g.subject ?? t("Grupo sem nome")}</span>
                    {!g.presente && (
                      <p className="text-xs text-muted-foreground">
                        {t("O número saiu deste grupo. Desligue a chave se não precisar mais dela.")}
                      </p>
                    )}
                  </div>
                  <Switch
                    aria-label={g.subject ?? t("Grupo sem nome")}
                    checked={g.enabled}
                    disabled={salvando === g.chatId || progresso !== null}
                    onCheckedChange={(v) => alternar(g, v)}
                  />
                </div>
                {/* #2729 — a segunda chave, a da IA, só em grupo LIGADO: fora
                    da fila não há mensagem nossa na inbox, logo não há nada
                    para a IA responder — uma chave que não liga nada seria
                    mentira na tela (e o servidor recusa com 409
                    `grupo_desligado`). O texto fica ao lado para as duas
                    chaves da linha não parecerem uma só. */}
                {g.enabled && (
                  <div className="flex items-center gap-2 pl-1">
                    <Switch
                      aria-label={t("Permitir que a IA responda neste grupo")}
                      checked={g.iaResponde === true}
                      disabled={salvando === g.chatId || progresso !== null}
                      onCheckedChange={(v) => void alternarIa(g, v)}
                    />
                    <span className="text-xs text-muted-foreground">
                      {t("Permitir que a IA responda neste grupo")}
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {grupos !== null && filtrados.length === 0 && causa === null && (
            <p className="text-sm text-muted-foreground">{t("Nenhum grupo encontrado")}</p>
          )}
          {/* #5365 — o vazio com causa declarada diz QUAL é a causa e o
              conserto; "Nenhum grupo encontrado" sozinho lia como "o número
              não está em grupo nenhum", que é justamente o que não se mediu. */}
          {grupos !== null && grupos.length === 0 && causa !== null && (
            <div
              role="status"
              className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
            >
              <p>{t(causa.mensagem)}</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
                {causa.passos.map((passo) => (
                  // O passo vem do SERVIDOR: é dado, não chave de dicionário —
                  // passar por `t()` trocaria o texto que o canal/CRM descreveu.
                  <li key={passo}>{passo}</li>
                ))}
              </ol>
              {causa.doc !== "" &&
                (URL.canParse(causa.doc) ? (
                  <a
                    className="mt-2 inline-block text-xs underline"
                    href={causa.doc}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t("Como consertar (passo a passo)")}
                  </a>
                ) : (
                  // Caminho do repositório: link relativo apontaria para a rota
                  // da própria tela, então o caminho aparece como texto.
                  <p className="mt-2 text-xs underline">
                    {t("Como consertar (passo a passo)")}: <code>{causa.doc}</code>
                  </p>
                ))}
              {/* #5365 — o conserto agora é da própria aba: abre o filtro desta
                  conexão e REGISTRA a decisão no CRM, para a (re)conexão não a
                  desfazer. O aviso de volume é o mesmo de ligar o primeiro
                  grupo, porque o efeito no número é o mesmo. */}
              <div className="mt-3 border-t pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={liberando}
                  onClick={() => setConfirmarLiberar(true)}
                >
                  {t("Liberar a leitura de grupos")}
                </Button>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(
                    "A liberação fica registrada nesta conexão: reconectar o número não fecha o filtro de novo. Desligar o último grupo ligado desfaz a liberação.",
                  )}
                </p>
              </div>
            </div>
          )}
          {confirmarLiberar && (
            <div role="alertdialog" className="rounded-md border p-3 text-sm">
              <p>{t(AVISO_DE_VOLUME)}</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" disabled={liberando} onClick={() => void liberarLeitura()}>
                  {t("Liberar mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirmarLiberar(false)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
