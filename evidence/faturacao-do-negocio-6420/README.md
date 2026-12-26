# Faturar a: o próprio contato ou uma empresa (#6420)

Telas: o diálogo **Editar negócio**, no quadro do funil, e a página do negócio, com o módulo
"Faturação do negócio" ligado. Capturas geradas pelo caso `#6420` de
`tests/e2e/pipelines-gestao.spec.ts` no CI
([run 51779050534](https://github.com/melgarafael/DeskcommCRM/actions/runs/51779050534), parte 3,
head `87368f9b75`) e abertas uma a uma. Os dados são de teste.

| Captura | O que mostra |
|---|---|
| `01-empresa-no-quadro-1280.png` | "Uma empresa" escolhida, com razão social, CNPJ e endereço fiscal preenchidos, antes de salvar. O aviso vermelho é o da tentativa anterior, sem o CNPJ, e ainda não tinha sumido: o que foi digitado continuou na tela |
| `02-pagina-do-negocio-1280.png` | A página do negócio com os mesmos dados, lidos do banco depois de salvar |
| `03-empresa-no-quadro-390.png` | O diálogo reaberto pelo quadro em 390 px, ainda com a empresa |
| `04-de-volta-ao-contato-1280.png` | "O próprio contato" escolhido de novo: os campos da empresa somem |

**O que o mesmo caso confere sem captura:** com o módulo desligado, a seção não aparece e a API recusa
o campo; ao salvar a volta para o contato, os dados da empresa são apagados do banco.

**O que as capturas não provam:** Portugal (NIPC), porque a organização de teste é brasileira, e a tela
em outro idioma.
