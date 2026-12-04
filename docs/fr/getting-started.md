# Premiers pas

## Prérequis

- **three.js ≥ 0.160** en dépendance pair. Le package utilise votre copie de three : il n’y a jamais de seconde instance.
- **WebGL2.** Tous les navigateurs actuels le prennent en charge. `PlanetRenderer` lève une erreur sur un contexte WebGL1.
- **Un environnement de modules ES**, avec un bundler (Vite, webpack, esbuild…) ou une import map.
- **TypeScript (facultatif) :** les déclarations sont fournies avec le package. Ajoutez `@types/three` pour les types de three.

```sh
npm install procedural-planets three
```

Sans bundler, utilisez une import map :

```html
<script type="importmap">
{ "imports": {
  "three": "https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js",
  "three/examples/jsm/": "https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/",
  "fflate": "https://cdn.jsdelivr.net/npm/fflate@0.8.3/esm/browser.js",
  "procedural-planets": "https://cdn.jsdelivr.net/npm/procedural-planets/dist/lib/procedural-planets.js",
  "procedural-planets/export": "https://cdn.jsdelivr.net/npm/procedural-planets/dist/lib/export.js"
} }
</script>
```

## Trois façons de l’utiliser

| | Ce que vous obtenez | Coût | À utiliser pour |
|---|---|---|---|
| **`Planet` + `PlanetRenderer`** | Le rendu complet en direct (terrain LOD, océan, nuages volumétriques, diffusion atmosphérique, écoulement des géantes gazeuses, couronne stellaire), composé dans *votre* image avec une occultation correcte | Quelques passes GPU par planète visible | Planètes principales, tout ce dont la caméra s’approche |
| **`PlanetViewer`** | Un canvas prêt à l’emploi avec une caméra, des contrôles d’orbite, un champ d’étoiles et une planète | Identique | Une planète sur une page web, des aperçus, des configurateurs |
| **`bakePlanet()`** | De simples `THREE.Mesh` avec textures pré-calculées et `MeshStandardMaterial`, éclairés par vos lumières | Pré-calculé une fois, puis un appel de dessin normal | Planètes lointaines, nombreuses planètes, mobile, export glTF |

Les deux premières partagent le même objet `Planet` et les mêmes paramètres. La
version pré-calculée les utilise aussi : pré-calculez n’importe quelle `Planet`,
ou passez les mêmes options.

## Votre première planète dans une scène existante

```js
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Planet, PlanetRenderer } from 'procedural-planets';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 1, 1e6);
camera.position.set(0, 1200, 6000);
const controls = new OrbitControls(camera, renderer.domElement);

// 1. créer une planète. Toute option autre que type / preset / lightSource /
//    params / starShader est un paramètre (voir parameters.md).
const planet = new Planet({ preset: 'terran', seed: 1234, radius: 2000 });
scene.add(planet);

// 2. un PlanetRenderer par WebGLRenderer
const planets = new PlanetRenderer(renderer);

// facultatif : compiler les (gros) shaders à l'avance plutôt qu'à la première image
await planets.compile(planet, camera);

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);   // 3. votre scène...
  planets.render(scene, camera);    // 4. ...puis les planètes par-dessus
});
```

C’est toute l’intégration : `planets.render()` trouve chaque `Planet` visible de
la scène, écarte celles hors de l’écran et compose les autres par-dessus ce que
`renderer.render()` a dessiné. Le test de profondeur se fait contre votre
tampon de profondeur, et la surface des planètes y est écrite.

## Créer des planètes

```js
new Planet();                                    // valeurs par défaut terran
new Planet({ preset: 'mars' });                  // le type d'astre vient du préréglage
new Planet({ type: 'gas', preset: 'ringed' });   // type explicite (doit correspondre au préréglage)
new Planet({ type: 'star', starTemperature: 3500, radius: 4000 });
new Planet({ preset: 'desert', seed: 7, seaLevel: 0.25, colSand: '#e8c896' });
new Planet({ params: savedParams });             // un objet de paramètres complet
```

- **Types** : `'terrestrial'` (par défaut), `'gas'`, `'star'`.
- **Préréglages** : voir [presets.md](../presets.md), ou appelez `listPresets()` à l’exécution.
- **Graine** : n’importe quel entier. La même graine et les mêmes paramètres donnent toujours la même planète.
- **Couleurs** : en sRGB, sous forme `[r, g, b]` entre 0 et 1, `'#rrggbb'`, `0xrrggbb` ou `THREE.Color`.
- **Les clés inconnues et les valeurs du mauvais type** sont ignorées avec un avertissement dans la console, jamais utilisées en silence.

## Modifier une planète

```js
planet.set({ cloudCoverage: 0.7, atmoStrength: 1.3 });   // en direct, à l'image suivante
planet.set('radius', 3500);
planet.get('seaLevel');
planet.applyPreset('ice');          // change d'apparence (et de type, pour un préréglage gazeux / stellaire)
planet.randomizeSeed();
```

Presque tous les paramètres sont des uniforms : en changer un ne coûte rien. Les
trois clés *structurelles* (`octaves`, `chunkRes`, `maxDepth`) reconstruisent
plutôt le monde LOD du terrain.

### Nuages V2

`cloudModel: 'v2'` remplace le rendu classique des nuages par des cumulus en
volutes guidés par une carte météo : cellules en chou-fleur aux sommets en
dôme, bases plates et bords érodés, éclairées par une approximation de la
diffusion multiple. La météo de la planète (couverture, fronts, orages,
ouragans, pluie, éclairs) décide toujours où le ciel est nuageux ; V2 donne
leur forme aux nuages, et leurs ombres au sol leur correspondent.
`cloudCellSize` règle la taille des cellules et des formations,
`cloudDetailScale` celle des volutes.

