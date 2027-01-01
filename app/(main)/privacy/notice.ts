import type { Locale } from "@/i18n/config";

type Notice = {
  choice: [string, string, string];
  rights: string;
  sections: [string, string][];
};

export const notice: Record<Locale, Notice> = {
  sr: {
    choice: ["Dozvoli statistiku na ovom uređaju", "Isključeno u pregledaču.", "Izbor važi do ponovnog učitavanja stranice."],
    rights: "Prava i pritužbe Povereniku",
    sections: [
      ["Na tvom uređaju", "Događaje možeš da pregledaš bez naloga. Kolačići i memorija pregledača pamte grad, jezik, temu, interesovanja i planove. Pri prijavi povezujemo sačuvane događaje gosta sa nalogom. Ako obrišeš podatke sajta, možeš izgubiti planove koji postoje samo na uređaju."],
      ["Profil i deljenje", "Clerk obrađuje prijavu, imejl, sliku i opis profila. Event Zeka čuva korisničko ime, praćenja, sačuvane događaje i izbor privatnosti u bazi Convex. Slika i opis su za tvoj prikaz. Kada uključiš deljenje profila, član koji zna tvoje tačno korisničko ime može da ga otvori i prati. Posebno biraš da li prikazuješ mesta ili događaje. Deljenje možeš da isključiš u „Uredi profil“."],
      ["Planovi sa ekipom", "Kad deliš svoj plan, unapred je izabrano „Sa izmenama“. Za prikaz bez uređivanja izaberi „Samo za gledanje“. Link za pregled ličnog plana čuva tadašnji izbor događaja u samom linku, bez kasnijih izmena. Svako ko dobije link za uređivanje može da menja plan, glasa i vidi aktivne prijave. Link za pregled ne prikazuje prijave. Ako uključiš deljenje dolaska, ekipa vidi nadimak i izabranu stanicu do tri sata. Zajednički plan sa glasovima ističe sedam dana nakon izlaska. Poziv prosledi samo ljudima kojima veruješ."],
      ["Lokacija i spoljni servisi", "Uz dozvolu uređaja koristimo lokaciju za mesta u blizini i šaljemo koordinate našem servisu za računanje rute. GPS se ne deli sa ekipom. Dozvolu možeš da povučeš u pregledaču. Mape, Google Maps, Instagram i Yandex Go primaju podatke o zahtevu, uključujući odredište kada otvoriš navigaciju. Primenjuju svoja pravila privatnosti."],
      ["Statistika poseta", "Radi poboljšanja aplikacije merimo posete javnim stranicama, klikove i brzinu odziva. Beležimo nasumične identifikatore, izvor posete, tip uređaja, pregledač, operativni sistem i državu procenjenu iz IP adrese. Identifikator posetioca na uređaju traje do 365 dana. Evidencija poseta čuva se do 400 dana. Poštujemo Do Not Track i Global Privacy Control."],
      ["Kontakt i tvoji podaci", "Za pristup, ispravku, brisanje podataka ili prigovor javi se timu Event Zeka privatnom porukom na Instagramu. Ne šalji lozinke, kodove za prijavu ni pozivnice. Možeš da se obratiš i Povereniku za informacije od javnog značaja i zaštitu podataka o ličnosti."],
    ],
  },
  en: {
    choice: ["Allow analytics on this device", "Disabled by your browser.", "Your choice lasts until you reload."],
    rights: "Rights and complaints in Serbia",
    sections: [
      ["On your device", "Browse without an account. Cookies and browser storage remember your city, language, theme, interests and plans. On sign-in we link guest bookmarks to your account. Clearing site data may remove plans saved only on this device."],
      ["Profile and sharing", "Clerk handles sign-in, email, photo and bio. Event Zeka stores your username, follows, bookmarks and visibility settings in Convex. Only your own profile view shows your photo and bio. If you enable sharing, members who know your exact username can open and follow your profile. Choose separately whether to show places and events. Turn off sharing in Edit profile."],
      ["Group plans", "When you share your plan, “Can edit” is selected by default. You can switch to “View only”. A personal view-only link contains a snapshot of the selected events and excludes later changes. Anyone with the edit link can change the plan, vote and see active check-ins. The view link hides check-ins. If you share your arrival, your nickname and chosen stop are visible for up to three hours. Shared plans and votes expire seven days after the outing. Only send invitations to people you trust."],
      ["Location and other services", "With device permission we use your location to find nearby places and send coordinates to our routing service. Your group never receives your GPS position. Revoke permission in your browser. Map providers, Google Maps, Instagram and Yandex Go receive request details, including the destination when you open directions. Their privacy policies apply."],
      ["Analytics", "To improve the app we measure visits to public pages, clicks and response times. We use random identifiers, referral source, device type, browser, operating system and country estimated from your IP address. The device visitor ID lasts up to 365 days. Visit records are retained for up to 400 days. We respect Do Not Track and Global Privacy Control."],
      ["Contact and rights", "To request access, correction or deletion, or to object, message Event Zeka privately on Instagram. Never send passwords, login codes or invitations. You can also contact the Serbian Commissioner for Information of Public Importance and Personal Data Protection."],
    ],
  },
  de: {
    choice: ["Statistik auf diesem Gerät erlauben", "Im Browser deaktiviert.", "Die Auswahl gilt bis zum Neuladen."],
    rights: "Rechte und Beschwerden in Serbien",
    sections: [
      ["Auf deinem Gerät", "Stöbere ohne Konto. Cookies und Browserspeicher merken sich Stadt, Sprache, Design, Interessen und Pläne. Bei der Anmeldung werden gespeicherte Veranstaltungen mit deinem Konto verknüpft. Beim Löschen der Websitedaten gehen rein lokale Pläne verloren."],
      ["Profil und Freigabe", "Clerk verwaltet Anmeldung, E-Mail, Bild und Bio. Event Zeka speichert Benutzernamen, Abos, Lesezeichen und Freigaben in Convex. Bild und Bio siehst nur du in deinem Profil. Nach der Freigabe können Mitglieder mit deinem genauen Benutzernamen dein Profil aufrufen und ihm folgen. Orte und Veranstaltungen gibst du einzeln frei. Ändere dies unter „Profil bearbeiten“."],
      ["Gemeinsame Pläne", "Beim Teilen deines Plans ist die Bearbeitung voreingestellt. Du kannst stattdessen einen Leselink wählen. Ein persönlicher Leselink enthält nur die aktuelle Auswahl ohne spätere Änderungen. Wer den Bearbeitungslink hat, kann Änderungen vornehmen, abstimmen und aktive Check-ins sehen. Der Leselink zeigt keine Check-ins. Bei Freigabe sieht die Gruppe deinen Spitznamen und die Station bis zu drei Stunden. Plan und Stimmen verfallen sieben Tage nach dem Ausflug. Teile Einladungen nur mit vertrauten Personen."],
      ["Standort und Dienste", "Mit deiner Erlaubnis finden wir Orte in der Nähe und senden Koordinaten an unseren Routendienst. Deine Gruppe erhält keinen GPS-Standort. Widerruf im Browser möglich. Kartenanbieter, Google Maps, Instagram und Yandex Go erhalten Anfragedaten, bei der Navigation auch das Ziel. Ihre Datenschutzregeln gelten."],
      ["Statistik", "Zur Verbesserung messen wir öffentliche Seitenaufrufe, Klicks und Antwortzeiten mit zufälligen Kennungen, Herkunft, Gerätetyp und dem aus der IP geschätzten Land. Die Besucherkennung bleibt bis zu 365 Tage, Besuchsdaten bis zu 400 Tage. Wir beachten Do Not Track und Global Privacy Control."],
      ["Kontakt und Rechte", "Für Auskunft, Berichtigung, Löschung oder Widerspruch schreibe Event Zeka privat auf Instagram. Sende keine Passwörter, Anmeldecodes oder Einladungen. Du kannst dich auch an die serbische Datenschutzbehörde wenden."],
    ],
  },
  ru: {
    choice: ["Разрешить статистику на устройстве", "Отключено в браузере.", "Выбор действует до перезагрузки страницы."],
    rights: "Права и жалобы в Сербии",
    sections: [
      ["На устройстве", "События доступны без регистрации. Файлы cookie и хранилище браузера запоминают город, язык, тему, интересы и планы. При входе мы добавляем гостевые закладки в аккаунт. Очистка данных сайта может удалить локальные планы."],
      ["Профиль и доступ", "Clerk обрабатывает вход, почту, фото и описание. Event Zeka хранит имя пользователя, подписки, закладки и настройки в Convex. Фото и описание видны только в вашем профиле для вас. Если вы откроете профиль, участники с точным именем пользователя смогут найти его и подписаться. Доступ к местам и событиям настраивается отдельно в редакторе профиля."],
      ["Совместные планы", "При отправке плана по умолчанию разрешено редактирование. Можно выбрать только просмотр. Личная ссылка для просмотра содержит только выбранные события без последующих изменений. Все со ссылкой для редактирования могут менять план, голосовать и видеть активные отметки. Ссылка для просмотра их скрывает. Если поделиться прибытием, группа увидит псевдоним и остановку до трёх часов. План и голоса истекают через семь дней после встречи. Делитесь ссылкой только с теми, кому доверяете."],
      ["Геолокация и сервисы", "С вашего разрешения мы ищем места рядом и отправляем координаты нашему сервису маршрутов. Группа не видит GPS. Разрешение можно отозвать в браузере. Картографические сервисы, Google Maps, Instagram и Яндекс Go получают данные запроса, включая пункт назначения при навигации. Действуют их правила конфиденциальности."],
      ["Статистика", "Для улучшения приложения мы измеряем просмотры публичных страниц, нажатия и время отклика. Используем случайные идентификаторы, источник перехода, тип устройства и страну по IP. Идентификатор посетителя хранится до 365 дней, записи посещений до 400 дней. Мы учитываем Do Not Track и Global Privacy Control."],
      ["Ваши права", "Для доступа, исправления, удаления данных или возражения напишите Event Zeka в личные сообщения Instagram. Не присылайте пароли, коды или приглашения. Можно также обратиться к уполномоченному по защите данных Сербии."],
    ],
  },
  fr: {
    choice: ["Autoriser les statistiques sur cet appareil", "Désactivé par le navigateur.", "Choix valable jusqu’au rechargement."],
    rights: "Droits et réclamations en Serbie",
    sections: [
      ["Sur votre appareil", "Vous pouvez consulter les événements sans compte. Les cookies et le navigateur gardent la ville, la langue, le thème, les intérêts et les sorties. À la connexion, vos favoris sont associés au compte. Effacer les données du site peut supprimer les sorties enregistrées uniquement sur cet appareil."],
      ["Profil et partage", "Clerk gère la connexion, l’adresse e-mail, la photo et la bio. Event Zeka conserve votre pseudo, vos abonnements, vos favoris et vos préférences dans Convex. La photo et la bio sont réservées à votre propre vue. Si vous activez le partage, les membres connaissant votre pseudo exact peuvent consulter et suivre votre profil. Gérez séparément les lieux et les événements dans les paramètres du profil."],
      ["Sorties en groupe", "Par défaut, le partage de votre sortie autorise les modifications. Vous pouvez choisir la lecture seule. Le lien de lecture personnel conserve les événements sélectionnés sans les changements ultérieurs. Le lien de modification permet de modifier la sortie, de voter et de voir les présences. Le lien de lecture masque les présences. Si vous signalez votre arrivée au groupe, votre pseudo et votre étape restent visibles trois heures au maximum. Le plan et les votes expirent sept jours après la sortie. Réservez les invitations aux personnes de confiance."],
      ["Position et services", "Avec votre autorisation, nous trouvons les lieux proches et envoyons vos coordonnées à notre service de calcul d’itinéraire. Le groupe ne reçoit pas votre position GPS. Retirez l’autorisation dans le navigateur. Les fournisseurs de cartes, Google Maps, Instagram et Yandex Go reçoivent les données de requête, dont la destination en cas de guidage. Leurs politiques s’appliquent."],
      ["Statistiques", "Pour améliorer le service, nous mesurons les visites publiques, les clics et le temps de réponse avec des identifiants aléatoires, la provenance, le type d’appareil et le pays estimé par IP. L’identifiant local dure jusqu’à 365 jours et les visites sont conservées jusqu’à 400 jours. Nous respectons Do Not Track et Global Privacy Control."],
      ["Contact et droits", "Pour accéder aux données, les rectifier, les supprimer ou vous opposer au traitement, écrivez à Event Zeka en privé sur Instagram. Ne transmettez ni mots de passe, ni codes, ni invitations. Vous pouvez saisir l’autorité serbe de protection des données."],
    ],
  },
  es: {
    choice: ["Permitir estadísticas en este dispositivo", "El navegador lo ha desactivado.", "La elección dura hasta que recargues."],
    rights: "Derechos y reclamaciones en Serbia",
    sections: [
      ["En tu dispositivo", "Puedes explorar eventos sin cuenta. Las cookies y el navegador recuerdan la ciudad, el idioma, el tema, los intereses y los planes. Al iniciar sesión asociamos los eventos guardados a tu cuenta. Borrar los datos del sitio puede eliminar los planes que solo están en el dispositivo."],
      ["Perfil y visibilidad", "Clerk gestiona el inicio de sesión, correo, foto y biografía. Event Zeka guarda el usuario, las cuentas y lugares que sigues, los favoritos y tus preferencias en Convex. La foto y la biografía solo se muestran en tu vista personal. Si compartes el perfil, los miembros que conozcan tu usuario exacto pueden verlo y seguirte. Controla lugares y eventos por separado al editar el perfil."],
      ["Planes en grupo", "Al compartir tu plan, la edición está activada de forma predeterminada. Puedes elegir solo lectura. El enlace personal de lectura solo incluye la selección actual de eventos. Cualquiera con el enlace de edición puede modificar el plan, votar y ver las llegadas activas. El enlace de lectura las oculta. Si compartes tu llegada, el grupo verá tu apodo y parada durante tres horas como máximo. El plan y los votos caducan siete días después de la salida. Invita solo a personas de confianza."],
      ["Ubicación y servicios", "Con tu permiso buscamos lugares cercanos y enviamos las coordenadas al servicio de rutas. El grupo no recibe tu GPS. Puedes retirar el permiso en el navegador. Los mapas, Google Maps, Instagram y Yandex Go reciben datos de la solicitud, incluido el destino al abrir la navegación. Se aplican sus políticas."],
      ["Estadísticas", "Para mejorar la aplicación medimos visitas públicas, clics y tiempos de respuesta con identificadores aleatorios, procedencia, tipo de dispositivo y país estimado por IP. El identificador local dura hasta 365 días y los registros de visitas hasta 400 días. Respetamos Do Not Track y Global Privacy Control."],
      ["Contacto y derechos", "Para solicitar acceso, rectificación o eliminación u oponerte al tratamiento, escribe a Event Zeka por mensaje privado en Instagram. No envíes contraseñas, códigos ni invitaciones. También puedes acudir a la autoridad serbia de protección de datos."],
    ],
  },
  it: {
    choice: ["Consenti statistiche su questo dispositivo", "Disattivato dal browser.", "La scelta vale fino al prossimo caricamento."],
    rights: "Diritti e reclami in Serbia",
    sections: [
      ["Sul dispositivo", "Puoi esplorare gli eventi senza account. Cookie e memoria del browser ricordano città, lingua, tema, interessi e programmi. Quando accedi associamo gli eventi salvati al tuo account. Cancellando i dati del sito puoi perdere i programmi salvati solo sul dispositivo."],
      ["Profilo e condivisione", "Clerk gestisce accesso, email, foto e biografia. Event Zeka conserva nome utente, profili e locali seguiti, preferiti e impostazioni in Convex. Foto e biografia compaiono solo nella tua vista personale. Se condividi il profilo, chi conosce il nome utente esatto e ha un profilo può aprirlo e seguirti. Scegli separatamente locali ed eventi modificando il profilo."],
      ["Programmi di gruppo", "Quando condividi il programma, la modifica è attiva per impostazione predefinita. Puoi scegliere la sola lettura. Il link personale di sola lettura contiene gli eventi scelti senza le modifiche successive. Chiunque abbia il link di modifica può cambiare il programma, votare e vedere gli arrivi attivi. Il link di lettura nasconde gli arrivi. Se condividi il tuo arrivo, il gruppo vede soprannome e tappa fino a tre ore. Il programma e i voti scadono sette giorni dopo l’uscita. Invita solo persone di fiducia."],
      ["Posizione e servizi", "Con il tuo permesso cerchiamo locali vicini e inviamo le coordinate al servizio di calcolo del percorso. Il gruppo non riceve la tua posizione GPS. Puoi revocare il permesso dal browser. I servizi di mappe, Google Maps, Instagram e Yandex Go ricevono dati della richiesta, inclusa la destinazione quando avvii la navigazione. Si applicano le rispettive informative."],
      ["Statistiche", "Per migliorare il servizio misuriamo visite pubbliche, clic e tempi di risposta. Usiamo identificativi casuali, provenienza, tipo di dispositivo e paese stimato dall’IP. L’identificativo locale dura fino a 365 giorni e i dati sulle visite fino a 400 giorni. Rispettiamo Do Not Track e Global Privacy Control."],
      ["Contatti e diritti", "Per accesso, rettifica, cancellazione o opposizione scrivi a Event Zeka in privato su Instagram. Non inviare password, codici o inviti. Puoi anche rivolgerti all’autorità serba per la protezione dei dati."],
    ],
  },
};
