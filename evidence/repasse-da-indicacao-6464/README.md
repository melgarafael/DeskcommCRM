# Repasse da comissão de indicação (#6464)

Tela: `/admin/cobranca`, aba **Indicações**. Capturas geradas pelo caso `#6464` de
`tests/e2e/cobranca-suspensao-e-limites.spec.ts` no CI
([run 51620761539](https://github.com/melgarafael/DeskcommCRM/actions/runs/51620761539), parte 6,
head `0cd284869a`) e abertas uma a uma. Os dados são de teste.

| Captura | O que mostra |
|---|---|
| `01-mes-pago-1280.png` | Depois de marcar dezembro como pago: "A pagar neste mês" vazio, R$ 20,00 em "Já pago neste mês", e o botão "Mês já pago" desligado |
| `02-estornado-e-pago-de-novo-1280.png` | O repasse de R$ 20,00 estornado continua no histórico, e o novo, de R$ 18,50, fecha o mês |
| `03-cartao-390.png` | O mesmo cartão em 390 px |
| `04-indicadora-excluida-1280.png` | Empresa indicadora excluída: um cartão só, com o nome guardado, o histórico visível e sem formulário de pagamento |

**O que as capturas não provam:** a troca de mês de referência, outra moeda que não o real e a tela
em outro idioma. Na `04`, a tabela de cima mostra o código da empresa excluída no lugar do nome.
