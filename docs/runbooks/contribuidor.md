# Contribuidor: preparar uma melhoria para o sistema

Você descreve um defeito ou uma melhoria do sistema. O Contribuidor pesquisa se isso já existe, prepara a mudança, testa e deixa tudo numa pasta. Quem decide enviar é você: ele não abre pull request, não comenta e não manda nada ao projeto.

Ele roda à parte. Não vê o CRM, as conversas, o banco de dados nem as senhas do servidor.

## O que você precisa

- Um servidor x86_64 com Docker 28 ou mais novo, 2,5 GB de memória livre e 10 GB livres no disco na hora de usar.
- Uma chave de API da Anthropic (Claude Code) ou da OpenAI (Codex), criada só para ele e com limite de gasto. Cada pedido gasta dessa chave, até US$ 1 (dá para mudar).

Aqui não dá para usar a sua conta do Claude ou do ChatGPT. Este programa usa o terminal do servidor, e a sua conta não deve ficar ao alcance dele. A chave fica guardada fora dali.

## Usar

No terminal do servidor, na pasta do CRM:

```bash
bash hostgator-setup-kit/contribuidor.sh ligar claude       # ou codex; só na primeira vez
bash hostgator-setup-kit/contribuidor.sh chave              # cole a chave; ela não aparece na tela
bash hostgator-setup-kit/contribuidor.sh preparar pedido.md
```

`pedido.md` é um arquivo de texto com o que você quer mudar. Escreva o que acontece hoje, o que deveria acontecer e como repetir.

Antes de enviar o texto à IA, o comando:

1. mostra o texto inteiro;
2. pergunta os nomes que não podem aparecer, como a sua empresa e seus clientes;
3. procura e-mail, números com cara de telefone, documento, conta ou código postal, de qualquer país, e esses nomes, e para se achar (um nome de até quatro letras só conta quando não está colado a outra letra);
4. diz quanto o pedido pode gastar e como aumentar esse teto;
5. pede que você escreva `sim`.

A procura não acha tudo. Use sempre exemplos inventados. Ela também para em qualquer número de sete algarismos ou mais que não seja data, versão, número redondo (12.000.000) ou valor em dinheiro com os centavos (R$ 12.345.678,90): se não for dado de ninguém, escreva de outro jeito.

## O resultado

Fica em `contribuicoes/1/`, `contribuicoes/2/` e assim por diante:

| Arquivo | O que é |
|---|---|
| `pesquisa.md` | O que foi procurado no GitHub, o que foi lido e a conclusão |
| `mudanca.patch` | A mudança |
| `testes.md` | O que foi testado, com o resultado de cada comando |
| `titulo.txt` | O título da mudança |
| `minuta-do-pr.md` | O texto do pull request |
| `como-abrir.md` | O passo a passo para enviar, se você decidir |

Se o assunto já existe ou já está sendo tratado, só vem `pesquisa.md`. Se for uma falha de segurança, `como-abrir.md` mostra como relatar em particular.

A mudança é recusada, e só a pesquisa fica, quando mexe no que roda sozinho no projeto ou no computador de quem o abre, traz algo com cara de senha ou põe caracteres que não aparecem na tela. Quando mexe em lugares menos comuns, como o banco ou a instalação, ela vem com um aviso em `como-abrir.md`.

Os testes rodados são os da parte que mudou. A suíte inteira, o banco e as telas ficam para o projeto, quando o pull request é aberto.

## Se parar

- **Limite do GitHub:** a consulta pública aceita poucos pedidos por hora. O pedido é interrompido e o que já estava feito não fica guardado. O comando diz a partir de que horas rodar de novo; ele recomeça do início, e gasta outra vez.
- **Atualização em andamento:** ele não começa enquanto o CRM está sendo atualizado. Depois de começar, não segura a atualização do CRM. Só um pedido roda por vez no servidor.
- **Tempo ou gasto:** cada pedido para sozinho em até 1 hora, 300 chamadas à IA ou quando a próxima chamada poderia passar do teto de gasto. Nesse caso, o comando diz quanto já foi gasto. Rodar de novo recomeça do início, e gasta outra vez.
- **Modelo sem preço:** se o programa pedir um modelo de IA fora da lista desta versão, a chamada não é enviada. Atualize o CRM.
- **Conteúdo não aceito:** o programa não pode enviar PDF nem outro documento à IA. Se tentar e não seguir sem ele, o pedido para, e o comando diz isso. Escreva em texto o que importa.
- **Pouco disco:** se o servidor ficar com menos de 4 GB livres, ou se não der para medir, o que estiver rodando é parado e o que tinha sido gravado é apagado. Vale também para ligar e para baixar as peças. Se o programa já tinha entregado, ou se acontecer durante os testes, a mudança fica, com o aviso em `testes.md`.
- **Teste que não termina:** cada teste tem 15 minutos. Passou disso, é parado e aparece como não aprovado.
- **Ctrl+C:** para na hora e apaga as peças do pedido. O que já foi gasto na IA não volta.

## Quanto gasta

```bash
bash hostgator-setup-kit/contribuidor.sh teto        # mostra o teto de cada pedido
bash hostgator-setup-kit/contribuidor.sh teto 2.50   # muda, de 0.50 a 10 dólares
```

O teto começa em US$ 1, que costuma bastar para um pedido pequeno. Um pedido grande, que faz a IA ler muitos arquivos ou escrever muito, pode parar antes disso, com uns US$ 0,70 gastos e sem resultado: a chamada seguinte já poderia passar do teto. Para um pedido assim, use `teto 2` antes de começar.

Se o teto guardado não valer, nenhum pedido começa: o comando pede um novo.

O Claude Code usa o modelo `claude-opus-5-5`, e o Codex, o `gpt-6.1-sol`. Só eles rodam. A conta usa o consumo que o fornecedor declara e a tabela de preços desta versão do CRM. Antes de cada chamada, o comando conta o máximo que ela pode custar, e não a envia se não couber no teto. Quando a resposta cai no meio, conta o máximo autorizado. Por isso o valor mostrado pode ser maior que o cobrado. O valor certo é o do site do fornecedor: mantenha lá o limite da chave.

## Ver e desligar

```bash
bash hostgator-setup-kit/contribuidor.sh situacao
bash hostgator-setup-kit/contribuidor.sh desligar                    # a chave fica guardada
bash hostgator-setup-kit/contribuidor.sh desligar --esquecer-chave   # apaga a chave também
```

`contribuicoes/` nunca é apagada pelo comando.

## Para quem integra

`GET /api/v1/trabalhadores/contribuicoes/{id}/pedido` devolve o arquivo de uma tarefa do tipo `contribuir`: título, pedido, objetivo e critério. Só aceita tarefa criada por uma pessoa, que não dependa de outra, que nenhum trabalhador tenha começado a executar e sem ligação além de configuração do produto; e recusa texto com e-mail, telefone ou documento, pela mesma procura do comando e pelos formatos do país da empresa. `POST /api/v1/trabalhadores/contribuicoes/{id}/resultado` guarda `pesquisa`, `minuta` e `testes` como entrega da tarefa e a conclui. As duas pedem sessão de administrador da empresa e o módulo ligado.
