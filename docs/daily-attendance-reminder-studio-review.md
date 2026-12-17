# Relance d’émargement : validation Studio (brouillon)
  
Ce lot n'envoie aucun e-mail et n'installe aucun déclencheur. La route est fermée
par défaut et son lien dans la fiche de session reste caché tant que le
commutateur Studio et le secret serveur ne sont pas configurés. Elle dépend du
registre serveur de la PR Vitrine #531. Ne pas appliquer les migrations en
production avant la recette conjointe.

1. Un producteur Selen authentifié doit préparer l'aperçu à partir de la session,
   du créneau et d'une identité revérifiée. Il n'écrit que le destinataire, le sujet,
   le texte au lien masqué et l'empreinte du brouillon réel, qui doit inclure son
   lien exact. L'aperçu est immuable et expire après 30 minutes. Mettre en place
   la suppression des aperçus expirés avant l'activation.
2. Le lien Studio est `/agent/daily/session-dossiers/{session}/relances/accord?revision={id}`.
   Seul le compte propriétaire, dans son périmètre Daily, peut le lire et valider.
   La configuration exige un commutateur dédié et un secret serveur de signature.
   Le navigateur ne fournit jamais un acteur, du HTML, un jeton de portail, un
   destinataire ou une empreinte d'envoi.
3. Le formulaire ne fait qu'enregistrer l'accord. L'envoyeur doit toujours
   reconstruire le courrier, s'assurer que la date d'activation et les preuves
   courantes autorisent la relance, vérifier l'accord exact dans la réservation,
   utiliser l'adresse Selen et conserver la preuve de prise en charge.
   Aucun e-mail de démonstration ni activation sur des dossiers réels.
