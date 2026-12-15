---
impacto: nada_mudou
secao: corrigido
titulo: Um e-mail de exemplo inventado pelo agente não impede mais a marcação na agenda
---

Alguns modelos preenchem todo campo opcional, mesmo sem ter o dado, e punham no convidado do compromisso um endereço de exemplo, como `paulo@example.com`. A marcação era recusada antes de reservar, o agente tentava de novo com o mesmo endereço, e o turno acabava sem compromisso e sem erro em lugar nenhum. Agora um endereço de domínio reservado para exemplo (`example.com`, `example.org`, `example.net` e os finais `.test`, `.example` e `.invalid`) num campo de e-mail opcional é tratado como "sem convidado", e o compromisso é marcado. Endereço de domínio real, inclusive `example.com.br`, segue como antes, e o texto vazio em outros campos (como "vazio apaga o local que o tipo sugeriu") também.

Contribuição de @tadatrolai (#6345), a partir do relato na #6253.
