# TNE▲SH

A low-poly, first-person party game. The laptop hosts it and up to 8 phones join over Wi-Fi.

## Run

```
npm install
npm start
```

- **Easy address:** on the same wifi, phones can also open **http://tnesh.local:8080/** (or **https://tnesh.local:8443/** for motion controls). The server announces this name itself over mDNS, so it keeps working when the laptop's IP changes. Set `TNESH_NAME=myname` to use `myname.local` instead, or `TNESH_NAME=off` to turn it off. iPhones and most Android phones (Android 12 and later) understand `.local` names; if a phone doesn't, use the IP address from the QR code.
- **Laptop:** open `http://localhost:8080/host` to get the QR code, lobby and spectator camera.
- **Phones:** scan the QR code, or go to the LAN URL the server prints (for example `http://192.168.x.x:8080/`). They need to be on the same Wi-Fi.

## Host from an Android phone

`android/Tnesh.apk` runs the whole server on a phone (it bundles Node.js through nodejs-mobile, so nothing else is needed).

1. Copy `Tnesh.apk` to the phone, open it and allow installing from that source.
2. Open **Tnesh**. The server starts, and the app shows the join address and a QR code. The app itself draws no game: tap **Play on this phone** to play in your browser (it uses `http://127.0.0.1`, which browsers treat as secure, so tilt controls work there with no certificate warning).
3. The QR code and links go to the HTTPS address, so tilt (gyro) controls work. The first time, each browser warns about the self-signed certificate: tap Advanced, then continue.
4. Other phones must be on the same Wi-Fi, or connected to this phone's **hotspot** (that works with no router at all).
5. The server keeps running in the background while the notification is showing, even after you close the app. If your phone still stops it, tap **Allow running in the background**. Stop it with **Stop server** in the app or the notification.

On the laptop, `JOIN_HTTPS=1 npm start` makes the QR code use HTTPS too.

### No certificate warning (optional, needs your own domain)

Browsers only allow tilt controls on secure pages, and they don't trust the self-signed certificate, so each phone warns once. To avoid that, use a domain whose DNS is at [deSEC](https://desec.io) (free):

1. In deSEC, add a domain such as `tnesh.example.com`, and create an API token.
2. At your domain's DNS host, add NS records for the subdomain (`tnesh`): `ns1.desec.io` and `ns2.desec.org`.
3. In the app, under **No-warning HTTPS**, enter the domain and the token and tap **Save**. (On a laptop: `TNESH_DOMAIN=tnesh.example.com DESEC_TOKEN=... JOIN_HTTPS=1 npm start`.)

The server then gets a free Let's Encrypt certificate for `*.tnesh.example.com` (and renews it), and for its LAN address creates a name like `192-168-1-9.tnesh.example.com`. The QR code switches to that name. Game traffic stays on the local network; only DNS lookups and the certificate renewal (every two months) use the internet. Some routers block DNS answers that point at local addresses ("DNS rebinding protection"); if phones can't open the name, allow the domain in the router or keep using the IP address.

Rebuild after changing the game: `android/build-apk.sh` (needs the toolchain in `~/Android`: JDK 21, the Android SDK with NDK 27 and CMake 3.22.1). The phone runs Node 18 built without ICU, so server code mustn't use newer Node APIs or Unicode property escapes like `\p{L}` in regular expressions (they fail to parse), and `localeCompare` / `Intl` fall back to plain ordering.

## Modes

**⚔️ Versus**: a free-for-all. The first player to 15 eliminations wins, or whoever leads after 5 minutes.

**💣 Co-op Bomb**: each player spawns in their own area. A ▼ marker shows the way to their terminal. Each terminal has 2 puzzle modules. Every module has a model code (like *Power Conduits K7*) with its own rules, and exactly one other player holds its manual. Your two modules' manuals are held by two different people, and nobody holds a manual for their own module. Everyone holds 2 manuals, and no two players have the same one. Shout out your model codes to find your experts. With 2 players, each holds both of the other's manuals.

Each module sits at its **own terminal** in your area, so you walk between them. The ▼ marker points to the nearest unfinished one.

