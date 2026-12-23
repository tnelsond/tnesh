// Adventure mode: a co-op campaign of chapters inspired by public-domain novels.
// Each chapter is played on one of the maps and is a list of steps (objectives); the last step is a boss.
// Step types (worked out by the server in adventure.js):
//   reach   - get anyone to a marked spot
//   free    - free captives from guarded cages (stand next to a cage for a moment)
//   posts   - a puzzle: touch the posts in the right order (the clue says which); a wrong one resets them
//   collect - pick up scattered items
//   plates  - everyone stands on the stones at the same time (one stone per player, up to 3)
//   hold    - stand at each rod until it's charged, while robots attack
//   build   - place blocks inside a marked area
//   waves   - fight off waves of robots
//   trail   - follow markers one after another (only the next one shows)
//   boss    - defeat the chapter's villain
export const CHAPTERS = [
  {
    id: 'fox', icon: '🦊', title: 'The Fox of the Pueblo', from: 'after The Curse of Capistrano (Johnston McCulley, 1919)', map: 'valley',
    intro: ["Capitán Ramón's iron soldiers have taken the pueblo and locked up the villagers.", 'Ride in masked. Free them, leave the mark of the Fox, then face the Capitán.'],
    outro: "The pueblo cheers. On the Capitán's fallen armour, a Z is carved three times.",
    steps: [
      { type: 'reach', text: 'Ride into the pueblo', where: 'mid' },
      { type: 'free', text: 'Free the captured villagers', n: 3, guards: ['gunner', 'scout'] },
      { type: 'posts', text: 'Carve the mark of the Fox', layout: 'z', labels: ['I', 'II', 'III', 'IV'], clue: 'Stand among the posts facing the church flag and carve a Z: touch the front-left post, then front-right, then back-left, then back-right.' },
      { type: 'boss', text: 'Defeat Capitán Ramón', boss: { name: 'Capitán Ramón', hp: 1800, adds: 'gunner', every: 14 } },
    ],
  },
  {
    id: 'barricade', icon: '🚩', title: 'The Barricade', from: 'after Les Misérables (Victor Hugo, 1862)', map: 'city',
    intro: ['Paris, June 1832. The students raise a barricade across the Rue de la Chanvrerie.', 'Build it, hold it through the night, and stand firm when the Inspector comes.'],
    outro: 'The barricade held. Somewhere a voice sings of tomorrow.',
    steps: [
      { type: 'build', text: 'Raise the barricade: place blocks in the marked street', n: 14 },
      { type: 'waves', text: 'Hold the barricade', waves: [['scout', 'scout', 'gunner'], ['gunner', 'gunner', 'scout', 'bomber'], ['brute', 'gunner', 'gunner', 'scout', 'scout']] },
      { type: 'trail', text: 'Carry the wounded through the sewers', n: 4 },
      { type: 'boss', text: 'Stand against Inspector Javert', hint: "Javert can't be hurt while his informers (the little flying robots) are around: shoot them first.", boss: { name: 'Inspector Javert', hp: 1500, adds: 'scout', every: 11, shieldAdds: true } },
    ],
  },
  {
    id: 'chateau', icon: '🗝️', title: "The Prisoner of the Château d'If", from: 'after The Count of Monte Cristo (Alexandre Dumas, 1844)', map: 'islands',
    intro: ["Betrayed and locked away in the Château d'If, you have tunnelled for fourteen years.", 'Old Abbé Faria knows the way out, and the secret of a treasure.'],
    outro: 'The treasure of Monte Cristo is yours. Fernand, Danglars and Villefort will soon hear of the Count.',
    steps: [
      { type: 'reach', text: "Tunnel through to the Abbé Faria's cell", where: 'far' },
      { type: 'plates', text: "Learn the Abbé's lesson: stand on his stones together", hint: 'Every stone needs someone standing on it at the same time.' },
      { type: 'collect', text: 'Gather the treasure of Monte Cristo across the islands', n: 5 },
      { type: 'boss', text: 'Unmask Fernand Mondego', boss: { name: 'Fernand Mondego', hp: 1900, adds: 'brute', every: 18 } },
    ],
  },
  {
    id: 'creature', icon: '⚡', title: 'The Creature', from: 'after Frankenstein (Mary Shelley, 1818)', map: 'frost',
    intro: ["The Arctic. Victor Frankenstein's creature has fled across the ice.", 'Charge the lightning rods that can bring it down. It grows stronger in the cold.'],
    outro: 'The creature drifts away on the ice, and is lost in darkness and distance.',
    steps: [
      { type: 'hold', text: 'Charge the lightning rods', n: 3, secs: 10 },
      { type: 'trail', text: "Follow the creature's tracks across the ice", n: 4 },
      { type: 'boss', text: 'Bring down the Creature', hint: 'The Creature heals itself unless someone is standing at a lightning rod.', boss: { name: 'The Creature', hp: 2400, adds: 'brute', every: 20, regen: true } },
    ],
  },
  {
    id: 'pilgrim', icon: '✨', title: 'The Celestial City', from: "after The Pilgrim's Progress (John Bunyan, 1678)", map: 'summit',
    intro: ['Christian sets out from the City of Destruction with a heavy burden on his back.', 'Pass the Wicket Gate, climb the Hill Difficulty, and face Apollyon on the way to the Celestial City.'],
    outro: 'The burden falls away. The gates of the Celestial City open, and all the trumpets sound.',
    steps: [
      { type: 'posts', text: 'Knock at the Wicket Gate', layout: 'scatter', labels: ['Faith', 'Hope', 'Charity'], clue: 'Knock in the order the apostle names them: "And now abideth faith, hope, charity, these three" (1 Corinthians 13:13).' },
      { type: 'collect', text: 'Lay down your burdens: gather the scrolls', n: 4 },
      { type: 'waves', text: 'Escape Vanity Fair', waves: [['scout', 'scout', 'scout', 'gunner'], ['gunner', 'bomber', 'scout', 'scout', 'brute']] },
      { type: 'reach', text: 'Climb the Hill Difficulty to the summit', where: 'summit' },
      { type: 'boss', text: 'Defeat Apollyon', boss: { name: 'Apollyon', hp: 2300, adds: 'scout', every: 9, fly: true } },
    ],
  },
];