```js
planet.set({ cloudModel: 'v2', cloudCoverage: 0.55, cloudCellSize: 1.5 });
```

V2 précalcule deux petits volumes de bruit 3D (environ 19 Mo de mémoire GPU,
partagés par toutes les planètes V2) à la première utilisation, et sa passe
de nuages coûte environ 1,3 à 3 fois la passe classique à `cloudQuality` égal.

### Érosion et biomes terrestres

`erosion` creuse un réseau de drainage dans les pentes : des chenaux qui
descendent, plus nombreux et plus profonds sur les terrains raides, les
petites ravines se ramifiant pour rejoindre les plus grandes ; les chenaux
sont plus sombres et plus humides que les arêtes usées qui les séparent. Elle
ne change que l'ombrage (normales et albédo), apparaît à mesure que la
caméra s'approche et laisse le plat intact, ce qui garde un coût faible.
`erosion: 0` la désactive.

Les chaînes de montagnes ne sont en crêtes qu'à leurs grandes échelles
(crêtes principales et contreforts, légèrement arrondis) et rugueuses aux
plus fines, et ne suivent qu'une partie de la déformation des continents :
ni plis en croissant ni longues stries parallèles de près. La roche nue
prend des arêtes vives.

`biomeVariety` ajoute les biomes régionaux de la Terre à la grille
température x humidité : forêt pluviale tempérée (fraîche, très humide),
désert de roche rouge (hautes terres chaudes et sèches), lacs salés (les
basses terres intérieures les plus sèches et les plus plates), zones humides
(terrain humide et plat au bord de la mer) et prairies alpines (au-dessus de
la limite des arbres). Leurs couleurs sont `bioRainforest`, `bioRockDesert`,
`bioSaltFlat`, `bioWetland` et `bioAlpine` ; les préréglages stylisés
définissent les leurs.

```js
planet.set({ erosion: 0.7, biomeVariety: 1 });
```

### Arbres et échelle

Les planètes telluriques se couvrent de forêts là où leur climat le permet :
feuillus dans les régions tempérées, bois tropicaux là où il fait chaud et
humide, conifères dans le froid et en montant vers la limite des arbres,
palmiers le long des côtes chaudes. Les arbres sont placés sur le GPU à partir
de la hauteur et du climat du terrain lui-même : ils suivent chaque édition,
graphe de nœuds et relief peint. Les arbres complets sont dessinés près de la
caméra ; plus loin, ils deviennent des imposteurs (images précalculées des
mêmes arbres sous 64 directions) qui s'éclaircissent avec la distance, et le
sol sous la forêt prend la couleur de la canopée pour que la forêt continue
jusqu'à l'horizon. Les imposteurs sont dessinés à leur profondeur précalculée,
les houppiers voisins s'interpénètrent donc comme des volumes, et les arbres
projettent l'ombre du soleil (deux cartes d'ombres autour de la caméra) sur le
sol et les uns sur les autres. Seules les tuiles visibles sont dessinées, et une caméra
immobile ne coûte presque rien au processeur.

```js
planet.set({ treeDensity: 1, treeHeight: 25, treeDistance: 6000 });
planet.set({ treesEnabled: false });   // planète sans arbres
```

Les arbres sont un [addon](../addons.md) : leur code et leurs modèles sont
téléchargés la première fois que la caméra approche d’une planète avec des
arbres (`await planet.loadAddons()` les charge à l’avance).

`unitScale` est la taille d'une unité du monde en mètres (100 par défaut : une
planète de 2000 unités mesure 200 km de rayon avec 8 km de relief). Elle
dimensionne les arbres (`treeHeight` et `treeDistance` sont en mètres), le
ressac et les caustiques en eau peu profonde, et la marche en surface, à
hauteur d'yeux (1,7 m) et à 6 m/s. Les couleurs du feuillage sont
`colTreeLeaf`, `colTreeTropical`, `colTreeConifer`, `colTreePalm` et
`colTreeBark`.

## Éclairage

Une planète est éclairée par un seul soleil. Réglez sa direction avec `lightSource` :

```js
earth.lightSource = sun;                           // une étoile Planet, une lumière THREE, tout Object3D
earth.lightSource = new THREE.Vector3(1, 0.2, 0);  // une direction en espace monde vers le soleil
earth.lightSource = null;                          // utilise les paramètres sunAzimuth / sunElevation (repère local de la planète)
```

Pour une `DirectionalLight` ou une `SpotLight`, la direction va de la cible vers
la position, comme dans three. Pour tout autre objet, elle va de la planète vers
l’objet.

## Temps

Par défaut, `PlanetRenderer` avance l’horloge de chaque planète du temps réel
écoulé entre deux images. Cette horloge anime les vagues, la dérive des nuages,
l’écoulement des géantes gazeuses et la surface des étoiles. Pour une
chronologie déterministe :

```js
const planets = new PlanetRenderer(renderer, { autoUpdate: false });
planets.render(scene, camera, { delta: 1 / 60 });   // pas explicite
planet.time = 12.5;                                  // ou réglez directement les horloges
```

## Étapes suivantes

- [Guide d’intégration](embedding.md) : ordre de rendu, transparence, post-traitement, échelle, nombreuses planètes, performances.
- [Référence de l’API](api.md)
- [Exemples](../../examples/) : lancez `npm run dev` dans le dépôt et ouvrez `/examples/`.
