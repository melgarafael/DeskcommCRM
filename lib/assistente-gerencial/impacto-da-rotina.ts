import type { Passo } from "./plano";

export function impactoDaRotina(p: Passo) {
  const a = p.tipo === "catalogo" ? p.acao : p;
  if (a.tipo === "regra") return a.ativa ? "ativar" : null;
  if (a.tipo !== "implantacao" && a.tipo !== "rascunho") return null;
  if (a.tipo === "implantacao" && a.modo === "usar") return null;
  const r = a.conteudo;
  if (r.recurso !== "automacao") return null;
  return ["tarefa", "tarefa_de_entrada", "etiquetar"].includes(r.efeito.acao)
    ? "interno"
    : "acompanhar";
}
