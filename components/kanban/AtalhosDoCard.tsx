"use client";

import { useMemo } from "react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { useContact } from "@/hooks/contacts/useContact";
import { useT } from "@/hooks/i18n/useT";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import {
  itensDoAtalho,
  type DadosDoAtalho,
  type IconeDeAtalho,
} from "@/lib/leads/atalhos-do-card";
import {
  EnvelopeSimple,
  FileText,
  Globe,
  LinkIcon,
  MapPin,
  Phone,
  Receipt,
  ShoppingCart,
} from "@/lib/ui/icons";

/**
 * OS ATALHOS DO CARD (issue #3487) — a faixa de botões que leva o atendente a
 * OUTRO sistema com o dado do cliente já preenchido: `tel:` abre o softphone do
 * PABX discando, `https://…?cliente={{erp_id}}` abre o app de pedidos no cliente
 * certo. Sem sair do card, sem copiar e colar.
 *
 * ─── O que esta tela NÃO faz ────────────────────────────────────────────────
 *
 * Não valida esquema e não decide nada sobre segurança: quem faz isso é
 * `itensDoAtalho` (`lib/leads/atalhos-do-card.ts`), a MESMA régua que a
 * gravação usa. Aqui só se desenha o que voltou de lá — e o que voltou de lá já
 * passou pela allowlist de esquema, pela codificação de cada valor e pela
 * resolução de todos os marcadores.
 *
 * ─── Sem dado, o botão FICA — desabilitado e explicado ──────────────────────
 *
 * A issue #3487 é literal: "variável sem valor deixa o botão desabilitado, com
 * a dica 'falta o campo X'". É também a régua do resto do produto
 * (`AbrirConversaDoLead`): botão que some faz o operador concluir que o atalho
 * nunca foi configurado, e o chamado chega em quem configurou o funil. O que
 * NÃO existe é `<a href>` sem todos os marcadores resolvidos: quando nenhum
 * atalho abre, a faixa ainda aparece com os botões desabilitados; quando não há
 * atalho CONFIGURADO, o componente devolve `null` e a faixa não existe.
 *
 * ─── O contato só é buscado quando há atalho ────────────────────────────────
 *
 * A lista vem por prop (o quadro, a lista e o calendário já têm o funil em mão),
 * mas o telefone e o e-mail vêm de `contacts` — e um GET por card aberto, em
 * funil sem atalho nenhum, seria rede paga para desenhar nada. O gancho condicional mora num
 * componente INTERNO (`ComContato`) que só é montado quando a lista tem item:
 * a regra dos hooks é respeitada por construção, não por sorte.
 */

const ICONE_DO_ATALHO: Record<IconeDeAtalho, PhosphorIcon> = {
  telefone: Phone,
  carrinho: ShoppingCart,
  link: LinkIcon,
  boleto: Receipt,
  documento: FileText,
  mapa: MapPin,
  email: EnvelopeSimple,
  site: Globe,
};

interface Props {
  /**
   * O que está gravado em `settings.atalhos` — `unknown` DE PROPÓSITO: o valor
   * vem de jsonb e pode estar sujo. Tipá-lo como `AtalhoDoCard[]` prometeria
   * uma garantia que o banco não dá.
   */
  atalhos: unknown;
  /** O negócio: `custom_fields` responde por `{{erp_id}}` e afins. */
  lead?: { id?: string | null; custom_fields?: Record<string, unknown> | null } | null;
  /** O contato do negócio; `null` em negócio sem contato vinculado. */
  contactId?: string | null;
}

/**
 * A faixa, pronta para o card. Devolve `null` quando não há o que desenhar.
 *
 * `lead` é o tipo mínimo, e não o `Lead` inteiro, para o painel do Inbox poder
 * passar a linha dele (que também é um recorte) sem conversão.
 */
export function AtalhosDoNegocio({ atalhos, lead, contactId }: Props) {
  const temAlgum = Array.isArray(atalhos) && atalhos.length > 0;
  if (!temAlgum) return null;
  return <ComContato atalhos={atalhos} lead={lead} contactId={contactId} />;
}