**Two-manual puzzles:** with 3 or more players, about one player in three also gets a **🔑 Twin-Key Vault**. It needs two manuals held by two *different* players:
- The vault shows a glyph and a coloured light, and has four buttons (I–IV), 3 rounds in a row.
- **Part A** turns the glyph into a code name, like ORION.
- **Part B** turns the code name plus the light colour into the button to press.
- Neither part is enough on its own, so the owner has to relay between both helpers.

**Puzzle types:** each player gets 2 of these at random:
- ⚡ **Power Conduits:** cut the right wire.
- 🔣 **Glyph Keypad:** press 4 glyphs in the right order.
- 💎 **Crystal Resonator:** repeat a flashing colour sequence, translated by a table.
- 🎚️ **Lever Bank:** set 5 levers to match the lights.
- 🔐 **Cipher Lock:** spell the one valid word on 5 letter dials.
- 💡 **Signal Lamp (new):** a lamp blinks short and long flashes. Describe the pattern, and the expert gives the frequency to tune and transmit.
- 🧭 **Navigation Grid (new):** a 6×6 grid with invisible walls. Describe the two green circles so the expert can find the right maze, then they steer you from the white dot to the red triangle. Bumping a wall is a strike.

**Language skills:** in the lobby, when Co-op is selected, you can tick the languages you read: Khmer, German, Spanish or French. Each player who ticks one gets a **Translator** manual written entirely in that language. The matching Translator module goes on someone else's terminal, preferably someone who doesn't speak it. That module shows a word in that language and 4 coloured buttons, 3 rounds in a row. The owner reads or describes the word, and the speaker finds it in their manual and says which colour to press.

The crew wins when every module is defused. There is no saboteur: everyone is on the same side. The bomb explodes after 3 strikes or when time runs out. Friendly fire is on at 50%.

**📜 Adventure**: a co-op story campaign in five chapters, each on its own map. Pick a chapter in the lobby (the map picker is replaced by the chapter list). When a chapter is won, the next one starts by itself after the results screen.

