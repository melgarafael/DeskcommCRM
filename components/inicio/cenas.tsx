import type { CSSProperties, ReactNode } from "react";

import { corDaTrilha, fundoDaTrilha } from "@/components/agenda/paleta";
import { Palco } from "@/components/inicio/Palco";
import { Badge } from "@/components/ui/badge";
import { CANAIS_NA_PALETA, marcaDoCanal, type CanalConhecido } from "@/lib/channels/marca-do-canal";
import type { Idioma } from "@/lib/i18n/idiomas";
import { formatCents } from "@/lib/money";
import {
  CalendarBlank,
  Checks,
  ClockCountdown,
  FileText,
  Inbox,
  Kanban,
  ListChecks,
  PaperPlaneTilt,
  Plus,
  Robot,
  Smiley,
  Users,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * As cenas da página inicial pública: as TELAS DO PRODUTO redesenhadas com as
 * mesmas classes dos componentes delas, e não capturas de tela.
 *
 * Uma imagem serve todas as marcas e todos os idiomas. Captura (ou vídeo) traria
 * a cor de uma marca só, um idioma só e um tema só. Aqui o texto passa por `t()`,
 * a cor é a da marca, e o tema escuro, a fonte, os cantos e o tema de extensão da
 * instalação vêm de graça.
 *
 * Os componentes reais não entram direto: dependem de sessão, de consultas e de
 * arraste, e carregariam esse JavaScript para quem só veio conhecer o produto.
 * Cada cena diz de qual componente ela é o retrato; mudou lá, mude aqui.
 *
 * Todas contam a MESMA história: a de Ana, cliente inventada, do primeiro oi à
 * venda. A página avisa que Ana é um exemplo; a cena com números repete o aviso.
 */
type T = (texto: string) => string;
type PropsDaCena = { t: T; idioma: Idioma; rotulo: string };

const CLIENTE = "Ana";
const ATENDENTE = "Sofia";

function Quadro({
  rotulo,
  legenda,
  className,
  children,
}: {
  rotulo: string;
  /** Aviso escrito embaixo, para a cena que mostra números. */
  legenda?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <figure aria-label={rotulo} className="min-w-0">
      <Palco
        className={cn(
          "overflow-hidden rounded-xl border border-border bg-background shadow-lg",
          className,
        )}
      >
        {children}
      </Palco>
      {legenda ? <figcaption className="mt-3 text-sm text-text-muted">{legenda}</figcaption> : null}
    </figure>
  );
}

function IconeDoCanal({
  canal,
  size = 16,
  className,
}: {
  canal: CanalConhecido;
  size?: number;
  className?: string;
}) {
  const { Icone, rotulo, cor } = marcaDoCanal(canal);
  if (!Icone) return null;
  return (
    <Icone
      size={size}
      weight="fill"
      role="img"
      aria-label={rotulo}
      className={cn("shrink-0", className)}
      style={{ color: cor }}
    />
  );
}

/** Retrato de `components/inbox/MessageBubble.tsx`. */
function Bolha({
  autor,
  hora,
  deIA = false,
  daEmpresa = false,
  className,
  ordem,
  children,
}: {
  autor?: string;
  hora: string;
  deIA?: boolean;
  daEmpresa?: boolean;
  className?: string;
  ordem?: number;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("flex min-w-0 py-1", daEmpresa ? "justify-end" : "justify-start", className)}
      style={ordem !== undefined ? ({ "--ordem": ordem } as CSSProperties) : undefined}
    >
      <div
        className={cn(
          "max-w-[80%] min-w-0 rounded-2xl px-3 py-2 text-sm shadow-sm",
          daEmpresa
            ? "rounded-br-sm bg-primary text-primary-foreground"
            : "rounded-bl-sm bg-muted text-foreground",
        )}
      >
        {autor ? (
          <p className="mb-0.5 flex items-center gap-1 text-xs font-semibold opacity-80">
            {deIA ? <Robot size={10} weight="duotone" aria-hidden /> : null}
            {autor}
          </p>
        ) : null}
        <p className="leading-snug wrap-anywhere">{children}</p>
        <p
          className={cn(
            "mt-1 flex items-center justify-end gap-1 text-xs tabular-nums",
            daEmpresa ? "text-primary-foreground" : "text-muted-foreground",
          )}
        >
          {hora}
          {daEmpresa ? <Checks size={12} weight="bold" aria-hidden /> : null}
        </p>
      </div>
    </div>
  );
}

