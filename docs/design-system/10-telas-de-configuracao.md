# 10 — Telas de configuração e de lista

Uma peça para cada situação. Tela nova em `/admin` ou em Configurações monta com
estas; peça desenhada à mão para o mesmo fim é o que fez cada tela do painel
parecer de um produto diferente. Quem cobra é
`tests/unit/telas-do-admin-usam-o-padrao.test.ts`.

## Qual peça usar

| Situação | Peça | Onde |
|---|---|---|
| Título da tela, situação geral e ações | `CabecalhoDaTela` | `components/ui/cabecalho-da-tela.tsx` |
| Tela com mais de um assunto | `AbasNaUrl` | `components/ui/abas-na-url.tsx` |
| Conjunto de ajustes | `GrupoDeAjustes` | `components/ui/linha-de-ajuste.tsx` |
| Um ajuste: nome, o que faz, controle à direita | `LinhaDeAjuste` | idem |
| Campo de texto | `Field`, `FieldRow` | `components/ui/field.tsx` |
| Campo com botão ao lado, na mesma altura | `InputAction` | idem |
| Valor para levar a outro painel | `CampoParaCopiar` | `components/ui/campo-para-copiar.tsx` |
| Situação de uma coisa, em até quatro palavras | `Badge` | `components/ui/badge.tsx` |
| Frase que muda o que a pessoa faz a seguir | `Aviso` | `components/ui/aviso.tsx` |
| Busca e filtros de uma lista | `BarraDeFiltros`, `FiltroDeLista` | `components/ui/barra-de-filtros.tsx` |
| Lista sem nada | `EmptyState` | `components/empty/EmptyState.tsx` |

## Selo ou aviso?

- **Selo** responde "em que pé está?" e fica ao lado do nome: `Configurado`,
  `Não configurado`, `Sem resposta`. Nunca é frase.
- **Aviso** é frase e fica **antes** do controle a que se refere. Depois do botão
  Salvar, a pessoa lê tarde demais.
- O estado esperado não ganha nenhum dos dois. Valor salvo aparece dentro do campo.
- Sucesso de uma ação é `toast`. Ausência de alerta é uma linha discreta, não um
  cartão.

| Tom do aviso | Quando |
|---|---|
| `info` | contexto que muda a decisão ("o valor vem do servidor") |
| `atencao` | a ação tem consequência, ou algo está pela metade |
| `erro` | não funcionou, ou não está valendo |

## Abas

- Divida por **pergunta de quem abre a tela**, não por origem do dado.
- A aba vai na URL (`?aba=`): link, botão "Ajustar" e busca abrem no lugar certo.
- Aba nova do Admin entra em `ABAS_DO_ADMIN` (`lib/admin/navegacao.ts`), senão a
  busca do painel não a acha.

## Texto

- A descrição diz o que muda para quem usa. Uma ou duas frases.
- Texto que pesa na decisão (custo, risco, quem é afetado) nunca fica recolhido.
- Instrução com ordem é lista numerada, com os nomes que aparecem no outro painel.
- Link é botão com verbo ("Configurar"), não frase com seta no fim.
- Cor só por token (`warning-bg`, `error-fg`). `amber-50` e `blue-200` não
  acompanham o tema escuro nem a marca da instalação.

## Recurso que depende do servidor

Todo recurso de `nivel: "servidor"` em `lib/recursos-opcionais/catalogo.ts` tem:

1. **um leitor de estado real** em `lib/recursos-opcionais/estado.ts`. "Não dá para
   ver daqui" não é estado: se o app fala com o serviço, ele consegue perguntar;
2. **o caminho para ligar**: `href` da tela que ajusta, ou `variaveis` com os nomes
   das variáveis de ambiente;
3. instrução que serve a **qualquer instalação**. Comando do kit pode aparecer, mas
   ao lado do caminho de quem usa Portainer, Coolify ou Dokploy.
