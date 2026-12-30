# Grave ou escreva sobre o DeskcommCRM

Você ensina o DeskcommCRM em vídeo ou em texto? Esta página reúne o que o projeto oferece
a quem faz isso: um roteiro pronto, uma descrição pronta, as regras de uso do nome e da
logo, e uma vitrine onde o seu conteúdo pode aparecer. Sem taxa, sem contrato, sem
exclusividade.

O que o projeto **não** faz: pagar em dinheiro, ou prometer que gravar sobre ele dá
dinheiro. A conta honesta está logo abaixo.

## A conta honesta

Quem indica uma VPS (servidor) da HostGator pode receber uma comissão. Os números abaixo
estão nos termos do programa de afiliados, lidos em 21/12/2026. Podem mudar sem aviso:
**confira na fonte antes de contar com eles** — [termos do programa](https://www.hostgator.com.br/termos-afiliados).

- O programa é **só para pessoa jurídica**: exige CNPJ e nota fiscal de serviço emitida por
  CNPJ. Nota de CPF não é aceita.
- A comissão é de R$ 70 por indicação aprovada no mês, nas primeiras cinco, e sobe até
  R$ 175 por indicação com mais de 21 no mês.
- O pagamento tem mínimo de R$ 200. Com R$ 70 por indicação, são três indicações aprovadas
  para chegar lá. Os termos dizem o que acontece com o saldo abaixo do mínimo.
- Cada indicação fica pendente de 70 a 100 dias antes de ser aprovada.

Na prática: para um canal pequeno, a comissão é um bônus, e não paga a gravação. O que
costuma pagar é o **seu serviço**: instalar o DeskcommCRM para quem não quer instalar, dar
suporte, ensinar, entregar o sistema com a sua marca. A licença MIT permite, e o guia
[Instalar para clientes](white-label.md) explica como.

Qualquer hospedagem vale. Quem indica outra hospedagem entra na vitrine do mesmo
jeito. O projeto recomenda a HostGator porque o [kit de instalação](../hostgator-setup-kit/README.md)
foi feito e testado para ela, e não exclui ninguém.

## Roteiro de 10 minutos: do zero ao WhatsApp respondendo

Grave enquanto instala. Os passos abaixo seguem o [README](../README.md) e o
[kit de instalação](../hostgator-setup-kit/README.md); se o comando mudar lá, vale o que
está lá.

| Tempo | O que mostrar |
|---|---|
| 0:00 a 0:45 | **O resultado primeiro:** o agente respondendo no WhatsApp e o contato aparecendo no funil. Uma frase: "CRM com IA no WhatsApp, open source, no seu servidor, sem mensalidade de software". |
| 0:45 a 1:30 | **O que você precisa:** uma VPS com 4 GB de RAM (o recomendado), um domínio apontado para o IP dela e uma chave de IA (OpenRouter, Anthropic ou OpenAI). **Diga a versão que você está gravando.** |
| 1:30 a 4:00 | **Instalar.** Entre na VPS com `ssh`, depois `git clone https://github.com/melgarafael/DeskcommCRM.git`, `cd DeskcommCRM` e `bash hostgator-setup-kit/install.sh`. Termine na tela "Instalação concluída!". A instalação real é mais longa que dois minutos e meio: acelere ou corte, e diga que cortou. |
| 4:00 a 5:30 | **Conectar o WhatsApp.** No onboarding, escaneie o QR code. A dica da própria tela final: deixe o WhatsApp aberto em Configurações › Aparelhos conectados antes, porque o QR vale poucos minutos. |
| 5:30 a 7:30 | **Publicar o agente.** Em **Agentes**, crie e publique um agente; mande uma mensagem de outro celular e mostre a resposta. |
| 7:30 a 8:30 | **O contato no funil.** Em **Funis**, mostre o contato andando entre as etapas. |
| 8:30 a 9:15 | **Opcional, para quem revende:** `/admin/marca`, para trocar nome, cor e logo. |
| 9:15 a 10:00 | **Fechamento:** onde aprender cada tela ([curso](https://deskcomm.com.br/curso)), onde ver o que mudou desde a sua gravação ([releases](https://github.com/melgarafael/DeskcommCRM/releases)), o seu serviço e os seus links, declarados. |

**O vídeo envelhece, e tudo bem.** O projeto lança versão com muita frequência, e a tela muda.
Três hábitos baratos mantêm o seu vídeo honesto:

1. **Diga a versão e a data** no vídeo e na descrição ("gravado na v1.166, em dezembro de 2026").
2. **Grave o que muda pouco:** instalar, conectar o WhatsApp, publicar o agente, ver o contato
   no funil. O detalhe de cada tela fica para o curso, que acompanha o produto.
3. **Aponte para onde ver o que mudou:** a [página de releases](https://github.com/melgarafael/DeskcommCRM/releases).

## Descrição pronta

Copie, troque o que está entre colchetes e apague o que não usar.

```text
Neste vídeo eu instalo o DeskcommCRM, um CRM open source com agentes de IA para WhatsApp,
numa VPS, e coloco o agente para responder.

Gravado na versão [vX.Y], em [mês/ano]. O DeskcommCRM atualiza com frequência; o que mudou
desde então: https://github.com/melgarafael/DeskcommCRM/releases

Passo a passo de cada tela, sempre atualizado: https://deskcomm.com.br/curso
Código aberto (licença MIT): https://github.com/melgarafael/DeskcommCRM

[se tiver link de afiliado]
PUBLICIDADE: o link abaixo é de afiliado. Se você contratar por ele, eu recebo uma comissão.
VPS: [seu link]

[se você instala para os outros]
Quer que eu instale para você? [seu contato]

O DeskcommCRM é um projeto independente de código aberto. Este canal não fala em nome dele.
```

## Publicidade: declare

Link de afiliado, de indicação ou de qualquer parceiro que te paga é **publicidade**, e
quem assiste precisa saber.

- Escreva perto do link, na descrição (a frase-modelo está acima).
- **Diga também no vídeo**, em voz alta, antes de mostrar a contratação. Modelo: "o link na
  descrição é de afiliado: se você contratar por ele, eu recebo uma comissão".
- No YouTube, se houver patrocínio ou outra relação comercial, marque "Meu vídeo contém
  promoção paga" (Studio › Detalhes › Mais opções). [Regra do YouTube](https://support.google.com/youtube/answer/154235).
- O projeto faz o mesmo: o link da HostGator no [README](../README.md) está marcado como link
  de afiliado.

Isto não é orientação jurídica. Em dúvida, consulte quem cuida do seu CNPJ.

## Uso do nome e da logo

O código é aberto, com licença MIT. Para o nome e a logo do DeskcommCRM, o combinado é este. Você pode:

- usar o nome e as logos de [`docs/brand`](brand/README.md) para falar do projeto, em
  miniatura, vídeo, texto e apresentação;
- dizer que o seu serviço é "instalação do DeskcommCRM" ou "baseado no DeskcommCRM (open source)".

O que pedimos que você não faça:

- se apresentar como o projeto oficial, nem como parceiro oficial dele;
- prometer ganho de dinheiro em nome do projeto.

Quer vender o sistema com a **sua** marca? É a marca própria, que troca nome, cor e logo
para os seus clientes. Siga o [guia de revenda](white-label.md).

## Vitrine: vídeos e textos da comunidade

Conteúdo de quem não é do projeto, do mais recente para o mais antigo. Falta o seu? Veja
abaixo como enviar.

| Conteúdo | Autor | Idioma | Tipo | Gravado na versão |
|---|---|---|---|---|
| [CRM + WhatsApp + IA + Estoque + Financeiro + Automações - PARTE 4](https://www.youtube.com/watch?v=YUEzYGTwpVI) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.142.0 |
| [Como Implementar e Revender o DeskcommCRM: 12 Pontos Técnicos](https://www.youtube.com/watch?v=0TmLt40VAQ0) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.141.0 |
| [CRM + IA + Estoque + Financeiro + Marketing GRATUITO na Sua VPS \| DeskcommCRM Parte 3](https://www.youtube.com/watch?v=BK6otoBRw9A) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.134.0 |
| [CRM de WhatsApp Grátis com Agente de IA (Tour pelo DeskcommCRM)](https://www.youtube.com/watch?v=_wH99P4CDbk) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Visão geral | v1.129.0 |
| [Configurando IA avançada no DeskcommCRM: transferência, rodízio e filas no WhatsApp](https://www.youtube.com/watch?v=3ikOg22v1Gs) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.128.0 |
| [Qual VPS da Hostinger escolher para o DeskcommCRM? 4 GB ou 8 GB?](https://www.youtube.com/watch?v=VM8RIZrcfVM) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.128.0 |
| [Como Instalar um CRM Grátis com WhatsApp e IA na Sua VPS (DeskcommCRM na Hostinger) PARTE 3](https://www.youtube.com/watch?v=1a6vwsCQFk0) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.126.0 |
| [Agente de IA no WhatsApp: Funil CRM e Configuração Completa \| DeskcommCRM Parte 4](https://www.youtube.com/watch?v=NDjs6mUX6nk) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.126.0 |
| [Como Instalar um CRM Grátis com WhatsApp e IA na Sua VPS (DeskcommCRM na Hostinger) PARTE 2](https://www.youtube.com/watch?v=d2wgamwEfvk) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.126.0 |
| [Como Instalar o DeskcommCRM Gratuito \| Parte 1: VPS e Domínio](https://www.youtube.com/watch?v=dksso7zrEoo) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.125.0 |
| [DeskcommCRM: CRM Grátis para WhatsApp Sem Termo Técnico](https://www.youtube.com/watch?v=OF8WZF0SUz8) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Visão geral | v1.124.0 |
| [Como Rastrear Leads da Meta e do Google no CRM \| DeskcommCRM Passo a Passo](https://www.youtube.com/watch?v=Yz_nrCWf6X0) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Tutorial | v1.116.0 |
| [DeskcommCRM Ainda melhor na versão nova: testei os 7 pontos](https://www.youtube.com/watch?v=FhAAKOzV-pQ) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Análise | v1.109.0 |
| [DeskcommCRM: CRM Grátis para WhatsApp com IA Vale a Pena?](https://www.youtube.com/watch?v=3eM6RU6CDPw) | [CRM com Marcos](https://www.youtube.com/channel/UC92smn7BZO58nGOcI-oulAg) | Português | Análise | v1.88.0 |
| [DeskcommCRM GitHub Setup Guide: Self-Hosted WhatsApp AI Sales Without SaaS Fees](https://www.youtube.com/watch?v=PhCAfy0oUYk) | [Alex Hitt](https://www.youtube.com/channel/UCKhKnxp8JhHu1FsbyZYxqwg) | Inglês | Tutorial | v1.30.0 |
| [DeskcommCRM: Open-Source WhatsApp CRM Full Setup Guide](https://www.youtube.com/watch?v=lrmJ_zDpqyg) | [CLI Stack](https://www.youtube.com/channel/UC8oGJUnTu5_-byJPdntiQsQ) | Inglês | Tutorial | v1.19.0 |

A coluna de versão traz a que estava publicada no dia do vídeo; o autor pode ter gravado numa
anterior. Você é o autor e a versão está errada? Mande a correção pelo mesmo caminho do envio.

**Para entrar**, o conteúdo precisa:

- ensinar a usar o DeskcommCRM;
- estar publicado, com link que abre;
- declarar o link de afiliado, se tiver um.

**Como enviar:** abra uma [Discussion em Show and tell](https://github.com/melgarafael/DeskcommCRM/discussions/new?category=show-and-tell)
com o link, ou mande um pull request que acrescente uma linha na tabela acima.

**Para sair**, qualquer um destes motivos:

- conteúdo enganoso;
- promessa de ganho de dinheiro;
- link quebrado.

A vitrine lista o conteúdo, não o link de afiliado de quem o fez.

## Quem instala para os outros

Instala o DeskcommCRM para clientes e quer encontrar mais? Precisa de alguém que instale
para você? A [Comunidade Deskcomm](https://deskcomm.automatiklabs.com.br) é gratuita e tem
uma área chamada **Parceria**, onde quem implementa encontra quem precisa. É lá que as duas
pontas se encontram, e não aqui.

O projeto **não garante nem responde pelo serviço de terceiros**. Combine preço, prazo e
suporte direto com quem for contratar.

## O que o projeto oferece a quem grava

- A vitrine acima.
- Este roteiro e esta descrição prontos.
- Um lugar para tirar dúvida: [Discussions › Q&A](https://github.com/melgarafael/DeskcommCRM/discussions/categories/q-a).

É só isso, por enquanto. O projeto não pede nada em troca.
