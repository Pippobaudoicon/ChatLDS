/**
 * What's new, newest first: the /novita page and `GET /api/whats-new` for the apps.
 * When to add one: docs/PROJECT_INFO.md, "Novità". Never change a published `id` or `date`.
 */
export interface WhatsNewItem {
  id: string;
  date: string; // YYYY-MM-DD, when it reached users
  on: "web" | "app" | "both"; // where it can be used
  web?: string; // website version it holds from: on "both" and "web"
  app?: string; // on "both" and "app": the app version it needs, or the one on Play that day if it came from the server
  ita: { title: string; body: string };
  eng: { title: string; body: string };
  spa: { title: string; body: string };
}

export const WHATS_NEW: WhatsNewItem[] = [
  {
    id: "manuale-ita-spa",
    date: "2026-12-30",
    on: "both",
    web: "0.12.199",
    app: "0.1.151",
    ita: {
      title: "Il Manuale generale in italiano",
      body: "Se fai una domanda in italiano, ChatLDS cerca nel Manuale generale in italiano e il collegamento apre la pagina italiana. Lo stesso vale per lo spagnolo.",
    },
    eng: {
      title: "The General Handbook in Italian and Spanish",
      body: "Ask a question in Italian or Spanish and ChatLDS searches the General Handbook in that language, with a link that opens the translated page.",
    },
    spa: {
      title: "El Manual General en español",
      body: "Si preguntas en español, ChatLDS busca en el Manual General en español y el enlace abre la página en español. Lo mismo ocurre en italiano.",
    },
  },
  {
    id: "vieni-e-seguimi-home",
    date: "2026-12-29",
    on: "both",
    web: "0.12.195",
    app: "0.1.151",
    ita: {
      title: "“Vieni e seguimi” a portata di mano",
      body: "In una nuova chat trovi già la lezione della settimana. Puoi studiarla per conto tuo, in famiglia, con qualche domanda, oppure preparare la lezione.",
    },
    eng: {
      title: "“Come, Follow Me” close at hand",
      body: "A new chat already shows this week’s lesson. You can study it on your own, with your family, with a few questions, or prepare to teach it.",
    },
    spa: {
      title: "“Ven, sígueme” al alcance de la mano",
      body: "En un chat nuevo ya encuentras la lección de la semana. Puedes estudiarla por tu cuenta, en familia, con algunas preguntas, o preparar la lección.",
    },
  },
  {
    id: "condividi-chat",
    date: "2026-12-29",
    on: "both",
    web: "0.12.187",
    app: "0.1.143",
    ita: {
      title: "Condividi una chat",
      body: "Crea un link per far leggere una chat, tutta o fino alla risposta che scegli. Chi ha il link può solo leggere, e puoi toglierlo quando vuoi. Per condividere serve un account.",
    },
    eng: {
      title: "Share a chat",
      body: "Create a link to let others read a chat, all of it or up to the answer you pick. Anyone with the link can only read, and you can remove it whenever you like. You need an account to share.",
    },
    spa: {
      title: "Comparte un chat",
      body: "Crea un enlace para que otros lean un chat, entero o hasta la respuesta que elijas. Quien tenga el enlace solo puede leer, y puedes quitarlo cuando quieras. Para compartir necesitas una cuenta.",
    },
  },
  {
    id: "discorsi-e-lezioni",
    date: "2026-12-25",
    on: "both",
    web: "0.12.179",
    app: "0.1.111",
    ita: {
      title: "Un aiuto migliore per discorsi e lezioni",
      body: "ChatLDS ti propone domande e passi delle Scritture, e per un discorso anche una scaletta, se la chiedi: così il messaggio resta tuo. Per la serata familiare prepara invece un programma completo, con inno e tempi.",
    },
    eng: {
      title: "Better help with talks and lessons",
      body: "ChatLDS offers questions and scripture passages, and for a talk an outline too if you ask, so the message stays yours. For home evening it prepares a full plan, with a hymn and times.",
    },
    spa: {
      title: "Mejor ayuda para discursos y lecciones",
      body: "ChatLDS te propone preguntas y pasajes de las Escrituras y, para un discurso, también un esquema si lo pides: así el mensaje sigue siendo tuyo. Para la noche de hogar prepara un programa completo, con himno y tiempos.",
    },
  },
  {
    id: "citazioni-giuste",
    date: "2026-12-24",
    on: "both",
    web: "0.12.169",
    app: "0.1.111",
    ita: {
      title: "Ogni citazione apre la fonte giusta",
      body: "Tocca un numero nella risposta e si apre il passo da cui viene quella frase. Prima, a volte, se ne apriva un altro.",
    },
    eng: {
      title: "Every citation opens the right source",
      body: "Tap a number in an answer to open the passage that sentence comes from. Before, a different one sometimes opened.",
    },
    spa: {
      title: "Cada cita abre la fuente correcta",
      body: "Toca un número en la respuesta y se abre el pasaje del que viene esa frase. Antes, a veces, se abría otro.",
    },
  },
  {
    id: "promemoria-studio",
    date: "2026-12-24",
    on: "app",
    app: "0.1.111",
    ita: {
      title: "Un promemoria per studiare",
      body: "Scegli un’ora: se quel giorno non hai ancora aperto l’app, ti arriva una domanda sulla lezione della settimana. Lo attivi nelle Impostazioni.",
    },
    eng: {
      title: "A reminder to study",
      body: "Pick a time: if you haven’t opened the app that day, you get a question about this week’s lesson. Turn it on in Settings.",
    },
    spa: {
      title: "Un recordatorio para estudiar",
      body: "Elige una hora: si ese día aún no has abierto la app, te llega una pregunta sobre la lección de la semana. Se activa en Ajustes.",
    },
  },
  {
    id: "avviso-risposta-pronta",
    date: "2026-12-24",
    on: "app",
    app: "0.1.111",
    ita: {
      title: "Ti avvisiamo quando la risposta è pronta",
      body: "Puoi uscire dall’app mentre ChatLDS scrive: quando ha finito arriva una notifica. La tua domanda non compare mai nell’avviso.",
    },
    eng: {
      title: "We’ll let you know when the answer is ready",
      body: "You can leave the app while ChatLDS is writing: a notification arrives when it’s done. Your question never appears in it.",
    },
    spa: {
      title: "Te avisamos cuando la respuesta está lista",
      body: "Puedes salir de la app mientras ChatLDS escribe: cuando termina, llega una notificación. Tu pregunta nunca aparece en el aviso.",
    },
  },
];