/** Retrato de `components/kanban/OwnerBadge.tsx`: disco cheio = pessoa, anel = IA. */
function Dono({ nome, deIA = false }: { nome: string; deIA?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
          deIA
            ? "border border-accent bg-surface text-accent ring-1 ring-accent/40 ring-inset"
            : "bg-accent text-accent-foreground",
        )}
      >
        {nome.charAt(0)}
      </span>
      <span className="truncate text-xs text-text-muted">{nome}</span>
    </span>
  );
}

/** Retrato de `components/inbox/ConversationListItem.tsx`. */
function LinhaDaLista({
  nome,
  hora,
  texto,
  canal,
  atendente,
  aberta = false,
  passagem = false,
  naoLidas = 0,
}: {
  nome: string;
  hora: string;
  texto: string;
  canal: CanalConhecido;
  /** Quem está com a conversa; ausente = o automático. */
  atendente?: string;
  aberta?: boolean;
  /** A linha que muda de mãos na cena da equipe. */
  passagem?: boolean;
  naoLidas?: number;
}) {
  return (
    <li
      className={cn(
        "relative flex items-start gap-3 border-b border-border/70 px-3 py-2",
        aberta && "bg-accent-soft",
      )}
    >
      {aberta ? <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" /> : null}
      <span className="relative shrink-0">
        <span
          aria-hidden
          className="flex size-10 items-center justify-center rounded-full bg-surface-elevated text-xs font-medium text-text-muted"
        >
          {nome.slice(0, 2).toUpperCase()}
        </span>
        <span
          aria-hidden
          className={cn(
            "absolute -bottom-0.5 -left-0.5 size-3 rounded-full border-2 border-background",
            atendente ? "bg-blue-500" : "bg-purple-500",
          )}
        />
        {passagem ? (
          <span
            aria-hidden
            className="inicio-sai absolute -bottom-0.5 -left-0.5 size-3 rounded-full border-2 border-background bg-purple-500 opacity-0"
          />
        ) : null}
        <IconeDoCanal
          canal={canal}
          className="absolute -right-1 -bottom-1 size-5 rounded-full bg-background ring-2 ring-background"
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-semibold text-text">{nome}</span>
          <span className="shrink-0 text-xs text-text-muted tabular-nums">{hora}</span>
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-2">
          <span
            className={cn(
              "min-w-0 truncate text-[13px]",
              aberta || naoLidas ? "text-text" : "text-text-muted",
            )}
          >
            {atendente ? null : (
              <Robot size={12} weight="duotone" className="mr-1 inline align-[-2px]" aria-hidden />
            )}
            {texto}
          </span>
          {naoLidas ? (
            <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-foreground tabular-nums">
              {naoLidas}
            </span>
          ) : null}
        </span>
        {atendente ? (
          <span className={cn("mt-1.5 flex", passagem && "inicio-chega")}>
            <Dono nome={atendente} />
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** Retrato das abas da caixa de entrada (`components/inbox/InboxFilters.tsx`). */
function Abas({ t, ativa }: { t: T; ativa: string }) {
  return (
    <div className="flex gap-4 overflow-hidden border-b border-border px-3 pt-2 text-xs whitespace-nowrap">
      {[t("Todas"), t("Minhas"), t("Fila"), t("Automático")].map((aba) => (
        <span
          key={aba}
          className={cn(
            "border-b-2 pb-2",
            aba === ativa
              ? "border-accent font-medium text-text"
              : "border-transparent text-text-muted",
          )}
        >
          {aba}
        </span>
      ))}
    </div>
  );
}

/** A caixa de entrada inteira, como quem atende vê. */
export function CenaDoAtendimento({ t, marca }: { t: T; marca: ReactNode }) {
  const menu = [
    {
      grupo: t("Atendimento"),
      itens: [
        { nome: t("Inbox"), Icone: Inbox, ativo: true },
        { nome: t("Radar"), Icone: ClockCountdown },
        { nome: t("Agenda"), Icone: CalendarBlank },
        { nome: t("Respostas rápidas"), Icone: FileText },
      ],
    },
    {
      grupo: t("CRM"),
      itens: [
        { nome: t("Funis"), Icone: Kanban },
        { nome: t("Contatos"), Icone: Users },
        { nome: t("Tarefas"), Icone: ListChecks },
      ],
    },
    { grupo: t("Agente de IA"), itens: [{ nome: t("Agentes"), Icone: Robot }] },
  ];
  return (
    <figure aria-label={t("Exemplo de conversa")}>
      <div className="grid overflow-hidden rounded-xl border border-border bg-background text-text shadow-xl md:grid-cols-[17rem_minmax(0,1fr)] lg:grid-cols-[13rem_18rem_minmax(0,1fr)]">
        {/* Retrato de `components/shell/Sidebar.tsx`. */}
        <div aria-hidden className="hidden border-r border-border bg-surface lg:block">
          <div className="flex h-14 items-center overflow-hidden border-b border-border px-4 text-sm">
            {marca}
          </div>
          <div className="space-y-2 px-2 py-2">
            {menu.map(({ grupo, itens }) => (
              <div key={grupo} className="space-y-1">
                <p className="px-3 py-1 text-xs font-medium text-muted-foreground">{grupo}</p>
                {itens.map(({ nome, Icone, ativo }) => (
                  <p
                    key={nome}
                    className={cn(
                      "flex items-center gap-3 rounded-md px-3 py-1 text-sm",
                      ativo ? "bg-accent text-accent-foreground" : "text-muted-foreground",
                    )}
                  >
                    <Icone size={18} weight={ativo ? "fill" : "regular"} className="shrink-0" />
                    <span className="truncate">{nome}</span>
                  </p>
                ))}
              </div>
            ))}
          </div>
        </div>

        <div className="hidden border-r border-border md:block">
          <Abas t={t} ativa={t("Todas")} />
          <ul>
            <LinhaDaLista
              nome={CLIENTE}
              hora="14:05"
              texto={t("16h30. E queria um desconto para fechar o pacote.")}
              canal="whatsapp"
              atendente={ATENDENTE}
              aberta
            />
            <LinhaDaLista
              nome="Lina"
              hora="13:58"
              texto={t("Posso trocar se não servir?")}
              canal="instagram"
              naoLidas={1}
            />
            <LinhaDaLista
              nome="Marc"
              hora="13:41"
              texto={t("Já recebi a proposta, obrigado.")}
              canal="telegram"
              atendente="Paul"
            />
            <LinhaDaLista
              nome="Omar"
              hora="13:20"
              texto={t("Vocês entregam no sábado?")}
              canal="messenger"
            />
          </ul>
        </div>

        <div className="flex min-w-0 flex-col">
          {/* Retrato de `components/inbox/ConversationHeader.tsx`. */}
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                <IconeDoCanal canal="whatsapp" /> {CLIENTE}
                <Badge variant="outline" className="h-4 px-1.5 text-xs">
                  {t("Aberta")}
                </Badge>
              </div>
              <div className="mt-1">
                <Dono nome={ATENDENTE} />
              </div>
            </div>
            <span
              aria-hidden
              className="hidden h-8 items-center rounded-sm border border-border px-3 text-xs font-medium sm:flex"
            >
              {t("Transferir")}
            </span>
          </div>
          <div className="flex-1 px-4 py-3">
            <Bolha hora="14:02">{t("Oi! Tem horário amanhã à tarde?")}</Bolha>
            <Bolha autor={t("Agente de IA")} hora="14:02" daEmpresa deIA>
              {t("Tem, sim: às 14h ou às 16h30. Qual fica melhor para você?")}
            </Bolha>
            <Bolha hora="14:03" className="inicio-fala" ordem={0}>
              {t("16h30. E queria um desconto para fechar o pacote.")}
            </Bolha>
            <Bolha
              autor={t("Agente de IA")}
              hora="14:03"
              daEmpresa
              deIA
              className="inicio-fala"
              ordem={1}
            >
              {t("Marcado para 16h30. Sobre o desconto, vou chamar alguém da equipe.")}
            </Bolha>
            <p
              className="inicio-fala py-2 text-center text-xs text-text-muted"
              style={{ "--ordem": 2 } as CSSProperties}
            >
              {t("A conversa passou para uma pessoa da equipe")}
            </p>
            <Bolha autor={ATENDENTE} hora="14:05" daEmpresa className="inicio-fala" ordem={3}>
              {t("Oi, Ana! Aqui é a Sofia. Se fechar o pacote hoje, consigo o desconto.")}
            </Bolha>
          </div>
          {/* Retrato de `components/inbox/Composer.tsx`. */}
          <div aria-hidden className="border-t border-border px-3 py-2">
            <div className="mb-1.5 flex gap-1 text-xs font-medium">
              <span className="rounded-full bg-accent px-2.5 py-1 text-accent-foreground">
                {t("Responder")}
              </span>
              <span className="px-2.5 py-1 text-muted-foreground">{t("Nota interna")}</span>
            </div>
            <div className="flex items-center gap-2">
              <Plus size={16} className="mx-1 shrink-0" />
              <Smiley size={16} className="mx-1 shrink-0" />
              <span className="flex h-9 min-w-0 flex-1 items-center rounded-md border border-input px-3 text-sm text-muted-foreground">
                <span className="truncate">{t("Escreva uma mensagem…")}</span>
              </span>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-accent text-accent-foreground">
                <PaperPlaneTilt size={16} weight="fill" />
              </span>
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}

/** Retrato de `components/ai/KnowledgeSourceCard.tsx`, e a resposta que sai dele. */
export function CenaDoConteudo({ t, rotulo }: PropsDaCena) {
  const materiais = [t("Tabela de preços"), t("Perguntas frequentes"), t("Regras de cancelamento")];
  return (
    <Quadro rotulo={rotulo}>
      <ul className="space-y-2 p-4">
        {materiais.map((nome, i) => (
          <li
            key={nome}
            className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-4 py-3 shadow-xs"
          >
            <span className="flex min-w-0 items-center gap-2">
              <FileText aria-hidden size={20} className="shrink-0 text-accent" />
              <span className="truncate text-sm font-semibold tracking-tight">{nome}</span>
            </span>
            <Badge
              variant="success"
              className="inicio-chega shrink-0"
              style={{ "--ordem": i } as CSSProperties}
            >
              {t("Pronto")}
            </Badge>
          </li>
        ))}
      </ul>
      <div className="border-t border-border px-4 py-3">
        <Bolha hora="14:02" className="inicio-entra" ordem={3}>
          {t("Posso remarcar se eu não puder ir?")}
        </Bolha>
        <Bolha
          autor={t("Agente de IA")}
          hora="14:02"
          daEmpresa
          deIA
          className="inicio-entra"
          ordem={5}
        >
          {t("Pode, até a véspera. É só escrever aqui que eu troco o horário.")}
        </Bolha>
      </div>
    </Quadro>
  );
}

/** Retrato de `components/agenda/GradeDaAgenda.tsx` (48px por hora, como lá). */
export function CenaDaAgenda({ t, idioma, rotulo }: PropsDaCena) {
  const HORA = 48;
  const PRIMEIRA = 13;
  const horas = [13, 14, 15, 16, 17];
  // Datas fixas, só para o cabeçalho ter o dia da semana no idioma de quem lê.
  const semana = new Intl.DateTimeFormat(idioma, { weekday: "short", timeZone: "UTC" });
  const dias = [
    {
      data: 14,
      hoje: true,
      blocos: [
        { inicio: 13.5, dura: 1, nome: "Hugo", trilha: 5 as const },
        { inicio: 15.25, dura: 1, nome: "Marc", trilha: 2 as const },
      ],
    },
    {
      data: 15,
      hoje: false,
      blocos: [
        { inicio: 14, dura: 1, nome: "Lina", trilha: 5 as const },
        { inicio: 16.5, dura: 1, nome: CLIENTE, trilha: 4 as const },
      ],
    },
    {
      data: 16,
      hoje: false,
      blocos: [{ inicio: 13, dura: 1.5, nome: "Inès", trilha: 2 as const }],
    },
  ];
  const relogio = (h: number) =>
    `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
  return (
    <Quadro rotulo={rotulo} className="bg-surface">
      <div className="flex">
        <div aria-hidden className="w-12 shrink-0 border-r border-border">
          <div className="h-8 border-b border-border" />
          {horas.map((h, i) => (
            <div
              key={h}
              className="relative border-b border-border/50 text-right"
              style={{ height: HORA }}
            >
              {i > 0 ? (
                <span className="absolute -top-1.5 right-1 text-[10px] text-text-subtle tabular-nums">
                  {h}:00
                </span>
              ) : null}
            </div>
          ))}
        </div>
        {dias.map(({ data, hoje, blocos }) => (
          <div
            key={data}
            className={cn(
              "relative min-w-0 flex-1 border-r border-border last:border-r-0",
              hoje && "bg-surface-elevated/40",
            )}
          >
            <p className="flex h-8 items-center justify-center gap-1.5 border-b border-border bg-surface px-2 text-[11px]">
              <span className="truncate font-semibold text-text-muted uppercase">
                {semana.format(new Date(Date.UTC(2026, 0, data))).replace(".", "")}
              </span>
              <span
                className={cn(
                  "flex h-5 min-w-5 items-center justify-center rounded-full px-1 tabular-nums",
                  hoje ? "bg-accent font-semibold text-accent-foreground" : "text-text",
                )}
              >
                {data}
              </span>
            </p>
            <div className="relative">
              {horas.map((h) => (
                <div key={h} className="border-b border-border/50" style={{ height: HORA }} />
              ))}
              {blocos.map(({ inicio, dura, nome, trilha }) => (
                <div
                  key={nome}
                  className={cn(
                    "absolute inset-x-0.5 flex flex-col overflow-hidden rounded-sm border border-border/60 px-1.5 py-0.5",
                    nome === CLIENTE && "inicio-desenrola shadow-md",
                  )}
                  style={{
                    top: (inicio - PRIMEIRA) * HORA,
                    height: dura * HORA - 2,
                    background: fundoDaTrilha(trilha),
                  }}
                >
                  <span
                    aria-hidden
                    className="absolute inset-y-0 left-0 w-[3px] rounded-l-sm"
                    style={{ backgroundColor: corDaTrilha(trilha) }}
                  />
                  <span className="ml-1 truncate text-[11px] leading-4 font-semibold text-text">
                    {nome}
                  </span>
                  <span className="ml-1 truncate text-[10px] leading-3 text-text-muted tabular-nums">
                    {relogio(inicio)} · {t("Consulta")}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Quadro>
  );
}

/** A mesma lista da caixa de entrada, no instante em que a Sofia assume. */
export function CenaDaEquipe({ t, rotulo }: PropsDaCena) {
  return (
    <Quadro rotulo={rotulo}>
      <Abas t={t} ativa={t("Todas")} />
      <ul className="[&>li:last-child]:border-b-0">
        <LinhaDaLista
          nome={CLIENTE}
          hora="14:05"
          texto={t("16h30. E queria um desconto para fechar o pacote.")}
          canal="whatsapp"
          atendente={ATENDENTE}
          aberta
          passagem
        />
        <LinhaDaLista
          nome="Lina"
          hora="13:58"
          texto={t("Posso trocar se não servir?")}
          canal="instagram"
          naoLidas={1}
        />
        <LinhaDaLista
          nome="Marc"
          hora="13:41"
          texto={t("Já recebi a proposta, obrigado.")}
          canal="telegram"
          atendente="Paul"
        />
        <LinhaDaLista
          nome="Omar"
          hora="13:20"
          texto={t("Vocês entregam no sábado?")}
          canal="messenger"
        />
      </ul>
    </Quadro>
  );
}

const MOEDA_DO_EXEMPLO: Partial<Record<Idioma, string>> = {
  "pt-BR": "BRL",
  "pt-PT": "EUR",
  fr: "EUR",
  es: "EUR",
};

/** Retrato de `StageColumn.tsx` e `KanbanCard.tsx`. */
export function CenaDoFunil({ t, idioma, rotulo }: PropsDaCena) {
  const moeda = MOEDA_DO_EXEMPLO[idioma] ?? "USD";
  const colunas = [
    {
      etapa: t("Novo"),
      cor: "var(--color-info)",
      saiu: true,
      cartoes: [{ nome: "Omar", centavos: 9000, chance: 35, dono: t("Automático"), ia: true }],
    },
    {
      etapa: t("Proposta"),
      cor: "var(--color-warning)",
      saiu: false,
      cartoes: [
        { nome: CLIENTE, centavos: 24000, chance: 80, dono: ATENDENTE, ia: false },
        { nome: "Marc", centavos: 18000, chance: 60, dono: "Paul", ia: false },
      ],
    },
    {
      etapa: t("Ganho"),
      cor: "var(--color-success)",
      saiu: false,
      cartoes: [{ nome: "Hugo", centavos: 32000, chance: 100, dono: ATENDENTE, ia: false }],
    },
  ];
  return (
    <Quadro rotulo={rotulo}>
      <div className="flex gap-3 p-3">
        {colunas.map(({ etapa, cor, saiu, cartoes }) => (
          <div
            key={etapa}
            className="flex w-[45%] shrink-0 flex-col rounded-lg border border-border bg-surface-elevated/40"
          >
            <p className="flex items-center gap-2 border-b border-border px-3 py-2.5">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: cor }}
              />
              <span className="flex-1 truncate text-sm font-semibold">{etapa}</span>
              <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-text-muted tabular-nums">
                {cartoes.length}
              </span>
            </p>
            <ul className="space-y-2 p-2">
              {/* O lugar de onde o cartão da Ana saiu. */}
              {saiu ? (
                <li
                  aria-hidden
                  className="h-[6.625rem] rounded-md border border-dashed border-border"
                />
              ) : null}
              {cartoes.map(({ nome, centavos, chance, dono, ia }) => (
                <li
                  key={nome}
                  className={cn(
                    "relative h-[6.625rem] overflow-hidden rounded-md border border-border bg-surface px-3 py-2.5 shadow-xs",
                    nome === CLIENTE && "inicio-arrasta z-10",
                  )}
                >
                  {nome === CLIENTE ? (
                    <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />
                  ) : null}
                  <p className="truncate text-sm font-medium">{nome}</p>
                  <p className="mt-0.5 truncate text-xs font-medium tabular-nums">
                    {formatCents(centavos, moeda)}
                  </p>
                  <p className="mt-1.5 flex items-center gap-2 text-xs text-text-muted tabular-nums">
                    <span aria-hidden className="h-1 w-10 rounded-full bg-surface-elevated">
                      <span
                        className={cn(
                          "block h-full rounded-full",
                          chance >= 60 ? "bg-accent" : "bg-warning",
                        )}
                        style={{ width: `${chance}%` }}
                      />
                    </span>
                    {chance}%
                  </p>
                  <div className="mt-1">
                    <Dono nome={dono} deIA={ia} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Quadro>
  );
}

/** Retrato de `components/relatorios/painel-de-vendas.tsx`. */
export function CenaDoResultado({ t, idioma, rotulo }: PropsDaCena) {
  const ganhos = 10;
  const perdidos = 6;
  const taxa = new Intl.NumberFormat(idioma, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(ganhos / (ganhos + perdidos));
  // Dez vendas no mês; a curva passa pelos pontos, como a do painel.
  const vendas = [0, 1, 0, 2, 1, 0, 3, 1, 2];
  const pontos = vendas.map((v, i) => ({ x: 6 + i * 48.5, y: 116 - v * 34 }));
  const curva = pontos
    .map(({ x, y }, i) => {
      const antes = pontos[i - 1];
      return antes ? `C${antes.x + 24} ${antes.y} ${x - 24} ${y} ${x} ${y}` : `M${x} ${y}`;
    })
    .join("");
  return (
    <Quadro rotulo={rotulo} legenda={t("Dados de exemplo")} className="p-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1 rounded-lg border border-border bg-surface p-4 shadow-xs">
          <span className="text-sm font-medium text-text-muted">{t("Vendas")}</span>
          <span className="text-3xl font-semibold tabular-nums">{ganhos}</span>
        </div>
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-surface p-4 shadow-xs">
          <span className="truncate text-sm font-medium text-text-muted">
            {t("Taxa de fechamento")}
          </span>
          <span className="text-3xl font-semibold tabular-nums">{taxa}</span>
          <span className="text-xs text-text-muted">
            {ganhos} {t("ganhos")} · {perdidos} {t("perdidos")}
          </span>
        </div>
      </div>
      <div className="mt-3 rounded-lg border border-border bg-surface p-4 shadow-xs">
        <p className="text-sm font-semibold">{t("Vendas por dia")}</p>
        <svg aria-hidden viewBox="0 0 400 124" className="mt-3 w-full text-accent">
          <defs>
            <linearGradient id="inicio-vendas" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity={0.35} />
              <stop offset="100%" stopColor="currentColor" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          {[14, 48, 82, 116].map((y) => (
            <line key={y} x1="0" x2="400" y1={y} y2={y} className="stroke-border/60" />
          ))}
          <g className="inicio-revela">
            <path d={`${curva}L394 116L6 116Z`} fill="url(#inicio-vendas)" />
            <path d={curva} fill="none" stroke="currentColor" strokeWidth={2} />
            {pontos.map(({ x, y }) => (
              <circle
                key={x}
                cx={x}
                cy={y}
                r={3}
                className="fill-surface"
                stroke="currentColor"
                strokeWidth={2}
              />
            ))}
          </g>
        </svg>
      </div>
    </Quadro>
  );
}

/** As redes que já chegam à caixa de entrada, com o nome escrito. */
export function FaixaDeCanais({ t }: { t: T }) {
  const canais: CanalConhecido[] = [...CANAIS_NA_PALETA, "webchat"];
  return (
    <ul className="flex flex-wrap gap-x-8 gap-y-3">
      {canais.map((canal) => {
        const { Icone, rotulo, cor } = marcaDoCanal(canal);
        return (
          <li key={canal} className="flex items-center gap-2 font-medium">
            {Icone ? <Icone aria-hidden size={24} weight="fill" style={{ color: cor }} /> : null}
            {canal === "webchat" ? t("Chat no site") : rotulo}
          </li>
        );
      })}
    </ul>
  );
}
