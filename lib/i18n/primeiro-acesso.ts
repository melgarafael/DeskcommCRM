/** O link do primeiro acesso: reenviar por e-mail ou copiar, no painel de quem administra a instalação. */
export const TEXTOS_PRIMEIRO_ACESSO = {
  "Nunca entrou": { es: "Nunca entró", en: "Never signed in", fr: "Jamais connecté" },
  "Reenviar acesso por e-mail": { es: "Reenviar acceso por correo", en: "Resend access by email", fr: "Renvoyer l'accès par e-mail" },
  "Enviar redefinição de senha": { es: "Enviar cambio de contraseña", en: "Send password reset", fr: "Envoyer la réinitialisation du mot de passe" },
  "Copiar link de acesso": { es: "Copiar enlace de acceso", en: "Copy access link", fr: "Copier le lien d'accès" },
  "E-mail enviado. Peça para a pessoa olhar também o spam.": {
    es: "Correo enviado. Pídele a la persona que mire también el spam.",
    en: "Email sent. Ask the person to check spam too.",
    fr: "E-mail envoyé. Demandez à la personne de regarder aussi dans les spams.",
  },
  "Não foi possível reenviar o acesso": { es: "No se pudo reenviar el acceso", en: "Couldn't resend the access", fr: "Impossible de renvoyer l'accès" },
  "Mande só para a própria pessoa: quem abrir este link cria a senha e entra na conta. Vale 30 dias e deixa de funcionar quando a senha é criada.": {
    es: "Envíalo solo a esa persona: quien abra este enlace crea la contraseña y entra a la cuenta. Vale 30 días y deja de funcionar cuando la contraseña se crea.",
    en: "Send it only to that person: whoever opens this link creates the password and enters the account. It lasts 30 days and stops working once the password is created.",
    fr: "Envoyez-le uniquement à cette personne : quiconque ouvre ce lien crée le mot de passe et entre dans le compte. Il est valable 30 jours et cesse de fonctionner dès que le mot de passe est créé.",
  },
  "Não deu para copiar. Selecione o link e copie à mão.": {
    es: "No se pudo copiar. Selecciona el enlace y cópialo a mano.",
    en: "Couldn't copy. Select the link and copy it by hand.",
    fr: "Impossible de copier. Sélectionnez le lien et copiez-le à la main.",
  },
  // As recusas da rota de reenvio, que o painel mostra embaixo do aviso.
  "Membro sem acesso ativo neste tenant.": { es: "Esta persona no tiene acceso activo en esta empresa.", en: "This person has no active access to this company.", fr: "Cette personne n'a pas d'accès actif à cette entreprise." },
  "O acesso de um administrador da plataforma só é recuperado por ele mesmo.": {
    es: "El acceso de un administrador de la plataforma solo lo recupera esa misma persona.",
    en: "A platform administrator's access can only be recovered by that person.",
    fr: "L'accès d'un administrateur de la plateforme ne peut être récupéré que par lui-même.",
  },
  "Esta pessoa já criou a senha: mande a redefinição para o e-mail dela.": {
    es: "Esta persona ya creó su contraseña: envía el cambio a su correo.",
    en: "This person already has a password: send the reset to their email.",
    fr: "Cette personne a déjà un mot de passe : envoyez la réinitialisation à son e-mail.",
  },
  "Já saíram vários e-mails para esta pessoa. Tente de novo em uma hora.": {
    es: "Ya salieron varios correos para esta persona. Intenta de nuevo en una hora.",
    en: "Several emails have already gone out to this person. Try again in an hour.",
    fr: "Plusieurs e-mails sont déjà partis pour cette personne. Réessayez dans une heure.",
  },
  "O e-mail não saiu. Confira o envio de e-mail da instalação.": {
    es: "El correo no salió. Revisa el envío de correo de la instalación.",
    en: "The email didn't go out. Check the installation's email sending.",
    fr: "L'e-mail n'est pas parti. Vérifiez l'envoi d'e-mails de l'installation.",
  },
  "Não foi possível enviar o acesso agora.": { es: "No se pudo enviar el acceso ahora.", en: "Couldn't send the access right now.", fr: "Impossible d'envoyer l'accès pour le moment." },
} as const;
