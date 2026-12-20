/**
 * O link de cadastro de um plano (#6425).
 *
 * A tela `/signup` já entende `?plano=ID` (e `?moeda=`): `planosNaMoedaDoLink`
 * tira a moeda do próprio plano quando ele é informado, e `selecionarPlanoDoLink`
 * deixa o plano marcado no seletor. Aqui só se monta o endereço absoluto, do
 * mesmo jeito que o site de vendas aponta os botões dos planos.
 */
export function linkDeCadastroDoPlano(origem: string, planoId: string): string {
  const limpa = origem.trim().replace(/\/+$/, "");
  return `${limpa}/signup?plano=${encodeURIComponent(planoId)}`;
}