- **Story:** each chapter opens and closes with a story card. The current objective, its progress and the team's lives sit at the top of the screen, with a hint line under it when a step has a clue. Objectives show as markers in the world (light beams, cages, posts, stones, rods, a build zone) and as diamonds on the radar.
- **Lives:** the team shares 4 + 2 per player. Every death costs one, and you respawn at the last objective you finished. Run out and the chapter is lost (play it again from the lobby). There's no friendly fire.
- **Objective types:** reach a spot; free captives from guarded cages (stand next to one for 1.5 s); a posts puzzle where you touch posts in the order the clue gives (a wrong post resets them and calls in guards); collect scattered items; stand on every stone at the same time (one person per stone, up to 3); charge lightning rods by standing at them while robots attack; place blocks in a marked zone; survive waves; follow a trail of markers; and a boss with a health bar.
- **Chapters:**
  1. 🦊 **The Fox of the Pueblo** (after *The Curse of Capistrano*, Green Valley): ride into the pueblo, free 3 villagers, carve a Z on four posts (stand among them facing the church flag: front-left, front-right, back-left, back-right), then defeat Capitán Ramón.
  2. 🚩 **The Barricade** (after *Les Misérables*, Old Town): build the barricade, hold it through 3 waves, carry the wounded through the sewers, then face Inspector Javert, who can't be hurt while his flying informers are around.
  3. 🗝️ **The Prisoner of the Château d'If** (after *The Count of Monte Cristo*, Archipelago): reach the Abbé Faria's cell, stand on his stones together, gather 5 pieces of treasure, then unmask Fernand Mondego.
  4. ⚡ **The Creature** (after *Frankenstein*, Frozen Peaks): charge 3 lightning rods, follow the creature's tracks, then bring down the Creature, which heals itself unless someone stands at a rod.
  5. ✨ **The Celestial City** (after *The Pilgrim's Progress*, Summit Spiral): knock at the Wicket Gate (Faith, Hope, Charity, the order from 1 Corinthians 13:13), gather the scrolls, escape Vanity Fair, climb the Hill Difficulty, then defeat the flying Apollyon.
- **Scaling:** robots and bosses get tougher with each chapter and with more players. Bosses call in helpers every so often.

**🤖 Robot Siege**: all players team up to defend a reactor core in the middle of the map against 8 waves of robots.
- **Lanes:** robots enter through two red **ROBOT GATES** at the map edge and march down two lanes, marked with orange arrows on the ground, to the core. Buildings and trees are kept off the lanes. Robots only leave a lane to chase a player who gets close.
- **Waves:** You get 35 seconds before the first wave and 25 seconds between waves. If everyone taps READY in the 🛒 shop, the next wave starts straight away.
- **Robots:**
  - **Scout drones:** fast and flying, with weak zaps.
  - **Gunners:** shoot from range.
  - **Brutes:** slow and tough, and smash through walls.
  - **Bombers:** blinking robots that run at the core and explode, so kill them first.
  - **Boss:** a giant robot on waves 4 and 8.
- **Targets:** robots go for any player who comes close, and otherwise attack the core.
- **Robots get tougher:** they have about 12% more health and do 6% more damage each wave.
- **Credits:** every kill pays the whole team, and each cleared wave pays a bonus. Spend credits in the 🛒 shop on:
  - damage, max health, fire rate, move speed and regeneration upgrades
  - a rockets-and-mines refill
- **No friendly fire:** you can't hurt teammates. You respawn by the core after 6 seconds.
- **Ending:** you win by clearing wave 8, and lose if the core (3000 HP) is destroyed.
- **Late joiners** get the credits the team has already earned.

## Controls

**Phone** (hold it sideways). The only on-screen buttons are the round 🔥 FIRE button on the right and the Manual menu in co-op:

| Where | Action |
|---|---|
| Left side, drag | Move (floating stick) |
| Left side, quick tap | Fire the left stick's weapon |
| Left side, quick swipe ← | Switch the left stick's weapon |
| Right side, drag | Look (responds instantly) |
| Right side, quick tap | Fire the right stick's weapon |
| Right side, quick swipe ↑ | Jump |
| Right side, quick swipe → | Use your terminal or a tank if one is nearby; otherwise your secondary (the jetpack toggles on and off) |
| Right side, quick swipe ← | Switch the right stick's weapon |
| Right side, quick swipe ↓ | Your class ability |
| 🔥 FIRE button (right edge), hold | Keep firing the right stick's weapon for as long as you hold it |

**Motion controls (optional):** turn and tilt the phone to look around, and shake it hard to use your ability. Dragging the right side still works on top of that.
- Toggle 📱 *Tilt to look* and 🫨 *Shake = ability* on the join screen. Both are on by default when the phone supports them.
- Phone browsers only allow motion sensors on a secure (https) page, so open **https://192.168.40.182:8443** instead of the normal address. The first time, the browser warns that the certificate isn't trusted (it's a self-signed one made for this laptop): tap *Advanced → Proceed*. On iPhone, allow motion access when asked.
- On the plain http address the motion buttons are greyed out and a link to the https address is shown.
- The certificate lives in `certs/`. To make a new one (for example if the laptop's IP changes): `openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout certs/key.pem -out certs/cert.pem -subj "/CN=party.local" -addext "subjectAltName=DNS:party.local,DNS:localhost,IP:<laptop IP>,IP:127.0.0.1"`.

**Weapon slots:** each stick has its own weapon. Swiping left cycles that stick through your gun, then 🚀 rockets, 🧨 proximity mines, 💣 grenades and 🎆 cluster rockets if you've picked any up. For example, the left stick can be set to rockets while the right stays on your gun. A slot goes back to the gun when its ammo runs out. The small guides in the bottom corners show what each tap fires, and the left one also shows your rocket and mine counts. In a tank, both taps fire the cannon.

A gesture only counts once you let go, within about a quarter of a second. Any look movement from that quick flick is undone.

**Desktop:** press **H** in a match to show all the keys.
- **Move and shoot:** WASD to move, the mouse to look, click to fire, Space to jump. Moving the mouse turns you straight away; pressing any key (or clicking) captures the mouse, and until then holding the cursor at the left or right edge keeps turning you. Esc frees the mouse.
- **Switch weapon:** the scroll wheel or X cycles what left click fires (gun, blocks, rockets, mines, grenades, cluster rockets).
- **Secondary:** E or right-click (hold it for the jetpack).
- **Weapons and ability:** R rocket, G mine, Q ability.
- **Moves:** C to roll (with A, D or W) or backflip (with S).
- **Use and manual:** F to use a terminal or tank, M for the manual.
- **Blocks:** B places one.

## Loadout

The lobby and your player settings are one screen. Before you join it shows just your settings and **JOIN**; once you've joined, the players, mode, map and **START GAME** appear at the top and your settings stay underneath. Any change you make there (name, colour, ability, passive, weapon, secondary) saves straight away, so you can change your loadout between matches without leaving the lobby:
- **Colour:** pick one of 16 swatches or any colour you like on the join screen. Your body, name tag, radar dot and placed blocks use it. Two players can choose the same colour.
- **Weapon:**
  - 🔫 **Blaster:** the reliable all-rounder.
  - 💥 **Shotgun:** 8 pellets, devastating up close, slow to reload.
  - ⚙️ **Machine gun:** a very high fire rate with wide spread. It's heavy: you walk at half speed while firing it.
  - 🎯 **Sniper rifle:** slow, but a headshot does 103.
  - 🔥 **Flamethrower:** 9 m range, a stream of faint see-through flames. Each hit does 10 damage and sets the target on fire: they keep burning for 16 damage a second for 3 seconds (robots too). Jumping into water puts you out.
  - 🗡️ **Sword:** a big slash (45 damage) that hits everything in an arc about 3.4 m in front of you, up to 3 targets, and lunges you forward. One swing every 0.55 s.
  - 🌀 **Telekinesis:** lifts players, robots and the crates and barrels lying around the map. Tap either stick (or click) to grab what is under the crosshair: the beam shoots out **green** while it's reaching, and turns **purple** once it has locked on. Aim to swing what you hold around; tap either stick again to **push** it (throw it hard the way you are looking). With a mouse, hold to lift and release to push. It can pluck 🧱 placed blocks out of a wall and throw them (the block slots back into the grid where it lands, if there's support there). It can lift 🛞 tanks too: an empty tank floats up and can be thrown (it hits hard, up to 60, and the landing damages the tank); grabbing a driven tank lifts the driver with it. A hold lasts at most 6 s. Thrown things stick right where they hit (ground, wall, cliff face or block), smash the building walls and blocks they hit (a hard-thrown crate or block can knock out most of a wall section; a tank much more), and hurt whoever they hit (up to 40 for a crate, barrel, block or robot). People are heavy: a thrown player flies less than half as far as a crate. A held or thrown player takes damage when they hit the ground, a wall or anything else: the harder the hit, the more it hurts (up to 35, at most about once a second). Nothing it throws kills a full-health player in one hit. Only opponents are hurt, so in Co-op and Siege you can safely carry teammates.
  - 🎱 **Ricochet gun:** fires a giant chunky low-poly pink ball (1.2 m across) at 28 m/s. It arcs down under gravity like a thrown ball and bounces off the ground, walls and blocks up to 3 times, losing a little speed each bounce, so you can lob it over cover or bank it around corners. It's slow enough to see coming and dodge. A hit does 28 damage and a huge shove (about 14 m/s) in the direction the ball was rolling, so a bank shot knocks people sideways. It also chips blocks it bounces off and sets off gas barrels. Fires about once every 0.7 s, and kicks you back hard when you fire it (aim at the ground for a boost).
  - 🛸 **Anti-grav gun:** shoots like the blaster but does a quarter of its damage (about 2.75 a hit). It has three modes; switch with the **🛸 button** at the top of the screen (or **T** on a keyboard). Every mode affects whoever you shoot:
    - **Lift:** each hit floats them up into the air. While they're airborne they fall slowly and can only move at about a third of their speed, until they land.
    - **Speed:** each hit makes them 10% faster, up to 2x, for 5 s after the last hit.
    - **Grow:** each hit makes them 10% bigger, up to 2x, for 8 s after the last hit. Bigger players are easier to hit, take up to 25% less damage and deal up to 50% more.
    - In Co-op and Siege it does no damage to teammates, so you can use Speed and Grow to buff them.
  - 🎨 **Paint gun:** lobs blobs of paint in your colour that fall in an arc and splat where they land (a 2.2 m splotch that lasts 25 s and hugs the ground). Enemies standing in your paint move at 60% speed; you (and in Co-op/Siege your team) move 30% faster on it; robots wade through it at half speed. Anyone caught in the splash is **painted** for 5 s, covered in splotches of the painter's colour, and takes 30% more damage from every hit. A blob that hits a wall, a tree or a person drips down onto whatever is below it, so splats always sit on the ground, a roof or a block.
  - ❄️ **Freeze gun:** a pale, see-through stream of frost with twice the flamethrower's reach (18 m). The first hit slows the target by 40% straight away, and each further hit slows them more, up to 75% slower; it wears off 1.5 s after you stop (Versus only); robots wade at half speed. Spray it at the sea and the water freezes into ice floes you can walk on (they melt after 30 s).
  - 🌫️ **Smoke gun:** lobs a smoke bomb (1.6 s reload). The canister bursts where it lands for up to 45 damage within 3 m, then leaves a thick grey cloud 6 m across for 20 s. Inside the cloud you can barely see past your hand, names of people in it are hidden, and it only stings anyone but you (4 damage a second; robots too). Up to 4 clouds each.
  - ⚡ **Lightning gun:** fires jagged electric bolts (13 damage, 45 m) that bend toward the nearest enemy or robot within about 20° of your crosshair, so near misses still hit.
  - 👾 **Mob spawner:** shoots a green swirl that summons one minion where you aim (up to 30 m), every 2 s. A tag under the crosshair shows **READY** in green when it can fire (or the seconds left while it reloads) and how many minions you have out, out of 5; summoning a 6th makes your oldest fall apart. Minions are little bots in your colour that hunt the nearest enemy (other players and their minions in Versus, hostile robots in Siege), biting for 8; with nothing to fight they follow you. They climb: a wall, cliff, building or stack of blocks in their way gets climbed straight up and over, so hiding on a roof won't save you. They have 45 health and last 30 s. Your own minions don't block your shots or set off your mines.
  - 💚 **Healing gun:** a beam that heals teammates in Co-op and Siege. In Versus it drains enemies and heals you.
- **Ability:**
  - 🐜 **Shrink:** for 8 s you become about a third of your size, so you are very hard to hit and fit through small gaps. 14 s cooldown.
  - 🦘 **Super Jump:** launches you about 15 m straight up, with a little push the way you're looking. 7 s cooldown.
  - 🦏 **Drill Charge:** you sprint forward at full speed for 2 s, smashing through block walls. Anyone you ram takes 40 damage and gets knocked flying; robots take 60. 12 s cooldown.
  - 🌀 **Phase:** for 5 s you're intangible: walk straight through walls and blocks (floors still hold you up), and bullets, blasts, telekinesis, hooks and mind control pass through you. Others see you as a faint ghost, and your screen edges glow purple. If it ends while you're inside a wall, you keep drifting until you're out. 18 s cooldown.
  - 👻 **Invisibility:** vanish for 7 s: no body, name tag or radar dot, and even X-ray can't see you; robots lose track of you too. Firing anything (gun, rockets, mines, grenades) makes you visible for about half a second. 18 s cooldown.
  - 🧠 **Mind Control:** look at a player (within 50 m) and take them over for 6 s (3 s if they have 🪖 Mind Shield). You see through their eyes, and your stick, look and taps move them, jump and fire their weapon; their own controls do nothing and their screen says who is controlling them. Your own body stands still and can be attacked. A **🧠 button** at the top of the screen (or **V** on a keyboard) switches between your own body and the person you control. Control ends early if either of you dies, or if a 🚫 Null Field or 📵 Jammer hit catches the controller. 20 s cooldown.
  - ⏪ **Recall:** rewinds time 6 s for everyone, and you watch it happen: for 2 s every player and robot slides backwards along the path they took (at 3× speed) while the screen glows blue, and nobody can move, shoot or be hurt. They end up where they were 6 s ago with the health they had then. Anyone who died in those 6 s is alive again, including you: you can use Recall while you're dead. (Kills already scored stay scored; players in tanks aren't moved.) In Siege the core gets back health it lost. 45 s cooldown.
  - 🚫 **Null Field:** shuts off the special abilities of everyone within 12 m for 3 s (in Versus): a Grow, Shrink, Invisibility, Shield or Drill Charge stops and they can't start one. It breaks any mind control nearby, and you can use it while someone is controlling you to break free. 15 s cooldown.
  - 🧱 **Instant Wall:** a 5 × 3 wall of sturdy blocks (double normal health) in your colour pops up 3 m in front of you, blocking shots, rockets and people. It crumbles after 10 s. 14 s cooldown.
  - ⛓️ **Hook:** look at a player within 28 m and yank them over to you: a chain flashes out and they land about 2.5 m in front of you. 15 damage in Versus. Heavy players can't be pulled. 8 s cooldown.
  - ☢️ **Overload:** you glow and beep for 1.5 s, then a huge blast goes off all around you: up to 100 damage in a 7 m radius, smashing blocks. It never hurts you. 22 s cooldown.
  - ⏩ **Speed Boost:** you (and in Co-op and Siege any teammate within 10 m) run 45% faster for 5 s. 14 s cooldown.
  - 🌩️ **Lightning Strike:** a glowing ring appears where you're looking (up to 100 m away), and 0.6 s later a bolt from the sky hits it for up to 70 damage in a 4 m radius. Robots too. 14 s cooldown.
  - ✨ **Teleport:** jump instantly to the spot you're looking at, up to 60 m away, as long as it's land (ground, a roof or the top of a block). Looking at the sky, a wall face or water does nothing and doesn't use the cooldown. 9 s cooldown.
  - 🦖 **Grow:** for 8 s you become 4× bigger, take ¼ damage and deal 6× damage, and you move and jump further. 24 s cooldown.
  - Shield, Shockwave or Heal, as before.
