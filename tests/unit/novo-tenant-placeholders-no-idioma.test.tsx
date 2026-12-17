/**
 * /admin/tenants/new — os EXEMPLOS dos campos seguem o idioma da tela (#5782).
 *
 * O formulário "Nova organização" nasceu com dois placeholders em espanhol
 * escritos no JSX: `tienda-de-maria` no slug e `responsable@empresa.com` no
 * e-mail. Quem abria a tela em português (o padrão do produto) lia exemplo em
 * espanhol; quem abria em espanhol lia o mesmo, por acidente. Agora os dois
 * passam por `t()` e moram no dicionário — a chave é o texto em português.
 *
 * O que este arquivo prova, e COMO:
 *
 *  1. em pt-BR o campo de slug mostra `loja-da-maria` e o de e-mail mostra
 *     `responsavel@empresa.com` — lido do atributo `placeholder` renderizado,
 *     não por grep no fonte;
 *  2. em es os mesmos campos mostram `tienda-de-maria` e
 *     `responsable@empresa.com`;
 *  3. as duas chaves existem no dicionário com espanhol — se alguém apagar a
 *     entrada, o espanhol volta a cair no português e é esta asserção que
 *     reprova (o guarda de i18n também reprova, mas ele fala da tela inteira;
 *     aqui a mensagem aponta direto para o exemplo que sumiu).
 *
 * Os dublês são os mesmos de `tests/unit/novo-tenant-com-plano-de-cobranca.test.tsx`:
 * o formulário importa roteador, toast, editor de interface e o hook de
 * criação, e nada disso é o assunto deste teste.
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ back: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/team/InterfaceEditor", () => ({ InterfaceEditor: () => null }));
vi.mock("@/hooks/useCreateTenant", () => ({ useCreateTenant: () => ({ mutateAsync: vi.fn() }) }));

import { NewTenantForm } from "@/app/admin/(protected)/tenants/new/_form";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function exemploRenderizado(locale: "pt-BR" | "es"): { slug: string; email: string } {
  const { container } = render(
    <IdiomaProvider locale={locale}>
      <NewTenantForm cobranca={{ ligada: false, planos: [] }} />
    </IdiomaProvider>,
  );
  const slug = container.querySelector<HTMLInputElement>("input#slug");
  const email = container.querySelector<HTMLInputElement>("input#owner_email");
  expect(slug, "o campo de slug (id=slug) saiu do formulário").not.toBeNull();
  expect(email, "o campo de e-mail (id=owner_email) saiu do formulário").not.toBeNull();
  return { slug: slug!.placeholder, email: email!.placeholder };
}

describe("/admin/tenants/new — os exemplos dos campos no idioma da tela", () => {
  it("em pt-BR: slug mostra loja-da-maria e e-mail mostra responsavel@empresa.com", () => {
    expect(exemploRenderizado("pt-BR")).toEqual({
      slug: "loja-da-maria",
      email: "responsavel@empresa.com",
    });
  });

  it("em es: slug mostra tienda-de-maria e e-mail mostra responsable@empresa.com", () => {
    expect(exemploRenderizado("es")).toEqual({
      slug: "tienda-de-maria",
      email: "responsable@empresa.com",
    });
  });

  it("as duas chaves moram no dicionário, com espanhol", () => {
    expect(DICIONARIO["loja-da-maria"]?.es).toBe("tienda-de-maria");
    expect(DICIONARIO["responsavel@empresa.com"]?.es).toBe("responsable@empresa.com");
    // A chave é o texto em português: nenhuma das duas declara pt-BR.
    expect(DICIONARIO["loja-da-maria"]).not.toHaveProperty("pt-BR");
    expect(DICIONARIO["responsavel@empresa.com"]).not.toHaveProperty("pt-BR");
  });
});