function ComContato({ atalhos, lead, contactId }: Props) {
  const t = useT();
  const { data } = useContact(contactId ?? "");
  const contato = data?.data ?? null;

  const dados = useMemo<DadosDoAtalho>(
    () => ({
      telefone: contato?.phone_number ?? null,
      // O MESMO resolvedor de nome que o resto do produto usa (`name` vence,
      // `display_name` do canal é o fallback, identificador técnico nunca vira
      // nome) — `{{nome}}` no link e o nome no cabeçalho não podem divergir.
      nome:
        nomeDoContato({ name: contato?.name, display_name: contato?.display_name }) ?? null,
      email: contato?.email ?? null,
      // `documento` fica ausente de propósito: o CPF/CNPJ em claro mora no
      // `custom_fields` (o contato só guarda `cpf_hash`), e é `valorDoMarcador`
      // quem procura lá — declarar a chave aqui com `null` só repetiria a
      // resposta errada.
      lead: { id: lead?.id ?? null, campos: lead?.custom_fields ?? null },
      contato: { id: contato?.id ?? null, campos: contato?.custom_fields ?? null },
    }),
    [contato, lead],
  );

  const visiveis = useMemo(() => itensDoAtalho(atalhos, dados), [atalhos, dados]);
  if (visiveis.length === 0) return null;

  return (
    <ul
      className="flex flex-wrap gap-1.5"
      aria-label={t("Atalhos do negócio")}
      data-testid="atalhos-do-negocio"
    >
      {visiveis.map((atalho, i) => {
        const Icone = ICONE_DO_ATALHO[atalho.icone];
        if (!atalho.disponivel) {
          /**
           * BOTÃO QUE NÃO ABRE, DIZENDO POR QUÊ (issue #3487).
           *
           * Some o `<a>` — não existe href, então não existe link quebrado nem
           * `tel:` sem número — mas o botão FICA, desabilitado, com o motivo ao
           * lado do rótulo. A régua é a mesma de `AbrirConversaDoLead`: o
           * motivo invisível é o que faz o operador achar que o sistema
           * quebrou, ou que o atalho nunca foi configurado.
           */
          const motivo =
            atalho.motivo === "endereco"
              ? t("O endereço deste atalho não é aceito.")
              : atalho.motivo === "invalido"
                ? atalho.invalidos
                    .map((m) =>
                      m === "telefone"
                        ? t("O telefone cadastrado tem menos de 8 dígitos.")
                        : t("O e-mail cadastrado não é válido."),
                    )
                    .join(" ")
                : atalho.motivo === "numero"
                  ? t("O número fica com menos de 8 dígitos.")
                  : t("Falta o campo {campos}").replace("{campos}", atalho.faltando.join(", "));
          return (
            // Índice na chave: dois atalhos com o mesmo rótulo não colidem.
            <li key={`${i}-${atalho.rotulo}-indisponivel`}>
              <button
                type="button"
                disabled
                title={motivo}
                aria-disabled="true"
                data-atalho-indisponivel={atalho.icone}
                className="inline-flex max-w-full cursor-not-allowed items-center gap-1 rounded-md border border-dashed border-border px-2 py-1 text-xs text-text-muted opacity-70"
              >
                <Icone size={12} weight="regular" aria-hidden className="shrink-0" />
                <span className="truncate">{atalho.rotulo}</span>
                <span className="truncate text-[11px]" data-motivo>
                  {motivo}
                </span>
              </button>
            </li>
          );
        }
        return (
          <li key={`${atalho.rotulo}-${atalho.href}`}>
            <a
              href={atalho.href}
              // `http(s)` sai do produto: aba nova e `noopener noreferrer`, que
              // impede a página de destino de mexer nesta (`window.opener`) e de
              // saber de onde veio. `tel:` NÃO abre aba — o sistema entrega o
              // clique ao softphone.
              {...(atalho.externo ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              data-atalho={atalho.icone}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-text hover:bg-accent/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <Icone size={12} weight="regular" aria-hidden className="shrink-0" />
              <span className="truncate">{atalho.rotulo}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