- **Secondary:**
  - 🪝 **Grappling hook:** 32 m range, pulls you for up to 2 s. It swings you up and over what you hook, so aim at a roof edge to land on the roof.
  - 🪂 **Glider:** opens only in mid-air (jump or step off a ledge first); it closes when you land. Look down to dive faster.
  - 🔥 **Jetpack:** 2.2 s of fuel. It starts refilling after 1.2 s on the ground, and a full refill takes about 5 s. If you run it empty it overheats and can't be used until it's full again.
  - 🚲 **Bicycle:** a bit faster than running.
  - ⛏️ **Shovel:** swipe up (E on desktop) while looking at a block within 10 m to knock it out. Use it to break through block walls.
  - 🦩 **Stilts:** swipe up to step onto them or off again. They telescope up over 1 second, raising your view 3.6 m, and you walk 60% faster at full height (12 m/s instead of 7.5), but you're a taller target and won't fit through low doorways. You drop them in water.

**Passives** (picked on the join screen, separately from your ability; always on):
  - 🌊 **Water Walker:** walk and run across water instead of swimming.
  - 🧗 **Wall Climber:** walk into any wall, building or cliff to climb it (except the outer mountain ring).
  - 👁️ **X-ray:** see every player and robot through walls as a glowing silhouette.
  - 🧯 **Fireproof:** 30% less damage from flames and burning.
  - 💥 **Blast-proof:** 30% less damage from rockets, grenades, cluster rockets, mines, tank shells, exploding tanks and shockwaves.
  - 🦺 **Bulletproof:** 30% less damage from guns (blaster, shotgun, machine gun, sniper, healing-gun drain) and robot zaps.
  - 🧛 **Lifesteal:** heal a quarter of all the damage you deal.
  - 🩹 **Fast Regen:** health starts coming back 1.5 s after you were last hurt (instead of 4 s) and twice as fast.
  - 🦘 **Double Jump:** jump once more in mid-air.
  - 👟 **Quick Feet:** move 15% faster.
  - 💪 **Tough:** 140 max health instead of 100, but you move 10% slower.
  - 🎯 **Headhunter:** headshots do 30% more damage.
  - 🪖 **Mind Shield:** being mind controlled lasts half as long (3 s).
  - 🥊 **Heavy Hitter:** your shots knock people back twice as far.
  - 🧊 **Chill Shot:** anyone you shoot moves at 60% speed for 1 s (each hit restarts it). Robots and enemy minions you hit move at half speed for 1 s.
  - 📵 **Jammer:** each hit shuts off the victim's special ability for 0.5 s: a Grow or Shrink pops back to normal size, Invisibility and Shield drop, a Drill Charge stops, and they can't start an ability until it wears off. Effects with time left come back afterwards. A jammed mind controller loses their puppets.
  - 🪨 **Heavy:** you can't be lifted by telekinesis or knocked flying by a Drill Charge, and you take 30% less damage from swords, rams and telekinesis slams.

