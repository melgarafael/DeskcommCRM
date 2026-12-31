---
impacto: nada_mudou
secao: corrigido
titulo: A atualização deixa de culpar só a rede quando a versão nova ainda não tem imagens publicadas
---

Nos minutos logo depois de uma versão sair, as imagens dela ainda estão sendo publicadas. Quem rodava o `update.sh` nesse intervalo recebia "não consegui falar com o registro de imagens (DNS/rede)", numa VPS com a rede boa. A partir da próxima atualização feita já nesta versão, a recusa nomeia as duas causas possíveis (rede, ou a versão ainda sem nenhuma imagem publicada) e pede para tentar de novo em alguns minutos, o mesmo diagnóstico que o `install.sh` já dava. A recusa continua vindo antes de qualquer mudança, e a versão atual segue no ar. Nada a fazer do seu lado.

Contribuição de @lwy785050-blip.
