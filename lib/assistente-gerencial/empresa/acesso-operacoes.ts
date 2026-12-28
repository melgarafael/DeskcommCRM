import { roleAtLeast, type Role } from "@/lib/auth/types";
import { destinosNativos, type TarefaNativa } from "./operacoes-schema";

type Acao = TarefaNativa["acao"];
const administrativas = new Set<Acao>([
  "unir_fichas",
  "registrar_recusa_de_ofertas",
  "situacao_da_ouvidoria",
  "editar_habilidade",
  "alterar_papel",
  "acesso_da_equipe",
  "ajustar_marca",
  "densidade_da_tela",
  "tipos_de_link",
  "desfazer_importacao",
]);
export function exigeAdministrador(acao: Acao) {
  return administrativas.has(acao);
}
export function temTelas(acao: Acao, telas: ReadonlySet<string>) {
  if (
    ["abrir_comanda", "entrar_na_espera", "sair_da_espera"].includes(acao) &&
    !telas.has("/app/contacts")
  )
    return false;
  if (
    ["contrato_fixo", "parcelas_de_honorarios"].includes(acao) &&
    (!telas.has("/app/kanban") || !telas.has("/app/contacts"))
  )
    return false;
  return (
    telas.has(destinosNativos[acao]) && (acao !== "cadastrar_pessoa" || telas.has("/app/companies"))
  );
}
export function operacoesDaEmpresa(telas: ReadonlySet<string>, papel: Role) {
  return (Object.keys(destinosNativos) as Acao[])
    .filter(
      (acao) =>
        temTelas(acao, telas) && roleAtLeast(papel, exigeAdministrador(acao) ? "admin" : "manager"),
    )
    .map((acao) => ({ acao, tela: destinosNativos[acao] }));
}
