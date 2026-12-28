import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import { RevisaoDoPlano } from "./RevisaoDoPlano";
import type { Plano, Passo } from "@/lib/assistente-gerencial/plano";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (k: string) => k }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
afterEach(cleanup);
const id = crypto.randomUUID(),
  versao = "2099-01-01T10:00:00Z";
const contato = { id, nome: "Rita", versao };
function abrir(passos: Passo[]) {
  const plano: Plano = {
    dados: {
      org: id,
      usuario: id,
      id,
      passos,
      conferidos: [],
      publico: null,
      vence: versao,
      fuso: "America/Sao_Paulo",
    },
    assinatura: "a".repeat(64),
  };
  render(<RevisaoDoPlano revisao={{ plano }} ativa contexto="teste" atualizar={vi.fn()} />);
}
it("expõe a equipe, a nota interna e o horário do profissional em hora local antes da confirmação", () => {
  const base = { id, contato, versao, operacao: id, setor: null, dono: null };
  abrir([
    { tipo: "nota_interna", ...base, texto: "Prefere a manhã" },
    {
      tipo: "tarefa",
      contato,
      prazo: versao,
      negocio: null,
      titulo: "Telefonar",
      responsavel: { id, nome: "Marcos" },
    },
    {
      tipo: "reservar",
      operacao: id,
      contato,
      evento: id,
      versaoTipo: versao,
      titulo: "Consultoria",
      dono: id,
      responsavel: "Ana",
      fuso: "America/Sao_Paulo",
      inicio: "2099-05-02T15:00:00Z",
      fim: "2099-05-02T15:30:00Z",
      situacao: "pending",
    },
    {
      tipo: "setor_da_conversa",
      ...base,
      destino: id,
      nomeSetor: "Montagem",
      setorAnterior: "Comercial",
    },
  ]);
  for (const nome of [
    /Prefere a manhã/,
    /Marcos/,
    /Consultoria.*Ana/,
    /12:00.*12:30/,
    /Aguardará confirmação/,
    /Comercial.*Montagem/,
    /redistribuir/,
  ])
    expect(screen.getByText(nome)).toBeTruthy();
});
it("não apresenta a ativação da tarefa recorrente como execução imediata nem como troca de etiqueta", () => {
  abrir([
    {
      tipo: "regra",
      id,
      nome: "Retornar",
      versao,
      ativa: true,
      entrada: null,
      saida: null,
      tarefa_da_etapa: {
        funil: { id, name: "Vendas" },
        etapa: { id, name: "Visita" },
        titulo: "Ligar",
        vence_em_dias: 1,
      },
    },
  ]);
  expect(screen.getByText(/Vendas.*Visita/)).toBeTruthy();
  expect(screen.getByText(/Prazo em dias 1/)).toBeTruthy();
  expect(screen.getByText(/não cria a tarefa/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Confirmar ativação" })).toBeTruthy();
  expect(screen.queryByText(/Adicionar etiqueta/)).toBeNull();
});

it("mostra a correção e a reposição como decisões independentes", () => {
  const prova = {
    regra: id,
    nomeRegra: "Avisar vendedor",
    versaoRegra: versao,
    execucao: id,
    evento: id,
    em: versao,
    negocio: id,
    titulo: "Instalação",
    versao,
    funil: id,
    etapa: id,
    busca: { regra: "Avisar vendedor", contato: "Rita" },
  };
  const responsavel = { id, nome: "Lia" };
  abrir([{ tipo: "corrigir_vendedor", contato, operacao: id, prova, responsavel }]);
  expect(screen.getByText(/Rita.*Lia/)).toBeTruthy();
  expect(screen.getByText(/A tarefa anterior/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Confirmar vendedor" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Confirmar reposição" })).toBeNull();
  cleanup();
  abrir([
    {
      tipo: "tarefa",
      contato,
      responsavel,
      negocio: null,
      reposicao: prova,
      titulo: "Ligar",
      prazo: versao,
    },
  ]);
  expect(screen.getByText(/Repor apenas a tarefa perdida.*Instalação/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Confirmar reposição" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Confirmar vendedor" })).toBeNull();
});
