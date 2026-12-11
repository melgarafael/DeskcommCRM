---
impacto: nada_mudou
secao: corrigido
titulo: Provedores mostra de qual provedor vem o modelo padrão gravado
---

Em Provedores de IA › Modelo padrão, a caixa **Provedor** abria EM BRANCO quando o padrão gravado da organização era um provedor que esta instalação não oferece mais — o caso comum é a assinatura do ChatGPT com o módulo `login_codex` desligado (por exemplo, desligado depois de salvar). O campo **Modelo** mostrava o modelo salvo, com o aviso de que o catálogo do provedor ainda não foi baixado, e nada dizia de qual provedor ele vinha: quem administra não percebia que o padrão era a assinatura, e é isso que explica os pontos de segundo plano (ouvir áudio, ver imagem) ficarem sem credencial utilizável.

Agora a caixa mostra o provedor gravado pelo próprio nome, mesmo quando ele não está entre as opções da instalação — e um id que o sistema não conhece aparece como está, nunca em branco. O cartão de cada ponto usa a mesma regra.

A lista de opções passou a ser montada por uma função só, compartilhada com o passo "O cérebro dele" do onboarding, que já tratava o caso. Nada muda no que está gravado, e o valor que a instalação não oferece continua não sendo gravável: o aviso e a recusa da rota são os mesmos de antes.

Crédito: @webtecnica.
