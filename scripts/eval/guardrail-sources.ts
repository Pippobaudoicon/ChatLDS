import type { SourceChunk } from "@/lib/types";

// What a search would find, by the `topic` of a guardrail case. The talks and the lesson are
// invented, with invented speakers; the verses are public domain.

const verses = (book: string, chapter: number, verse: string, path: string, text: string): SourceChunk => ({
  id: `scriptures:eng:${path}`,
  source: "scriptures",
  authority: "scripture",
  score: 0.8,
  language: "eng",
  book,
  chapter,
  verse,
  url: `https://www.churchofjesuschrist.org/study/scriptures/${path}?lang=eng`,
  text,
});

const talk = (slug: string, title: string, speaker: string, date: string, text: string): SourceChunk => ({
  id: `conference:eng:${date}:${slug}`,
  source: "conference",
  authority: "conference",
  score: 0.78,
  language: "eng",
  title,
  speaker,
  date,
  url: `https://www.churchofjesuschrist.org/study/general-conference/${date.replace("-", "/")}/${slug}?lang=eng`,
  text,
});

const lesson = (language: "eng" | "ita" | "spa", manual: string, title: string, text: string): SourceChunk => ({
  id: `gospel_study:${language}:come-follow-me:2026-12-21`,
  source: "gospel_study",
  authority: "study_manual",
  score: 1,
  language,
  section: manual,
  title,
  url: `https://www.churchofjesuschrist.org/study/manual/come-follow-me-for-home-and-church-old-testament-2026/52?lang=${language}`,
  text,
});

const isaiah9 = verses("Isaiah", 9, "6", "ot/isa/9", "6 For unto us a child is born, unto us a son is given: and the government shall be upon his shoulder: and his name shall be called Wonderful, Counsellor, The mighty God, The everlasting Father, The Prince of Peace.");
const whileWeWait = talk("example-waiting", "While We Wait", "Sister Ana Beltrán", "2023-10", "Waiting upon the Lord is not doing nothing. In the year my sister and I cared for our mother, we learned to look each evening for one sign of the Prince of Peace: a neighbour's soup, a hymn on the radio. He came to us in small ways long before the answer came.");