You find these in the level:
- **Pickups** are spread across rooftops and open ground. They come back 20 s after someone takes them:
  - 🚀 rockets (+3)
  - 💣 grenades (+3): bounce and explode 1.8 s after you throw them.
  - 🎆 cluster rockets (+2): a slower rocket that bursts into 6 bomblets in a ring where it lands.
  - 🧨 proximity mines (+3): throw one and it settles on the ground, arms after about a second (its light turns red) and blows up when an enemy or robot comes within about 2.5 m. Your own mines never go off for you. You can have 3 out at once; a 4th removes your oldest. Mines stay until something sets them off or the match ends, and they show up as a small disc with a blinking light.
  - 🛡️ armor (+50, soaks 2/3 of damage)
  - ❤️ health (+50)
  - ⚡ haste (12 s)
- **Tanks** are parked around the map:
  - Walk up and tap TANK to get in.
  - Fire shoots the cannon.
  - The tank soaks all damage until it is destroyed, then it respawns after 75 s. Tanks are deliberately weak: 150 health, a slow cannon (one shell every 2.2 s, 55 damage) and a top speed of 5.2 m/s.

**🚁 Helicopters:** two parked around the map (one in Co-op), next to the tanks. Walk up and swipe → (F on a keyboard) to climb in. Push the stick forward or back to fly the way you're facing, push it right to climb and left to dive (W/S and D/A on a keyboard); you don't need to look up or down. Let go to hover (up to 45 m above the ground). Steer by looking left and right. You sit in the cockpit, and the helicopter's nose tips up and down with your view (up to about 35°), so you can look down past it; everyone else sees it tilt too. The hull is see-through for the pilot, but you see the cockpit around you, wide enough to reach the edges of a landscape phone screen: the dashboard with its gauges, the windscreen pillars and roof bar, and the door posts and sills beside you. Only the pilot sees this frame. The rotor overhead is hidden from your seat so it never blocks the view. Tap to fire the cannon, like a tank. It has 110 health; the shooting it takes hits the helicopter, not you. Swipe → again to jump out; an empty helicopter drops out of the sky where you left it.
- You lose your rockets, mines and armor when you die.

