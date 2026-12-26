import type { ReactNode } from "react";

import { CANAIS_NA_PALETA, marcaDoCanal } from "@/lib/channels/marca-do-canal";
import { CheckCircle, FileText } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * As cenas da página inicial pública: recortes do produto desenhados com os
 * tokens dele, e não capturas de tela.
 *
 * Uma imagem serve todas as marcas e todos os idiomas. Captura traria a cor de
 * uma marca só, um idioma só e um tema só, e envelheceria a cada mudança de
 * tela. Aqui o texto passa por `t()`, a cor é a da marca e o tema escuro vem de
 * graça.
 *
 * Nomes e números são inventados, e a legenda de cada cena diz isso.
 */
type T = (texto: string) => string;

export function Cena({
  legenda,
  className,
  children,
}: {
  legenda: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <figure className={cn("rounded-xl bg-accent-soft p-4 sm:p-8", className)}>
      <div className="rounded-lg border border-border bg-surface p-4 text-sm leading-relaxed shadow-lg">
        {children}
      </div>
      <figcaption className="mt-3 text-center text-sm text-text-muted">{legenda}</figcaption>
    </figure>
  );
}

function Fala({
  autor,
  daEmpresa = false,
  children,
}: {
  autor: string;
  daEmpresa?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex", daEmpresa && "justify-end")}>
      <p
        className={cn(
          "max-w-[85%] rounded-lg px-3 py-2",
          daEmpresa ? "bg-accent-soft" : "bg-surface-elevated",
        )}
      >
        <span className="block text-xs text-text-muted">{autor}</span>
        {children}
      </p>
    </div>
  );
}

function Inicial({ nome }: { nome: string }) {
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground"
    >
      {nome.charAt(0)}
    </span>
  );
}

export function CenaDaConversa({ t }: { t: T }) {
  return (
    <Cena legenda={t("Exemplo de conversa")}>
      <div className="space-y-3">
        <Fala autor={t("Cliente")}>{t("Oi! Tem horário amanhã à tarde?")}</Fala>
        <Fala autor={t("Agente de IA")} daEmpresa>
          {t("Tem, sim: às 14h ou às 16h30. Qual fica melhor para você?")}
        </Fala>
        <Fala autor={t("Cliente")}>{t("16h30. E queria um desconto para fechar o pacote.")}</Fala>
        <Fala autor={t("Agente de IA")} daEmpresa>
          {t("Marcado para 16h30. Sobre o desconto, vou chamar alguém da equipe.")}
        </Fala>
        <p className="border-t border-border pt-3 text-center text-text-muted">
          {t("A conversa passou para uma pessoa da equipe")}
        </p>
      </div>
    </Cena>
  );
}

export function CenaDoConteudo({ t }: { t: T }) {
  const materiais = [t("Tabela de preços"), t("Perguntas frequentes"), t("Regras de troca")];
  return (
    <Cena legenda={t("Dados de exemplo")}>
      <ul className="divide-y divide-border">
        {materiais.map((nome) => (
          <li key={nome} className="flex items-center gap-3 py-2.5 first:pt-0">
            <FileText aria-hidden weight="duotone" size={20} className="shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate">{nome}</span>
            <CheckCircle aria-hidden weight="duotone" size={20} className="shrink-0 text-success" />
          </li>
        ))}
      </ul>
      <div className="space-y-3 border-t border-border pt-4">
        <Fala autor={t("Cliente")}>{t("Posso trocar se não servir?")}</Fala>
        <Fala autor={t("Agente de IA")} daEmpresa>
          {t("Pode, em até 7 dias e com a etiqueta. Quer que eu abra a troca?")}
        </Fala>
      </div>
    </Cena>
  );
}

