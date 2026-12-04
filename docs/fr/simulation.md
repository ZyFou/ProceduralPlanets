# Terrain simulé

Une troisième source pour le relief d’une planète tellurique, à côté du terrain
de bruit (`procedural`) et du graphe de nœuds (`nodes`) : une **simulation** de
l’histoire de la planète. Les plaques tectoniques dérivent, entrent en
collision et se déchirent pendant des centaines de millions d’années ; les
rivières creusent ensuite le relief ; les vents et la pluie fixent le climat et
les biomes. La simulation est lente (quelques secondes) et ne tourne qu’une
fois. Son résultat est un jeu de cartes, le **bake** : une planète tirée d’un
bake se charge aussi vite que n’importe quelle autre. Toutes les fonctions et
tous les types sont listés dans la
[référence de l’API](api.md#simulated-terrain).

```js
import { Planet, simulatePlanet, SIM_SEA_LEVEL } from 'procedural-planets';

const { bake, encoded } = await simulatePlanet({ seed: 42, plates: 12, duration: 600 });

const planet = new Planet({
  seaLevel: SIM_SEA_LEVEL,
  terrain: { mode: 'simulated' },
  simulation: bake,
});
scene.add(planet);

// plus tard : stockez `encoded` (un Uint8Array, environ 1 Mo) et sautez la simulation
const again = new Planet({ seaLevel: SIM_SEA_LEVEL, terrain: { mode: 'simulated' }, simulation: encoded });
```

## Réglages

| Clé | Défaut | Plage | Signification |
|---|---|---|---|
| `seed` | `1337` | entier | Tout en découle : les mêmes réglages donnent la même planète. |
| `plates` | `12` | 4 – 24 | Plaques tectoniques au départ. Elles fusionnent et se déchirent en chemin. |
| `duration` | `600` | 50 – 3000 | Temps simulé, en millions d’années. |
| `land` | `0.3` | 0.08 – 0.7 | Part de la surface au-dessus de la mer (le niveau de la mer suit la croûte). |
| `plateSpeed` | `1` | 0.3 – 2.5 | 1 = les plaques de la Terre, quelques centimètres par an. |
| `erosion` | `1` | 0 – 2.5 | Force avec laquelle les rivières et les intempéries usent le relief. |
| `temperature` | `0` | −25 – 25 | Décalage global, en degrés C (Terre = 0). |
| `rainfall` | `1` | 0.2 – 2.5 | 1 = les précipitations moyennes de la Terre. |
| `quality` | `'standard'` | `draft`, `standard`, `high` | Résolution des plaques et des cartes (512×256, 1024×512, 2048×1024). |

`normalizeSimSettings(input)` complète et borne un objet de réglages ;
`simulationKey(input)` est l’identité de son résultat (à utiliser comme clé de
cache).

## Ce qui est simulé

1. **Les plaques.** Des plaques rigides transportent leur croûte autour de la
   sphère. Là où elles s’écartent, un nouveau plancher océanique se forme et
   s’enfonce en vieillissant (dorsales, plaines abyssales). Là où elles se
   rencontrent, le plancher océanique plonge sous l’autre plaque : une fosse,
   et au-dessus un arc volcanique ou une cordillère. Les continents sont trop
   légers pour plonger : ils se heurtent en hautes chaînes, puis se soudent en
   une seule plaque. Les grands continents finissent par se déchirer. Les
   points chauds laissent des chapelets d’îles.
2. **Le relief.** La croûte est affinée à la résolution des cartes, puis les
   rivières l’entaillent : la pluie est conduite vers la mer en suivant la
   pente (les lacs se remplissent et débordent) et la loi de puissance du
   courant creuse les vallées, pendant que la croûte continue de s’élever.
3. **Le climat.** La température vient de la latitude, de l’altitude et de la
   distance à la mer ; trois ceintures de vents par hémisphère portent
   l’humidité des mers chaudes vers l’intérieur des terres ; les versants au
   vent reçoivent la pluie, les versants sous le vent restent dans son ombre.
4. **Les biomes** découlent de la température et de la pluie : le shader de
   surface lit le climat simulé au lieu d’en déduire un de la latitude, si bien
   que déserts, forêts, calottes et couvert d’arbres se placent là où la
   simulation les a mis.

## Lancer une simulation

`simulatePlanet(settings, options)` s’exécute sur le fil appelant, par courtes
tranches, pour que la page reste réactive :

```js
const controller = new AbortController();
const result = await simulatePlanet(settings, {
  onProgress: ({ phase, progress, t }) => bar.value = progress,   // t : millions d’années
  onFrame: (frame) => planet.setSimulation(frame),                // regarder la planète se former
  signal: controller.signal,                                      // se résout avec null si annulé
});
if (result) planet.setSimulation(result.bake);
```

Pour ne rien coûter au fil principal, déroulez le générateur dans un Web
Worker. Le point d’entrée `procedural-planets/simulation` contient la
simulation seule (ni three.js, ni moteur, ni DOM), le worker reste donc
léger ; il tourne aussi dans Node.js, pour simuler des planètes à l’avance :

```js
// worker.js
import { runSimulation } from 'procedural-planets/simulation';
onmessage = ({ data }) => {
  for (const event of runSimulation(data)) postMessage(event);
};
```

Les événements sont `{ type: 'progress', phase, progress, t }`, `{ type:
'frame', frame }` (les images clés de la chronologie, à la résolution de la
grille des plaques) et enfin `{ type: 'done', bake, encoded, events }`.

## Images et bakes

Une image est un jeu de cartes latitude / longitude (ligne 0 au pôle sud,
colonne 0 à la longitude −180°) :

| Champ | Type | Contenu |
|---|---|---|
| `elevation` | `Int16Array` | km × 2000, niveau de la mer à 0 |
| `ruggedness` | `Uint8Array` | à quel point la croûte est plissée (règle le relief plus fin que les cartes) |
| `climate` | `Uint8Array` RGBA | température au niveau de la mer, indice d’humidité, continentalité, force des rivières |
| `precip` | `Uint8Array` | précipitations, codées en racine carrée |
| `plates`, `boundaries` | `Uint8Array` | identifiant de plaque ; 0 aucune, 1 convergente, 2 divergente, 3 transformante |
| `rivers` | `Float32Array` | bakes uniquement : le réseau de rivières, 8 valeurs par tronçon (voir plus bas) |
| `stats` | objet | `land`, `ice`, `peak`, `deep`, `meanTemp`, `landRain`, `plates` |

Le bake est la dernière image en pleine résolution, avec `key`, `settings` et
`events` (collisions, rifts). `encodeSimBake(bake)` le compresse en un seul
`Uint8Array` ; `decodeSimBake(bytes)` le restaure. `frameBiomes(frame)` donne
un identifiant de biome par texel (un indice dans `SIM_BIOMES`).

Les rivières d’un bake sont des courbes, pas des texels : chaque cellule qui
recueille assez d’eau donne un tronçon, une courbe de Bézier quadratique sur
la sphère (longitude et latitude en radians de son extrémité amont, de son
point de contrôle et de son extrémité aval, puis sa force de 0 à 1 aux deux
bouts). Les tronçons se raccordent bout à bout avec la même tangente : une
rivière est une seule ligne lisse. `riverSegments(bake.rivers)` les aplatit
en morceaux droits, en degrés, pour une carte ou votre propre géométrie.

## Sur la planète

- `planet.setSimulation(data)` accepte un bake, ses octets encodés, une image
  clé ou `null`. Les cartes sont remplacées sur place : aucun shader n’est
  recompilé, les images clés peuvent donc être rejouées comme une animation.
- `terrain: { mode: 'simulated', simulation: { ...settings, key } }` note d’où
  viennent les cartes. Les cartes elles-mêmes ne font **pas** partie de
  `planet.serialize()` : gardez le bake encodé à côté du JSON, ou relancez la
  simulation à partir des réglages.
- Les rivières sont dessinées comme de l’eau : un ruban qui suit exactement
  les courbes à tout niveau de zoom, avec des hauts-fonds le long des berges,
  le reflet du soleil, un lit creusé dans le relief, de petits méandres et
  aucun arbre dans le courant. `riverWidth` règle leur largeur (1 = à
  l’échelle de la simulation, 0 = aucune rivière).
- `biomeNatural` (0 – 1) fond les couleurs des biomes les unes dans les
  autres, éclaircit la végétation avec la sécheresse et l’altitude, varie les
  déserts et retire le liseré d’écume autour des côtes lointaines. Le studio
  l’active avec le mode simulé.
- Réglez `seaLevel` sur `SIM_SEA_LEVEL` (0.4) : les cartes y placent la mer.
  Le relief est à l’échelle (15 km par unité de hauteur) : une `waterClarity`
  autour de 0.02 évite que les plateaux continentaux se voient à travers l’eau.
- `octaves`, `persistence` et `lacunarity` façonnent le relief plus fin que les
  cartes (une fractale à crêtes, forte sur la croûte plissée, faible en
  plaine). Les paramètres de bruit du terrain procédural ne sont pas utilisés.
- Tout le reste fonctionne comme sur n’importe quelle planète : eau, nuages,
  atmosphère, arbres, calques de peinture, `bakePlanet`, la marche en surface.

## Enregistrer et charger

Une planète simulée, ce sont deux choses : son JSON (les paramètres, et les
réglages de la simulation dans `terrain.simulation`) et ses cartes. Stockez
les cartes dans un fichier à côté du JSON. Le studio fait de même : le bouton
de téléchargement de **Terrain → Simulé** les enregistre dans un fichier
`.ppsim`, les octets que donne `encodeSimBake()` et que prend
`setSimulation()`.

```js
import { Planet, encodeSimBake, simulatePlanet } from 'procedural-planets';

// enregistrer : le JSON de la planète et, à côté, ses cartes
const json = JSON.stringify(planet.serialize());
const bytes = encodeSimBake(planet.simulation);

// charger
const maps = await (await fetch('planet.ppsim')).arrayBuffer();
const restored = Planet.fromJSON(json, { simulation: maps });

// pas de cartes sous la main : les réglages redonnent la même planète
const { bake } = await simulatePlanet(restored.terrain.simulation);
restored.setSimulation(bake);
```

Une planète en mode `simulated` sans cartes est dessinée comme un monde océan
vide jusqu’à l’appel de `setSimulation()`.

## Limites

- Le résultat dépend de détails en virgule flottante des fonctions
  mathématiques du moteur JavaScript : les mêmes réglages peuvent donner une
  planète différente dans un autre navigateur. Livrez le bake encodé quand la
  planète exacte compte.
- Le climat est une moyenne annuelle : ni saisons, ni courants océaniques.
- Les nuages et les systèmes météo ne sont pas pilotés par le climat simulé.
