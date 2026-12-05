# Quadro de um funil grande: antes e depois (#4321)

Medido em 03/12/2026, num ambiente de teste isolado: banco criado do `supabase/baseline.sql`
(Postgres 17.6, PostgREST 14.17), app em `next build` + `next start` (Node 22), Chromium
do Playwright a 1440×900, container limitado a 2 núcleos e 6 GB. Dados falsos: 3.652 negócios,
1.554 abertos, 1.000 numa única etapa aberta, 3.120 contatos.

Entre o app e o banco havia um proxy que contava cada requisição. Realtime não estava ligado.
O build compilou só as telas e rotas usadas (`--debug-build-paths`), do mesmo jeito antes e depois.

## Resultado

Medianas: 7 cargas da rota e 3 aberturas da tela.

| | Antes | Depois |
|---|---|---|
| Requisições ao banco por carga do quadro | 215 | 184 |
| Pico de requisições simultâneas | 64 | 37 |
| Tempo da rota `GET /board` | 801 ms (638–854) | 629 ms (605–910) |
| Da navegação até os cards na tela | 2,57 s | 1,94 s |
| Desenho, depois de o dado chegar | 1,08 s | 0,57 s |
| Navegador travado depois de o dado chegar (soma) | 2,83 s | 1,05 s |
| Maior travada única | 1,07 s | 0,54 s |
| Marcar um card | 1,16 s | 0,43 s |
| Cards desenhados | 1.654 | 550 |
| Elementos na página | 61.010 | 20.491 |
| Tamanho da resposta da rota (sem compressão) | 4,58 MB | 4,58 MB |

Uma segunda medição do "antes" deu 839 ms na rota e 1,07 s ao marcar um card.

O corpo da resposta do quadro é **idêntico** antes e depois (comparados os 3.652 negócios, campo a campo).

## O que mudou

1. **Etapa aberta desenha 100 cards por vez**, com "Mostrar mais" (ganho e perda seguem de 50 em 50).
   Etapa com até 100 negócios não muda. É a única mudança visível.
2. **Candidatos da próxima ação só de quem tem proposta.** A rota pedia os negócios abertos de todos
   os contatos do funil (uma consulta a cada 100) para quase sempre descartar.
3. **Lotes de tarefas e anexos em até 6 por vez**, em vez de um atrás do outro.

## Prova na tela

| Passo | Resultado |
|---|---|
| Abrir o funil | Novo: 100 desenhados de 1.000; Contato 100 de 250; Follow-up 50 de 50 (sem botão) |
| "Mostrar mais 100" em Novo (`prova-1`) | 200 desenhados |
| Buscar "Negocio 997", que estava escondido (`prova-2`) | aparece |
| Arrastar (pelo teclado) o 1º card uma posição abaixo e recarregar | ordem gravada: 2, 1, 3 |
| Arrastar um card de Novo para Contato e recarregar (`prova-3`) | Novo 999, Contato 251, card no topo |

## Testes e verificações

- Testes da área (rota do quadro, funis, componentes do kanban e cercas): 668 de 668.
- Sabotagem (conserto retirado de propósito): 3, 2 e 2 testes vermelhos, os 7 previstos.
- `lint`, `lint:channels`, `lint:role-rank`, `release:conferir`: passaram.
- Tipos, só nos arquivos mexidos e em quem os importa (5.747 arquivos com dependências): 0 erros.

## O que NÃO foi medido

- Checagem de tipos do projeto inteiro: não cabe no limite de 6 GB (o CI usa 8 GB). Tentada com
  `tsc` e com o `tsgo`; os dois foram encerrados por falta de memória.
- Suíte `test:unit` inteira: interrompida depois de cerca de 1.500 arquivos para rodar no CI.
  Nesse trecho, só um arquivo falhou, por faltar o `jq` no container; com `jq`, 25 de 25.
- `pnpm build` completo, `test:e2e` e `test:db` (não há mudança de schema).
- Arraste com o mouse e uso em celular.
- Os testes e as medições rodaram sobre a `main` em `1ff608f37`; a branch foi depois avançada para
  `01f928f11` (30 commits, nenhum nos mesmos arquivos).

## O que continua pesado

A resposta do quadro ainda traz os 3.652 negócios (4,58 MB sem compressão), e restam 184 consultas:
pontuações, tarefas, conversas, contatos e estado do contato são lidos em lotes de 100 ids. Reduzir isso muda mais
código (juntar leituras na consulta dos negócios ou numa função no banco) e fica para outra etapa.