export function CenaDaCaixa({ t }: { t: T }) {
  const linhas = [
    { nome: "Ana", texto: t("Oi! Tem horário amanhã à tarde?"), com: t("Agente de IA") },
    { nome: "Marc", texto: t("Já recebi a proposta, obrigado."), com: "Sofia" },
    { nome: "Lina", texto: t("Posso trocar se não servir?"), com: t("Agente de IA") },
    { nome: "Omar", texto: t("Vocês entregam no sábado?"), com: "Paul" },
  ];
  return (
    <Cena legenda={t("Dados de exemplo")}>
      <ul className="divide-y divide-border">
        {linhas.map(({ nome, texto, com }, i) => {
          const canal = marcaDoCanal(CANAIS_NA_PALETA[i]);
          return (
            <li key={nome} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
              <Inicial nome={nome} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 font-semibold">
                  {nome}
                  {canal.Icone ? (
                    <canal.Icone
                      size={16}
                      weight="fill"
                      role="img"
                      aria-label={canal.rotulo}
                      style={{ color: canal.cor }}
                    />
                  ) : null}
                </p>
                <p className="truncate text-text-muted">{texto}</p>
              </div>
              <span className="shrink-0 rounded-full bg-surface-elevated px-2.5 py-0.5 text-xs text-text-muted">
                {com}
              </span>
            </li>
          );
        })}
      </ul>
    </Cena>
  );
}

export function CenaDoFunil({ t }: { t: T }) {
  const colunas = [
    { etapa: t("Novo"), nomes: ["Ana", "Omar", "Lina"] },
    { etapa: t("Proposta"), nomes: ["Marc", "Inès"] },
    { etapa: t("Ganho"), nomes: ["Hugo"] },
  ];
  return (
    <Cena legenda={t("Dados de exemplo")}>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {colunas.map(({ etapa, nomes }) => (
          <div key={etapa} className="min-w-0 rounded-md bg-surface-elevated p-2">
            <p className="truncate text-xs font-semibold sm:text-sm">
              {etapa} <span className="font-normal text-text-muted">{nomes.length}</span>
            </p>
            <ul className="mt-2 space-y-2">
              {nomes.map((nome) => (
                <li
                  key={nome}
                  className="truncate rounded-sm border border-border bg-surface px-2 py-2.5"
                >
                  {nome}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Cena>
  );
}

export function CenaDaAgenda({ t }: { t: T }) {
  const horarios = [
    { hora: "14:00", nome: "Lina", estado: t("Confirmado"), certo: true },
    { hora: "15:15", nome: "Marc", estado: t("Aguardando"), certo: false },
    { hora: "16:30", nome: "Ana", estado: t("Confirmado"), certo: true },
  ];
  return (
    <Cena legenda={t("Dados de exemplo")}>
      <p className="font-semibold">{t("Hoje")}</p>
      <ul className="mt-2 divide-y divide-border">
        {horarios.map(({ hora, nome, estado, certo }) => (
          <li key={hora} className="flex items-center gap-4 py-3 last:pb-0">
            <span className="text-text-muted tabular-nums">{hora}</span>
            <span className="min-w-0 flex-1 truncate font-medium">{nome}</span>
            <span
              className={cn(
                "shrink-0 rounded-full px-2.5 py-0.5 text-xs",
                certo ? "bg-success-bg text-success-fg" : "bg-warning-bg text-warning-fg",
              )}
            >
              {estado}
            </span>
          </li>
        ))}
      </ul>
    </Cena>
  );
}

export function CenaDoResultado({ t }: { t: T }) {
  const etapas = [
    { nome: t("Novo"), total: 40, largura: "w-full" },
    { nome: t("Proposta"), total: 20, largura: "w-1/2" },
    { nome: t("Ganho"), total: 10, largura: "w-1/4" },
  ];
  return (
    <Cena legenda={t("Dados de exemplo")}>
      <ul className="space-y-4">
        {etapas.map(({ nome, total, largura }) => (
          <li key={nome}>
            <p className="flex justify-between gap-3">
              <span>{nome}</span>
              <span className="font-semibold tabular-nums">{total}</span>
            </p>
            <div className="mt-1 h-3 rounded-sm bg-surface-elevated">
              <div className={cn("h-full rounded-sm bg-accent", largura)} />
            </div>
          </li>
        ))}
      </ul>
    </Cena>
  );
}