## Knockback

Every gun shoves whoever it hits away from the shooter, and shoves the shooter back the other way (recoil). Most guns only nudge; the shotgun hits hard both ways (aim it at the ground for a hop), the sniper and sword shove a lot, and the flamethrower, telekinesis, healing gun and mob spawner don't knock at all. Knockback only hits opponents (Versus). 🥊 Heavy Hitter doubles it, 🪨 Heavy halves what you receive, and giants shove twice as hard and feel half the recoil.

## Accuracy and cooldowns

- **The reticle:** four ticks around a centre dot mark how far from the centre your shots can land. They spread apart as you keep firing and your aim gets worse, turn red when the barrel is very hot, and dim while your weapon reloads.
- **Heat:** every shot adds heat, and heat spreads your shots out. The arc turns red when it's very hot. It cools down once you stop firing for 0.3 s.
- **How quickly guns heat up:** the sniper and shotgun heat up fast per shot, the machine gun and blaster build up over a long burst, and the healing gun never heats up.
- **Ability countdown:** the ✨ ability hint shows the seconds left on its cooldown.

## Lobby

The lobby is one page. Your settings are at the top: name, colour, model, ability, passive, weapon and secondary. Once you've joined, the player list sits above them, and the mode, map and START GAME are at the bottom under **🎮 Game & map**. Changes save straight away.

