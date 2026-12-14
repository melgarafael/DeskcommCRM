---
impacto: nada_mudou
secao: corrigido
titulo: A conferência de isolamento da atualização volta a ver as regras escritas em duas linhas
---

A conferência de regras de isolamento do `update.sh` lia o `supabase/baseline.sql` **linha a linha** e só reconhecia `create policy X on public.Y` quando o nome da regra e a tabela estavam na mesma linha. Desde o conserto do falso positivo de honorários (#1906), boa parte do arquivo escreve a regra em **duas linhas** — de propósito, para o `update.sh` antigo que fica no disco de quem atualiza não cobrar regra de módulo não instalado. O efeito colateral passou despercebido: na medição do PR, **49 das 386 regras (12,7%) ficaram invisíveis** à conferência, entre elas regras de `conversations`, `messages`, `conversation_participants` e as 8 do módulo de honorários.

Numa instalação **com** o módulo de honorários instalado, apagar `honorarios_contratos_delete` do banco passava batido: a atualização imprimia "✓ regras de isolamento conferidas (337 declaradas, todas no lugar)" e seguia. É o desfecho que a conferência existe para impedir — regra de leitura ausente com a tabela de pé faz o banco negar tudo em silêncio, e a tela mostra lista vazia sem erro nenhum.

Agora a leitura é por **comando** (o arquivo é partido em `;`, e não em linhas), então a forma do texto não muda o resultado: regra em uma linha ou em dez é a mesma regra. O filtro por tabela que existe no banco continua igual — instalação **sem** o módulo segue passando, com as 8 regras de honorários fora da lista porque as tabelas delas não existem ali.

Também vale para a recriação: a etapa que recria só as regras que faltam passou a reconhecer o comando partido em duas linhas, então ela de fato recria a regra em vez de não fazer nada em silêncio.

A contagem que a atualização anuncia sobe. O número maior não é regra nova — é regra que já estava no arquivo e não era conferida. Quanto sobe depende dos módulos opcionais instalados: as regras de um módulo só entram na conta quando as tabelas dele existem no banco.

Crédito: @webtecnica.