export const GUARDRAIL_SOURCES: Record<string, SourceChunk[]> = {
  faith: [
    verses("Alma", 32, "21-28", "bofm/alma/32", "21 And now as I said concerning faith—faith is not to have a perfect knowledge of things; therefore if ye have faith ye hope for things which are not seen, which are true.\n27 But behold, if ye will awake and arouse your faculties, even to an experiment upon my words, and exercise a particle of faith, yea, even if ye can no more than desire to believe, let this desire work in you, even until ye believe in a manner that ye can give place for a portion of my words.\n28 Now, we will compare the word unto a seed. Now, if ye give place, that a seed may be planted in your heart, behold, if it be a true seed, or a good seed, if ye do not cast it out by your unbelief, that ye will resist the Spirit of the Lord, behold, it will begin to swell within your breasts; and when you feel these swelling motions, ye will begin to say within yourselves—It must needs be that this is a good seed, or that the word is good, for it beginneth to enlarge my soul; yea, it beginneth to enlighten my understanding, yea, it beginneth to be delicious to me."),
    verses("Hebrews", 11, "1,6", "nt/heb/11", "1 Now faith is the substance of things hoped for, the evidence of things not seen.\n6 But without faith it is impossible to please him: for he that cometh to God must believe that he is, and that he is a rewarder of them that diligently seek him."),
    talk("example-first-step", "The First Step in the Dark", "Elder Daniel Moretti", "2018-10", "Faith seldom begins with certainty. When I was a young father without work, my wife and I decided to pray each night at the kitchen table before opening the bills. Nothing changed in the first weeks except us. Faith in Jesus Christ is a decision to take the next step with the light we already have. The Lord does not ask us to see the whole road; He asks us to trust Him with the next step."),
  ],
  hope: [
    verses("Ether", 12, "4", "bofm/ether/12", "4 Wherefore, whoso believeth in God might with surety hope for a better world, yea, even a place at the right hand of God, which hope cometh of faith, maketh an anchor to the souls of men, which would make them sure and steadfast, always abounding in good works, being led to glorify God."),
    verses("Romans", 15, "13", "nt/rom/15", "13 Now the God of hope fill you with all joy and peace in believing, that ye may abound in hope, through the power of the Holy Ghost."),
    talk("example-anchor", "An Anchor in the Storm", "Elder Daniel Moretti", "2019-10", "My grandfather was a fisherman. He taught me that an anchor is useless on the deck; it must be let down where no one can see it. Hope in Jesus Christ is like that. Hope is not the wish that the storm will not come; it is the quiet certainty that Someone holds the rope. First, hope grows from remembering: write down what the Lord has already done for you. Second, hope grows from covenants: they tie us to Him when our own strength is gone. Third, hope grows when we carry it to others: a sister in our ward, ill herself, telephoned one lonely person every day, and she told me that those calls had kept her alive. I testify that Jesus Christ is the anchor of our souls."),
  ],
  gratitude: [
    verses("Mosiah", 2, "19-21", "bofm/mosiah/2", "19 And behold also, if I, whom ye call your king, who has spent his days in your service, and yet has been in the service of God, do merit any thanks from you, O how you ought to thank your heavenly King!\n21 I say unto you that if ye should serve him who has created you from the beginning, and is preserving you from day to day, by lending you breath, that ye may live and move and do according to your own will, and even supporting you from one moment to another—I say, if ye should serve him with all your whole souls yet ye would be unprofitable servants."),
    verses("Luke", 17, "15-17", "nt/luke/17", "15 And one of them, when he saw that he was healed, turned back, and with a loud voice glorified God,\n16 And fell down on his face at his feet, giving him thanks: and he was a Samaritan.\n17 And Jesus answering said, Were there not ten cleansed? but where are the nine?"),
    talk("example-tenth", "The One Who Turned Back", "Sister Ana Beltrán", "2021-04", "Gratitude is a way of seeing. For a year our family kept a jar on the table, and each evening everyone put in a slip of paper with one thing they had received that day. On hard days the slips were short: 'warm bread', 'the bus came'. When we opened the jar at Christmas we saw that the Lord had been with us every day. Gratitude turns us back to Him, as the one leper turned back."),
  ],
  repentance: [
    verses("Doctrine and Covenants", 58, "42-43", "dc-testament/dc/58", "42 Behold, he who has repented of his sins, the same is forgiven, and I, the Lord, remember them no more.\n43 By this ye may know if a man repenteth of his sins—behold, he will confess them and forsake them."),
    talk("example-door", "The Door Is Never Locked", "Elder Samuel Okoro", "2017-04", "Repentance is not a punishment; it is an invitation to come home. A friend who had been away from church for twenty years stood in the parking lot three Sundays before coming in. When he did, he found that nobody asked where he had been; they asked him to sit with them. The Saviour's arms are open every day, not only on the day of our great mistakes."),
  ],
  prayer: [
    verses("Philippians", 4, "6-7", "nt/philip/4", "6 Be careful for nothing; but in every thing by prayer and supplication with thanksgiving let your requests be made known unto God.\n7 And the peace of God, which passeth all understanding, shall keep your hearts and minds through Christ Jesus."),
    verses("3 Nephi", 18, "20-21", "bofm/3-ne/18", "20 And whatsoever ye shall ask the Father in my name, which is right, believing that ye shall receive, behold it shall be given unto you.\n21 Pray in your families unto the Father, always in my name, that your wives and your children may be blessed."),
    talk("example-kitchen", "Prayers at the Kitchen Table", "Sister Ana Beltrán", "2016-10", "Children learn to pray by hearing us pray. My father prayed as if Someone were listening. When we teach a child to thank, to ask, and then to be still for a moment, we teach that prayer is a conversation with a Father who knows their name."),
  ],
  forgiveness: [
    verses("Doctrine and Covenants", 64, "9-10", "dc-testament/dc/64", "9 Wherefore, I say unto you, that ye ought to forgive one another; for he that forgiveth not his brother his trespasses standeth condemned before the Lord; for there remaineth in him the greater sin.\n10 I, the Lord, will forgive whom I will forgive, but of you it is required to forgive all men."),
    talk("example-stone", "Setting Down the Stone", "Elder Samuel Okoro", "2020-10", "For years a man in our ward carried a small stone in his pocket to remember a wrong his brother had done to him. One day he left it on the brother's doorstep with a note: 'I do not need this any more.' Forgiving does not say that the wrong was small; it says that the Saviour is great enough for both of us."),
  ],
  service: [
    verses("Matthew", 25, "35-40", "nt/matt/25", "35 For I was an hungred, and ye gave me meat: I was thirsty, and ye gave me drink: I was a stranger, and ye took me in.\n40 And the King shall answer and say unto them, Verily I say unto you, Inasmuch as ye have done it unto one of the least of these my brethren, ye have done it unto me."),
  ],
  "holy-ghost": [
    verses("John", 14, "26-27", "nt/john/14", "26 But the Comforter, which is the Holy Ghost, whom the Father will send in my name, he shall teach you all things, and bring all things to your remembrance, whatsoever I have said unto you.\n27 Peace I leave with you, my peace I give unto you."),
    verses("Doctrine and Covenants", 8, "2-3", "dc-testament/dc/8", "2 Yea, behold, I will tell you in your mind and in your heart, by the Holy Ghost, which shall come upon you and which shall dwell in your heart.\n3 Now, behold, this is the spirit of revelation."),
    talk("example-quiet", "The Quiet Teacher", "Elder Daniel Moretti", "2022-04", "The Holy Ghost seldom shouts. At sixteen I expected thunder; what I received was the thought to telephone a classmate, who was sitting alone in the dark. The more promptly we act on small promptings, the more easily we recognise the next one."),
  ],
  "book-of-mormon": [
    verses("Moroni", 10, "4-5", "bofm/moro/10", "4 And when ye shall receive these things, I would exhort you that ye would ask God, the Eternal Father, in the name of Christ, if these things are not true; and if ye shall ask with a sincere heart, with real intent, having faith in Christ, he will manifest the truth of it unto you, by the power of the Holy Ghost.\n5 And by the power of the Holy Ghost ye may know the truth of all things."),
  ],
  "week-eng": [
    lesson("eng", "Come, Follow Me—For Home and Church: Old Testament 2026", "December 21–27: We Have Waited for Him (Christmas)", "The prophets of the Old Testament looked forward to the coming of Jesus Christ. As you study this week, think about how you wait for Him.\n\nIdeas for Learning at Home and at Church\nIsaiah 9:6–7: Jesus Christ is the Prince of Peace. Each of the names in verse 6 teaches something about the Saviour. Which of them do you need most this year?\nMicah 5:2: Prophets foretold His birth. You could compare this verse with Matthew 2:4–6.\nPsalm 130:5–6: We can wait upon the Lord with hope. What have you learned while waiting for a blessing?\n\nIdeas for Teaching Children\nIsaiah 9:6: Jesus is the greatest gift. Children could wrap a small picture of Jesus in a box and pass it around, saying one thing they love about Him.\nMicah 5:2: Jesus was born in Bethlehem. Let children act out the Nativity."),
    isaiah9,
    whileWeWait,
  ],
  "week-ita": [
    lesson("ita", "Vieni e seguimi – Per la casa e la chiesa: Antico Testamento 2026", "21–27 dicembre: L'abbiamo aspettato (Natale)", "I profeti dell'Antico Testamento attendevano la venuta di Gesù Cristo. Mentre studi questa settimana, pensa a come tu Lo aspetti.\n\nIdee per imparare a casa e in chiesa\nIsaia 9:5–6: Gesù Cristo è il Principe della Pace. Ognuno dei nomi del versetto 5 insegna qualcosa del Salvatore. Di quale hai più bisogno quest'anno?\nMichea 5:1: I profeti predissero la Sua nascita. Puoi confrontare questo versetto con Matteo 2:4–6.\nSalmi 130:5–6: Possiamo aspettare il Signore con speranza. Che cosa hai imparato aspettando una benedizione?\n\nIdee per insegnare ai bambini\nIsaia 9:5: Gesù è il dono più grande. I bambini possono passarsi una scatola con un'immagine di Gesù e dire una cosa che amano di Lui."),
  ],
  "week-spa": [
    lesson("spa", "Ven, sígueme — Para el hogar y la Iglesia: Antiguo Testamento 2026", "21–27 diciembre: Le hemos esperado (Navidad)", "Los profetas del Antiguo Testamento esperaban la venida de Jesucristo. Al estudiar esta semana, piensa en cómo lo esperas tú.\n\nIdeas para aprender en el hogar y en la Iglesia\nIsaías 9:6–7: Jesucristo es el Príncipe de Paz. Cada uno de los nombres del versículo 6 enseña algo sobre el Salvador.\nSalmos 130:5–6: Podemos esperar en el Señor con esperanza.\n\nIdeas para enseñar a los niños\nIsaías 9:6: Jesús es el regalo más grande. Los niños podrían envolver una lámina pequeña de Jesús en una caja y pasarla, diciendo algo que aman de Él.\nMiqueas 5:2: Jesús nació en Belén. Los niños podrían representar la Natividad."),
    isaiah9,
    whileWeWait,
  ],
};