**Models:** pick how you look: 🤖 Robot, 🛡️ Knight, 👽 Alien, 🐻 Bear, 🥷 Ninja or 🫧 Blob. Arms and legs swing as you run, and you hold your gun in your hand (there's no backpack any more).

**Co-op only:** your language skills.

## Maps

The lobby has a map picker: 🎲 Random, or one of six themes. Every match also uses a new random seed. Maps are 320 × 320 m (half again the old area), with more buildings; bigger ones have several rooms inside, with doorways between them, and some have two entrances.

- **Green Valley:** rolling hills, rock spires and a five-storey tower in the middle.
- **Red Canyon:** stepped mesas, rock pillars and gorges, with extra jump pads.
- **Archipelago:** islands in a shallow sea. You can swim, slowly. When your view is under the water, the screen turns blue and the fog closes in.
- **Frost Peaks:** a big snowy mountain in the centre, with ice spires.
- **Summit Spiral:** a rolling meadow around a mountain with ~12 m cliffs and one road that spirals three times around it, from the meadow up to a summit with a lookout tower.
- **Old Town (new):** a big town on a street grid, taller in the middle, with big halls, plazas and around 50 buildings.

Every map also has walls, barricades, huts and watchtowers built from breakable blocks, plus red gas barrels. They sit on the ground, never buried in it.

**Nothing but blocks breaks.** The ground, buildings, trees and the outer cliff ring can't be damaged. Explosions, guns, shovels and Drill Charges only break blocks: the ones players place and the ones the map is built with.

**Gas barrels** explode (up to 80 damage in 4.5 m, and they set off barrels next to them) when shot, hit by an explosion, burned by a flamethrower or zapped by the lightning gun. Freeze, paint, sword, healing and telekinesis don't set them off, so you can still pick one up and throw it. A barrel comes back 45 s after it blows.

**See-through walls:** only something between your body and your camera turns see-through: when your camera pokes through a wall, floor or block (as a giant, on stilts, or pressed against a wall). Walls out in front of you stay solid. The tank or helicopter you're in is see-through too, so it never blocks your view.

## Health bars

Every other player has a health bar floating just under their name. It shrinks as they take damage and turns from green to yellow (below 60%) to red (below 30%). It hides whenever their name does: when they're invisible, dead, or inside smoke.

## Radar

The radar in the top-right is like GoldenEye's: it turns with you, and up is the way you're facing.
- **Players:** coloured dots. A hollow ring means they're below you, and a ▲ means they're above.
- **Other markers:** grey blocks are tanks, small yellow dots are pickups, and the green diamond is your terminal in co-op.

## Physics

- Player physics runs at a fixed 30 Hz, with render interpolation so motion still looks smooth.
- Floors push you straight up, so you don't slide or jitter on slopes.
- When you walk downhill or off small ledges, you snap to the ground instead of bouncing.
- If you get embedded in terrain, you're restored to your last safe position.

## Tech

- **Server:** `server.js`, running Node with `ws`. It handles the lobby, matches, damage, and puzzles.
- **World generation:** `shared/world.js` runs in both Node and the browser, using a seeded random generator:
  - a density field (heightmap and mountain ring)
  - buildings made of panels (indestructible), plus trees and jump pads; the server adds block structures on top
- **Terrain mesh:** `public/js/terrain.js` turns the density field into smooth, flat-shaded low-poly terrain using surface nets. The terrain never changes during a match, so it's built once in large 32-cell chunks.
- **Puzzles:** `shared/puzzles.js` generates the rulebooks, modules and manuals, and checks answers on the server.

## Building blocks

Everyone can build. Swipe left on either stick until it shows 🧱 (on a keyboard press **B**), then tap to place a 1 m block where you're aiming, up to 8 m away. A block has to rest on the ground or a building floor/roof, or connect to one that does through a chain of blocks touching face to face, so you can build bridges and overhangs out from a supported block but not start one in mid-air. When a block is destroyed or lifted away, any blocks that are no longer connected to the ground disappear. A white outline shows where it will go. Blocks take your colour, you can stand and jump on them, and you can build a pillar under yourself by jumping and placing a block below your feet. Each block has 30 health and fades to black as it gets damaged; guns, swords, explosions, shovels and Drill Charges break them. Up to 250 blocks each (your oldest crumbles when you go over) and 1500 on the map.

## Spectator screen

The laptop's `/host` page shows every player's own view in **split screen** (up to 8 tiles), with their name, health and crosshair. Press **V** or the **🗺️ Overview** button to switch to the slow orbiting overview camera and back.

## Performance

- Terrain is built in bigger chunks (a quarter of the draw calls), since it no longer changes.
- Each player model's fixed parts are merged into one mesh per colour.
- Damage to a block only recolours that block instead of rebuilding them all.

## Network stats

Run `NETSTATS=1 npm start` to print bytes and messages per second every 5 s (useful when tuning network traffic).
