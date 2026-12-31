---
impacto: capacidade_nova
secao: adicionado
titulo: Trabalhadores, uma equipe de IA que analisa o atendimento e prepara melhorias
---

Trabalhadores é um módulo opcional. Ele traz uma equipe de IA que lê as conversas e os números da empresa, mostra o que encontrou com as conversas que provam e prepara as melhorias. Ela não conversa com clientes, e só muda o que você aprovar ou o que couber no limite que você autorizou antes.

Você pode pedir uma análise, ver o que está atrapalhando o atendimento, comparar o antes e o depois de cada mudança e aprovar tudo ou só uma parte. Antes de aprovar, a tela diz se dá para desfazer aquela mudança. Também dá para repetir um pedido por horário ou quando algo acontece, como um negócio que ficou parado.

O módulo vem desligado. Quem administra o servidor instala em Módulos, e cada empresa liga em Configurações › Configurar trabalhadores, onde a tela mostra o que falta fazer. Os trechos de conversa que a equipe lê são enviados ao fornecedor de IA que você conectar. Quem não instalar não precisa fazer nada, e nada muda no atendimento.

Para usar, o servidor precisa ser x86_64, com 8 GB de memória, 3 GB livres no disco e Docker 28 ou mais novo, e alguém precisa rodar um comando no terminal dele. O uso da IA é pago por você, com a sua conta do programa ou com uma chave de API, e a tela tem limites de execuções e de gasto. O passo a passo está em `docs/runbooks/trabalhadores.md`.

O módulo também traz o Contribuidor, que prepara melhorias para o próprio sistema num espaço separado dos dados da empresa. Ele não envia nada: quem decide é você. O guia está em `docs/runbooks/contribuidor.md`.
